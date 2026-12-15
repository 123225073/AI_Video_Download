import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { archiveDirectory, classifyError, safeLog, validSource, mediaKey } from './core.js';
import { resourceBudget, resourceSampler } from './scheduler.js';
import { sameVideoSession, collectorSession, usesVideoLogin } from './agent-session.js';
import { downloadedDigest, localDirectory } from './agent-file.js';

const waiting = t => t.status === 'queued' || t.status === 'retry-wait';
const running = t => t.status === 'downloading' || t.status === 'processing';
const oldestFirst = (a, b) => a.createdAt - b.createdAt || (a.sequence || 0) - (b.sequence || 0);

export function reusableMediaSize(media) {
  if (!media?.filePath) return 0;
  let file;
  try { file = fs.statSync(media.filePath); } catch { return 0; }
  if (!file.isFile() || file.size === 0 || (media.size > 0 && file.size !== media.size)) return 0;
  return file.size;
}

export class Queue {
  constructor(store, engine, changed, metrics = resourceSampler()) {
    this.store = store; this.engine = engine; this.changed = changed; this.active = new Map(); this.closing = false;
    this.metrics = metrics; this.platformState = new Map(); this.schedule = {};
    this.connectionRequests = new Set(); this.removing = new Set(); this.sequence = 0;
    const tasks = store.list('task');
    for (const t of tasks) {
      if (running(t)) this.save({ ...t, status: 'paused', message: '上次程序意外退出，请继续下载。能否续传取决于来源', interrupted: true });
      if (t.status === 'retry-wait' && t.error?.category === 'rate-limit' && t.retryAt > Date.now()) this.cooldown(t.item.platform, t.retryAt);
    }
    if (tasks.some(waiting)) this.wakeLater();
  }
  tasks() { return this.store.list('task').sort((a, b) => oldestFirst(b, a)); }
  media() { return this.store.list('media').sort((a, b) => b.downloadedAt - a.downloadedAt); }
  save(t) { this.store.put('task', t.id, t); this.changed(); }
  complete(task) {
    this.save(task);
    // A temporary lock on library.sqlite does not invalidate a verified video.
    // Store reports the persistence error separately and retries the save.
    if (this.store.autoSave) this.store.autoSave();
    else this.store.flush();
  }
  enqueue(items, options = {}, bindings) {
    if (!Array.isArray(items) || !items.length || items.length > 1000) throw new Error('每次提交 1–1000 条视频，大批量请分批加入；总队列数量不限');
    const sessions = Array.isArray(bindings) ? bindings : bindings ? [bindings] : null;
    if (sessions && sessions.length !== items.length) throw Error('AGENT_ACCOUNT_CHANGED');
    const settings = this.store.settings(), prepared = [], skipped = [];
    const pendingKeys = new Set(), damagedKeys = new Set();
    for (const task of this.store.list('task')) {
      if (!['completed', 'cancelled', 'failed'].includes(task.status)) pendingKeys.add(task.item.key);
      if (task.status === 'failed' && task.fileId) damagedKeys.add(task.item.key);
    }
    // Prepare the entire bounded IPC batch before writing any task.
    for (const [index, raw] of items.entries()) {
      validSource(raw.url);
      const agentSession = sessions && (raw.acquisition === 'wechat-collector' ? collectorSession() : sessions[index]);
      if (sessions && (!agentSession || raw.platform !== agentSession.platform ||
          !sameVideoSession(this.engine.accounts, agentSession))) throw Error('AGENT_ACCOUNT_CHANGED');
      if (agentSession?.state === 'pending') throw Error('AGENT_LOGIN_PENDING');
      const accountId = agentSession ? agentSession.id :
        raw.acquisition === 'wechat-collector' ? null : this.engine.accounts?.active(raw.platform)?.id || null;
      const item = { ...raw, key: mediaKey(raw), accountId };
      if (item.available === false) { skipped.push({ title: item.title, reason: '条目不可用' }); continue; }
      const existing = this.store.get('media', item.key);
      const pending = pendingKeys.has(item.key);
      if (pending || (!options.force && settings.skipDuplicates && reusableMediaSize(existing))) { skipped.push({ title: item.title, reason: pending ? '已在任务队列中' : '文件已在媒体库中' }); continue; }
      prepared.push({
        id: randomUUID(), item, ...(agentSession && { agentSession }),
        options: {
          savePath: options.savePath || settings.savePath,
          quality: agentSession && raw.platform === '视频号' ? 'best' : options.quality || settings.quality,
          archive: options.archive || settings.archive,
          retries: settings.retries,
          force: Boolean(options.force) || damagedKeys.has(item.key)
        },
        status: 'queued', attempts: 0, createdAt: Date.now(), sequence: ++this.sequence,
        progress: {}, logs: '', message: '等待空闲下载位置'
      });
      pendingKeys.add(item.key);
    }
    const added = [];
    try {
      for (const task of prepared) { this.store.put('task', task.id, task); added.push(task.id); }
      if (added.length) this.store.flush();
    } catch (error) {
      // Never start a batch later if the caller was told submission failed.
      for (const id of added) this.store.remove('task', id);
      throw error;
    }
    if (added.length) { this.changed(); this.pump(); }
    return { added, skipped };
  }
  cooldown(platform, until) {
    if (until > (this.platformState.get(platform)?.until || 0)) this.platformState.set(platform, { until });
  }
  wakeLater() {
    this.timer = setTimeout(() => this.pump(), 1000);
    this.timer.unref();
  }
  pump() {
    clearTimeout(this.timer);
    if (this.closing) return;
    const tasks = this.store.list('task'), now = Date.now();
    const budget = resourceBudget(this.store.settings(), this.metrics(), tasks.filter(t => t.status === 'processing').length);
    const counts = new Map(), activeKeys = new Set();
    for (const t of tasks) if (this.active.has(t.id)) {
      counts.set(t.item.platform, (counts.get(t.item.platform) || 0) + 1);
      activeKeys.add(t.item.key);
    }
    const ready = tasks.filter(t => t.status === 'queued' || (t.status === 'retry-wait' && t.retryAt <= now)).sort(oldestFirst);
    const caps = { '视频号': 2, '抖音': 2, '小红书': 2, 'B站': 3, YouTube: 4 };
    for (const [platform, state] of this.platformState) if (state.until <= now) this.platformState.delete(platform);
    for (const task of ready) {
      if (this.active.size >= budget.resourceLimit) break;
      if (activeKeys.has(task.item.key)) continue;
      const p = task.item.platform;
      if (this.platformState.has(p) || (counts.get(p) || 0) >= (caps[p] || 4)) continue;
      activeKeys.add(task.item.key);
      counts.set(p, (counts.get(p) || 0) + 1); void this.run(task);
    }
    const next = { ...budget, active: this.active.size, waiting: tasks.filter(t => !this.active.has(t.id) && waiting(t)).length, cooldowns: [...this.platformState.entries()].map(([platform, s]) => ({ platform, until: s.until })) };
    // Enqueue, settings changes and worker completion all pump immediately. Only
    // waiting work or expiring cooldowns need a timer to check resources again.
    if (next.waiting || next.cooldowns.length) this.wakeLater();
    if (JSON.stringify(next) !== JSON.stringify(this.schedule)) { this.schedule = next; this.changed(); }
  }
  scheduler() { return this.schedule; }
  async removeRecords(kind, ids) {
    if (!['task', 'media'].includes(kind) || !Array.isArray(ids) || !ids.length || ids.length > 1000 || ids.some(id => typeof id !== 'string' || !id || id.length > 200)) throw Error('请选择有效的任务或媒体记录，每批最多1000条');
    const unique = new Set(ids);
    const records = [...unique].map(id => this.store.get(kind, id)).filter(r => r && (kind !== 'task' || !this.removing.has(r.id)));
    if (kind === 'media' && this.store.list('task').some(t => unique.has(t.item.key) && (this.active.has(t.id) || waiting(t)))) throw Error('所选视频仍有下载任务，请先暂停或取消对应任务，再删除媒体记录');
    // Prevent a retry from reviving queued siblings while the first worker exits.
    try {
      if (kind === 'task') {
        const pending = [];
        for (const task of records) {
          this.connectionRequests.delete(task.id); this.removing.add(task.id);
          const run = this.active.get(task.id);
          if (run) { run.controller.abort(); pending.push(run.promise); }
          if (!['completed', 'cancelled'].includes(task.status)) this.save({ ...task, status: 'cancelled', message: '已停止，准备删除任务记录' });
        }
        if (pending.length) await Promise.all(pending);
      }
      for (const record of records) this.store.remove(kind, record.id);
      this.store.flush(); this.changed(); this.pump();
      return { kind, removed: records.length, missing: unique.size - records.length, filesDeleted: 0 };
    } finally {
      if (kind === 'task') for (const task of records) this.removing.delete(task.id);
    }
  }
  async run(task) {
    const quietDownload = !this.connectionRequests.delete(task.id);
    const controller = new AbortController();
    const run = { controller, promise: null }; this.active.set(task.id, run);
    task = { ...task, status: 'downloading', attempts: (task.attempts || 0) + 1, message: '正在下载', progress: {}, logs: '', error: null, interrupted: false, retryAt: null };
    this.save(task);
    run.promise = (async () => {
      try {
        if (task.agentSession?.state === 'pending') throw Error('AGENT_LOGIN_PENDING');
        if (!sameVideoSession(this.engine.accounts, task.agentSession)) throw Error('AGENT_ACCOUNT_CHANGED');
        const existing = this.store.get('media', task.item.key);
        const size = reusableMediaSize(existing);
        if (!task.options.force && this.store.settings().skipDuplicates && size) {
          this.complete({ ...task, status: 'completed', filePath: existing.filePath, size, duration: existing.duration ?? task.item.duration, height: existing.height ?? task.item.height, progress: { bytes: size, total: size }, message: '复用已有完整文件', completedAt: Date.now() });
          return;
        }
        // Keep changed files and explicit repeat downloads at separate paths.
        if (!task.options.force && existing?.filePath && fs.existsSync(existing.filePath)) {
          task = { ...task, options: { ...task.options, force: true } };
          this.save(task);
        }
        let last = 0;
        const directory = archiveDirectory(task.options, task.item);
        if (task.agentSession) localDirectory(directory);
        const output = await this.engine.download({ ...task, quietDownload }, directory, controller.signal, p => {
          if (controller.signal.aborted || this.active.get(task.id) !== run) return;
          if (Date.now() - last < 300 && p.status !== 'processing') return;
          last = Date.now(); task = { ...task, status: p.status || task.status, progress: { ...task.progress, ...p }, message: p.message || (p.status === 'processing' ? '下载完成，正在合并或校验媒体' : '正在下载') }; this.save(task);
        });
        if (controller.signal.aborted) return;
        if (!Number.isFinite(output?.size) || output.size <= 0 || !reusableMediaSize(output)) throw Error('INVALID_MEDIA 文件缺失或已发生变化');
        if (task.agentSession) {
          output.sha256 = await downloadedDigest(output, controller.signal);
          if (controller.signal.aborted) return;
          if (!sameVideoSession(this.engine.accounts, task.agentSession)) throw Error('AGENT_ACCOUNT_CHANGED');
        }
        const tags = this.store.get('media', task.item.key)?.tags || [];
        const media = { ...task.item, ...output, ...(task.agentSession && { agentSession: task.agentSession }), id: task.item.key, downloadedAt: Date.now(), quality: task.options.quality, tags };
        this.store.put('media', media.id, media);
        this.complete({ ...task, ...output, status: 'completed', completedAt: Date.now(), progress: { bytes: output.size, total: output.size }, message: '已保存并通过媒体校验' });
      } catch (error) {
        if (controller.signal.aborted) return;
        const reason = String(error?.message || error);
        const classified = classifyError(reason);
        const now = Date.now();
        if (classified.category === 'rate-limit') this.cooldown(task.item.platform, now + 60_000 * Math.min(5, task.attempts));
        else if (classified.category === 'network' && classified.retryable) this.cooldown(task.item.platform, now + 3000);
        if (classified.category === 'auth' && task.item.accountId && usesVideoLogin(task.agentSession) &&
            sameVideoSession(this.engine.accounts, task.agentSession)) this.engine.accounts?.markExpired?.(task.item.platform, task.item.accountId, undefined, task.agentSession);
        // --no-overwrites would otherwise reuse the same broken file on retry.
        if (reason.includes('INVALID_MEDIA')) task = { ...task, options: { ...task.options, force: true }, fileId: randomUUID() };
        const retry = classified.retryable && task.attempts <= task.options.retries;
        const backoff = classified.category === 'rate-limit' ? 60_000 * task.attempts : Math.min(60_000, 3000 * 2 ** (task.attempts - 1));
        const retryAt = retry ? Math.max(now + backoff, this.platformState.get(task.item.platform)?.until || 0) : null;
        this.save({ ...task, status: retry ? 'retry-wait' : 'failed', error: classified, message: classified.message, retryAt, logs: safeLog(reason) });
      } finally {
        this.active.delete(task.id);
        if (!this.pumpPending && !this.closing) {
          this.pumpPending = true;
          queueMicrotask(() => { this.pumpPending = false; this.pump(); });
        }
      }
    })();
    await run.promise;
  }
  async action(id, action) {
    if (!['pause', 'cancel', 'resume', 'retry', 'connect-retry'].includes(action)) throw new Error('未知任务操作');
    const batch = Array.isArray(id);
    const ids = new Set(batch ? id : [id]);
    if ([...ids].some(value => typeof value !== 'string' || !value || value.length > 200)) throw new Error('任务编号无效');
    const tasks = batch ? this.store.list('task').filter(t => ids.has(t.id)) : [this.store.get('task', id)];
    if (!batch && !tasks[0]) throw new Error('任务不存在');
    const connectOnce = action === 'connect-retry';
    if (connectOnce && (batch || tasks[0].status !== 'failed' || tasks[0].item.platform !== '视频号' || tasks[0].error?.category !== 'wechat-connect')) throw Error('请选择需要连接微信的失败任务');
    const pending = [];
    // Transition the entire selection before yielding, otherwise completion of
    // the first aborted worker would immediately start another selected task.
    for (const task of tasks) {
      if (this.removing.has(task.id) || task.status === 'completed') continue;
      const run = this.active.get(task.id);
      if (action === 'pause' || action === 'cancel') {
        if (action === 'pause' && !running(task) && !waiting(task)) continue;
        if (run) { run.controller.abort(); pending.push(run.promise); }
        this.connectionRequests.delete(task.id);
        const message = action === 'cancel' ? '已取消，已完成的视频文件保留' : task.item.platform === '视频号' ? '已暂停，继续时将重新下载' : '已暂停，继续时尝试复用下载片段';
        this.save({ ...task, status: action === 'pause' ? 'paused' : 'cancelled', retryAt: null, message });
      } else {
        // A rapid resume may arrive before a cancelled worker has exited.
        // Queue the request now. The active media key prevents overlapping writes.
        if (this.closing || (run && !run.controller.signal.aborted) || task.status === 'queued') continue;
        if (batch && (action === 'resume' ? task.status !== 'paused' : task.status !== 'failed')) continue;
        if (connectOnce) this.connectionRequests.add(task.id);
        else this.connectionRequests.delete(task.id);
        const accountId = task.item.acquisition === 'wechat-collector' ? null : task.agentSession ? task.agentSession.id : this.engine.accounts?.active(task.item.platform)?.id || null;
        this.save({ ...task, item: { ...task.item, accountId }, status: 'queued', attempts: 0, retryAt: null, message: '等待下载', error: null, logs: '', interrupted: false });
      }
    }
    if (pending.length) await Promise.all(pending);
    this.store.flush();
    this.pump();
  }
  async close() {
    this.closing = true;
    clearTimeout(this.timer);
    const workers = [...this.active.values()];
    if (workers.length) {
      await this.action([...this.active.keys()], 'pause');
      await Promise.all(workers.map(run => run.promise));
    } else this.store.flush();
  }
}
