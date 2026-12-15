import fs from 'node:fs';
import path from 'node:path';
import { reusableMediaSize } from './queue.js';
import net from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { channelFile, pipePath } from '../cli/protocol.mjs';
import { selectItems, checkVideoOptions } from '../cli/options.mjs';
import { safeLog, validSource, platformOf, mediaKey } from './core.js';
import { accountReport, collectorSession, sameVideoSession, videoSession } from './agent-session.js';
import { fetchForAgent, matchesAgentMedia } from './agent-fetch.js';
import { localDirectory, verifiedVideo } from './agent-file.js';

const failure = (message, code = 'INVALID_ARGUMENT', exitCode = 2) => Object.assign(new Error(message), { code, exitCode });
const itemFields = ['key', 'url', 'platform', 'sourceId', 'part', 'title', 'author', 'collection', 'duration', 'thumbnail', 'height', 'available', 'publishedAt', 'creatorId', 'creatorUrl', 'acquisition'];
const urlFields = new Set(['url', 'creatorUrl', 'listUrl', 'thumbnail', 'avatar', 'source']);

// Only the public identifiers needed to locate the work or creator may leave the app.
function publicUrl(value) {
  if (!value) return value;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    const platform = platformOf(url.href);
    const params = new URLSearchParams(url.search);
    url.search = url.hash = '';
    const retain = (name, pattern) => {
      const v = params.get(name);
      if (v && pattern.test(v)) url.searchParams.set(name, v);
    };
    if (platform === 'YouTube') {
      retain('v', /^[\w-]{1,128}$/);
      retain('list', /^[\w-]{1,128}$/);
    } else if (platform === 'B站') retain('p', /^\d{1,8}$/);
    else if (platform === '抖音') retain('modal_id', /^\d{1,32}$/);
    else if (platform === '视频号') {
      retain('oid', /^[\w-]{1,280}=?$/);
      retain('username', /^[\w.@-]{1,300}$/);
    }
    return url.href;
  } catch { return ''; }
}

const publicText = text => text.replace(/https?:\/\/[^\s<>"']+/gi, publicUrl);

function fields(value, keys, internal = false) {
  const result = {};
  for (const key of keys) {
    const v = value?.[key];
    if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) continue;
    if (typeof v !== 'string' || internal) result[key] = v;
    else if (urlFields.has(key)) result[key] = publicUrl(v);
    else result[key] = publicText(v);
  }
  return result;
}
const queueItem = item => fields(item, [...itemFields, 'objectNonceId'], true);
const itemSession = (accounts, item) => item.acquisition === 'wechat-collector' && item.platform === '视频号'
  ? collectorSession() : videoSession(accounts, item.platform);
export const publicItem = item => fields(item, itemFields);

function publicTask(task) {
  return {
    ...fields(task, ['id', 'status', 'message', 'filePath', 'size', 'duration', 'createdAt']),
    item: publicItem(task.item),
    progress: task.progress && fields(task.progress, ['status', 'bytes', 'total', 'speed', 'eta', 'message']),
    error: task.error && fields(task.error, ['category', 'message', 'retryable'])
  };
}
function publicRecord(r, exportItem) {
  return {
    ...fields(r, ['id', 'total', 'scanned', 'status', 'complete', 'message', 'recoveryAvailable', 'createdAt', 'metadataMessage', 'metadataPending']),
    creator: fields(r.creator, ['id', 'platform', 'name', 'avatar', 'url', 'listUrl', 'source', 'sourceObjectId', 'supported', 'adapter', 'total', 'reason', 'identityStatus', 'needsCollector']),
    filters: r.filters && fields(r.filters, ['period', 'from', 'to', 'limit', 'keyword', 'excludeDownloaded', 'includeUnknown', 'videoOnly']),
    skipped: r.skipped && fields(r.skipped, ['keyword', 'downloaded', 'unknown-date', 'date']),
    restartRequired: Boolean(r.restartRequired), items: r.items.map((item, index) => exportItem(item, r.id, index))
  };
}

// Never put temporary query parameters or collector nonces in a JSON manifest.
// Saved creator records can be resolved after restart. An inspect-only reference
// is bound to one account session and exists only in this process.
function manifestItems(store, accounts) {
  const refs = new Map();
  const expired = () => failure('清单中的临时链接已失效或被改动，请重新 inspect 或使用原博主清单 --record', 'MANIFEST_EXPIRED');
  function exportItem(item, recordId, index) {
    const row = publicItem(item);
    let removedParams = false;
    if (row.url && item.url !== row.url) {
      const visible = new URL(row.url).searchParams;
      removedParams = [...new URL(item.url).searchParams.keys()].some(
        name => !visible.has(name) && !/^(?:utm_\w+|si|feature|spm_id_from|share_source|t)$/i.test(name)
      );
    }
    if (!item.objectNonceId && !removedParams && item.sourceId === row.sourceId && !(recordId && item.acquisition === 'wechat-collector')) return row;
    if (recordId) return { ...row, recordId, recordIndex: index };
    const localRef = randomBytes(16).toString('hex');
    if (refs.size >= 9000) refs.delete(refs.keys().next().value);
    refs.set(localRef, { item: queueItem(item), session: itemSession(accounts, item) });
    return { ...row, localRef };
  }
  function restore(items) {
    const records = new Map();
    return items.map(row => {
      if (!row || typeof row.url !== 'string') throw failure('清单缺少有效的作品链接');
      if (!Object.hasOwn(row, 'localRef') && !Object.hasOwn(row, 'recordIndex')) return row;
      let item, creator;
      if (row.localRef) {
        const ref = refs.get(row.localRef);
        if (!ref) throw expired();
        if (!sameVideoSession(accounts, ref.session)) throw failure('识别时的账号已变化，请重新识别', 'ACCOUNT_CHANGED', 1);
        item = ref.item;
      } else if (typeof row.recordId === 'string' && Number.isSafeInteger(row.recordIndex) && row.recordIndex >= 0) {
        if (!records.has(row.recordId)) records.set(row.recordId, store.get('creator', row.recordId));
        const record = records.get(row.recordId);
        item = record?.items?.[row.recordIndex];
        creator = record?.creator;
      }
      if (!item) throw expired();
      const original = publicItem(item);
      if (['key', 'platform', 'url', 'sourceId', 'part', 'creatorId', 'acquisition'].some(k => row[k] !== original[k])) throw expired();
      if (item.acquisition !== 'wechat-collector' && creator?.accountId && creator.accountId !== accounts?.active(creator.platform)?.id) {
        throw failure('博主清单使用的账号已变化，请重新识别', 'ACCOUNT_CHANGED', 1);
      }
      return item;
    });
  }
  return { exportItem, restore };
}

function publicSearch(record) {
  return {
    ...fields(record, ['id', 'platform', 'keyword', 'status', 'message', 'searchedAt', 'canContinue', 'busy', 'partial']),
    users: record.users?.map(user => fields(user, ['platform', 'id', 'name', 'url', 'avatar', 'description', 'followers', 'videos', 'followersText', 'videosText', 'idKind']))
  };
}
function publicNotes(record, detail = false) {
  return {
    ...fields(record, ['id', 'platform', 'keyword', 'status', 'message', 'scanned', 'createdAt', 'busy', 'unknown', 'canContinue']),
    options: record.options && fields(record.options, ['platform', 'keyword', 'limit', 'from', 'to', 'includeUnknown']),
    action: record.action && fields(record.action, ['id', 'kind', 'message', 'retryable', 'label', 'dismissed']),
    partial: detail ? record.partial : ['needs-action', 'interrupted', 'cancelled'].includes(record.status),
    items: record.items?.map(item => {
      const row = fields(item, [...itemFields, 'id', 'type', 'likes', 'publishedAtSource']);
      if (!detail) return row;
      const images = item.images?.filter(url => typeof url === 'string').map(publicUrl);
      return { ...row, ...fields(item, ['text', 'bodyComplete']), images };
    })
  };
}

// A skipped entry is successful only if it corresponds to a reusable file.
// Never satisfy a new request with an older copy of a still-running download.
async function submitDownload(selected, options, bindings, {queue, store, engine, accounts}, deadline) {
  const settings = store.settings();
  const savePath = options.output && localDirectory(path.resolve(options.output));
  const pending = new Set(queue.tasks().filter(t => !['completed', 'failed', 'cancelled'].includes(t.status)).map(t => t.item.key));
  const canReuse = !options.force && settings.skipDuplicates;
  const existing = [], skipped = [], fresh = [], sessions = [];
  let conflicts = 0, unavailable = 0;
  for (const [index,item] of selected.entries()) {
    const key = mediaKey(item);
    const title = fields(item, ['title']).title;
    if (item.available === false) {
      unavailable++;
      skipped.push({ title, reason: '条目不可用' });
    } else if (pending.has(key)) {
      conflicts++;
      skipped.push({ title, reason: '已在任务队列中' });
    } else {
      const media = canReuse && store.get('media', key);
      const quality = item.platform === '视频号' ? 'best' : options.quality || settings.quality;
      if (matchesAgentMedia(media, bindings[index], quality, accounts)) {
        const file = await verifiedVideo(media, engine, savePath, deadline);
        existing.push({ id: media.id, ...file });
        skipped.push({ title, reason: '文件已在媒体库中' });
      } else {
        fresh.push(queueItem(item));
        sessions.push(bindings[index]);
        pending.add(key);
      }
    }
  }
  if (bindings.some(binding => !sameVideoSession(accounts,binding))) {
    throw failure('账号已变更，请重新识别', 'ACCOUNT_CHANGED', 1);
  }
  if (Date.now() >= deadline) throw failure('等待超时，请核对任务状态后再操作', 'TIMEOUT', 3);
  let added = [];
  if (fresh.length) {
    if (savePath) { fs.mkdirSync(savePath, { recursive: true }); fs.accessSync(savePath, fs.constants.W_OK); }
    const result = queue.enqueue(fresh, { savePath, quality: options.quality, archive: options.archive, force: true }, sessions);
    added = result.added;
    skipped.push(...result.skipped.map(entry => fields(entry, ['title', 'reason'])));
    conflicts += fresh.length - added.length;
  }
  if (!added.length && !existing.length) {
    if (conflicts) throw failure('所选作品已在队列中，请先查询任务状态，未交接旧文件', 'TASK_CONFLICT', 4);
    throw failure('未创建新任务，请检查作品可用性', 'NO_DOWNLOAD', 4);
  }
  return { added, skipped, existing, files: existing, ...(conflicts || unavailable ? { partial: true } : {}) };
}

export function createAgentHandler({ dispatch, engine, queue, store, accounts, creators, userSearch, contentSearch, contentStudio, parse, identify, busy, status, stop, creatorChanged }) {
  const manifests = manifestItems(store, accounts);
  return async ({ command, source, options = {}, items, input, deadline }) => {
    if (command === 'fetch') return fetchForAgent({ source, options, deadline }, { accounts, engine, parse, store, queue, busy });
    if (command === 'call') {
      // Aliases that surface the same records must use the same URL and field rules.
      if (typeof source !== 'string') throw failure('请指定操作名');
      let data;
      try { data = await dispatch(source, input); }
      catch (error) {
        if (source.startsWith('user-search') && error.details) error.details = publicSearch(error.details);
        throw error;
      }
      if (source.startsWith('creator-') && data?.creator && Array.isArray(data.items)) {
        return { ...publicRecord(data, manifests.exportItem), ...fields(data, ['source', 'partial']) };
      }
      if (source.startsWith('user-search') && data?.users) return publicSearch(data);
      if (['content-search', 'content-more', 'content-last'].includes(source) && data?.items) return publicNotes(data, true);
      if (source === 'transcription-source') return fields(data, ['file', 'url']);
      return data;
    }
    if (command === 'articles') {
      if (options.id) return dispatch('articles-path',{id:options.id,...(options.output && {output:options.output})});
      if (source) return dispatch('articles-export',{url:source,...(options.output && {output:options.output})});
      return dispatch('articles-list',{});
    }
    if (command === 'notes') {
      if (busy('parse')) throw failure('正在搜索或二创，请稍后重试', 'BUSY', 1);
      const r = options.record ? await contentSearch.more(options.record) : await contentSearch.start(options.platform, source, {limit:options.limit,from:options.from,to:options.to,includeUnknown:options['include-unknown']});
      return publicNotes(r);
    }
    if(command==='clone'){if(busy('parse'))throw failure('正在搜索或二创，请稍后重试','BUSY',1);const d=await contentStudio.clone(options.record,options.id);return {id:d.id,title:d.title,status:d.status,message:d.message};}
    if(command==='drafts'){if(!options.id)return {drafts:contentStudio.list()};const d=contentStudio.get(options.id);return {id:d.id,title:d.title,body:d.body,status:d.status,message:d.message,assets:d.assets.map(a=>({id:a.id,file:a.file,origin:a.origin})),source:{platform:d.source.platform,author:d.source.author}};}
    if (command === 'search') {
      if (busy('parse')) throw failure('正在识别或搜索，请稍后重试', 'BUSY', 1);
      try { return publicSearch(options.record ? await userSearch.more(options.record) : await userSearch.start(options.platform, source)); }
      catch (error) { if (error.details) error.details = publicSearch(error.details); throw error; }
    }
    if (command === 'environment') return { components: await engine.environment() };
    if (command === 'accounts') {
      try { checkVideoOptions(command, source, options); } catch { throw failure('账号查询参数无效'); }
      return accountReport(accounts, engine, options.platform);
    }
    if (command === 'tasks') {
      const tasks = queue.tasks().filter(t => !options.id || t.id === options.id);
      if (options.id && !tasks.length) throw failure('任务不存在', 'NOT_FOUND');
      const current = queue.scheduler();
      const scheduler = fields(current, ['requested', 'upper', 'resourceLimit', 'reason', 'active', 'waiting']);
      if (current.cooldowns) scheduler.cooldowns = current.cooldowns.map(entry => fields(entry, ['platform', 'until']));
      return { tasks: tasks.map(publicTask), scheduler };
    }
    if (command === 'task') { await queue.action(options.id, options.action); return { tasks: queue.tasks().filter(t => t.id === options.id).map(publicTask) }; }
    if (command === 'media') {
      const media = queue.media().filter(m => !options.id || m.id === options.id);
      if (options.id && !media.length) throw failure('媒体不存在', 'NOT_FOUND');
      return { media: media.map(m => ({
        ...publicItem(m), ...fields(m, ['id', 'filePath', 'size', 'duration', 'height', 'quality']),
        tags: (m.tags || []).filter(t => typeof t === 'string').map(publicText), exists: reusableMediaSize(m) > 0
      })) };
    }
    if (command === 'probe') return { filePath: options.file, ...fields(await engine.verify(path.resolve(options.file)), ['size', 'duration', 'height']) };
    if (command === 'service') { if (source === 'stop') { if (busy()) throw failure('仍有任务或读取操作，后台未停止', 'BUSY', 1); if (!status().background) throw failure('桌面应用正在使用，请通过界面退出', 'GUI_ACTIVE', 1); stop(); return { stopping: true }; } return status(); }
    if (command === 'inspect') {
      const groups = await parse(source, options.limit || 30, true);
      const errors = groups.filter(g => g.error).map(g => ({ ...fields(g, ['platform', 'category']), message: safeLog(g.error) }));
      const visible = groups.filter(g => !g.error).map(g => ({
        ...fields(g, ['url', 'platform', 'title', 'total', 'complete', 'metadataOnly']),
        items: g.items.map(item => manifests.exportItem(item))
      }));
      const result = { groups: visible, items: visible.flatMap(g => g.items), errors };
      if (!result.items.length) throw Object.assign(failure(errors[0]?.message || '没有识别到视频', errors[0]?.category || 'EMPTY_LIST', 1), { details: result });
      if (errors.length) result.partial = true;
      return result;
    }
    if (command === 'creator') {
      if (userSearch?.active) throw failure('正在搜索用户，请稍后读取博主', 'BUSY', 1);
      if (busy('parse')) throw failure('正在识别链接，请稍后读取博主', 'BUSY', 1);
      let record = options.record ? store.get('creator', options.record) : await identify(source);
      if (!record) throw failure('博主记录不存在', 'NOT_FOUND');
      if (options.refresh) { record = await creators.refresh(record.id); creatorChanged?.(record); return { ...publicRecord(record, manifests.exportItem), partial: record.metadataPending > 0 }; }
      if (options.record && !options.continue) { creatorChanged?.(record); return publicRecord(record, manifests.exportItem); }
      const filters = { limit: options.limit || 50, period: options.period || 'all', from: options.from, to: options.to, keyword: options.keyword, includeUnknown: options['include-unknown'], excludeDownloaded: !options['include-downloaded'] };
      let first = true;
      while (true) {
        const before = record.scanned;
        record = await creators.page(record.id, filters, !options.record && first, Boolean(options.record && first)); first = false;
        if (record.complete || ['limited', 'interrupted', 'cancelled', 'browser-end'].includes(record.status) || record.scanned === before) break;
      }
      creatorChanged?.(record);
      return { ...publicRecord(record, manifests.exportItem), partial: ['interrupted', 'cancelled'].includes(record.status) };
    }
    if (command === 'download') {
      let list;
      if (options.record) { const r = store.get('creator', options.record); if (!r) throw failure('博主记录不存在', 'NOT_FOUND'); list = r.items; }
      else if (items) list = items;
      else {
        const groups = await parse(source, options.limit || 30, true);
        if (groups.some(g => g.error)) throw failure('部分链接解析失败；请先 inspect 核对清单再下载', 'PARSE_FAILED', 1);
        list = groups.flatMap(g => g.items || []);
      }
      let selected = selectItems(list, options);
      if (selected.length > 1000) throw failure('一次 CLI 提交最多 1000 条，请分批选择', 'BATCH_LIMIT');
      if (items) selected = manifests.restore(selected);
      for (const item of selected) { validSource(item.url); if (platformOf(item.url) !== item.platform) throw failure('清单平台与链接不一致'); }
      const bindings = selected.map(item => {
        const binding = itemSession(accounts, item);
        if (binding.state === 'pending') throw failure('请先完成或取消账号登录', 'LOGIN_PENDING', 1);
        if (binding.platform === '抖音' && binding.state !== 'saved') throw failure('请先登录抖音', 'LOGIN_REQUIRED', 1);
        if (binding.mode !== 'collector' && !items && item.accountId && item.accountId !== binding.id) throw failure('账号已变更，请重新识别', 'ACCOUNT_CHANGED', 1);
        return binding;
      });
      return submitDownload(selected, options, bindings, {queue,store,engine,accounts},
        Number.isSafeInteger(deadline) ? Math.min(deadline, Date.now()+86400000) : Date.now()+3600000);
    }
    throw failure('未知 CLI 命令');
  };
}
export async function startAgentServer(directory, handler) {
  const token = randomBytes(32).toString('hex'), sockets = new Set(); let active = 0, lastUsed = Date.now(), closing = false;
  const server = net.createServer(socket => {
    sockets.add(socket); socket.setEncoding('utf8'); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket)); socket.setTimeout(10000, () => socket.destroy());
    let body = '', dispatched = false;
    socket.on('data', async data => {
      if (dispatched) return; body += data.toString('utf8');
      if (body.length > 1024 * 1024) { socket.end(JSON.stringify({ ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: '请求过大，请分批提交' }, exitCode: 2 }) + '\n'); dispatched = true; return; }
      if (!body.includes('\n')) return; dispatched = true;
      try {
        const request = JSON.parse(body.slice(0, body.indexOf('\n')));
        if (typeof request.token !== 'string' || !/^[a-f0-9]{64}$/.test(request.token) || !timingSafeEqual(Buffer.from(request.token), Buffer.from(token))) throw failure('本机通道认证失败', 'UNAUTHORIZED', 1);
        socket.setTimeout(0);
        active++; lastUsed = Date.now();
        try { const data = await handler(request); socket.end(JSON.stringify({ ok: !data.partial, command: request.command, data, ...(data.partial ? { exitCode: 4, error: { code: 'PARTIAL_RESULT', message: '部分读取未完成，请查看 errors 或 message' } } : {}) }) + '\n'); }
        finally { active--; lastUsed = Date.now(); }
      } catch (error) { if (!socket.destroyed) socket.end(JSON.stringify({ ok: false, error: { code: error.code || 'COMMAND_FAILED', message: safeLog(error.message), details: error.details }, exitCode: error.exitCode || 1 }) + '\n'); }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipePath(directory), resolve); });
  server.on('error', () => {});
  fs.writeFileSync(channelFile(directory), JSON.stringify({ token }), { mode: 0o600 });
  return { get active() { return active; }, get lastUsed() { return lastUsed; }, close() { if (closing) return; closing = true; for (const socket of sockets) socket.destroy(); server.close(); try { if (JSON.parse(fs.readFileSync(channelFile(directory), 'utf8')).token === token) fs.unlinkSync(channelFile(directory)); } catch {} } };
}
