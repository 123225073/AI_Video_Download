import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyError, mediaKey } from '../electron/core.js';
import { Queue } from '../electron/queue.js';

const item = n => ({ platform: 'YouTube', url: `https://www.youtube.com/watch?v=test${n}`, sourceId: `test${n}`, title: `测试 ${n}` });
const idle = () => new Promise(resolve => setImmediate(resolve));
const blocked = (_task, _dir, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('CANCELLED')), { once: true }));
function fixture(t, download = blocked, options = {}) {
  const records = { task: new Map(), media: new Map() };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsha-queue-'));
  const settings = { savePath: dir, quality: 'best', retries: 2, archive: 'flat', skipDuplicates: true, concurrency: 2, ...options };
  const store = {
    reads: 0, writes: 0,
    get: (kind, id) => structuredClone(records[kind].get(id)),
    put: (kind, id, value) => records[kind].set(id, structuredClone(value)),
    remove: (kind, id) => records[kind].delete(id),
    list(kind) { this.reads++; return [...records[kind].values()].map(v => structuredClone(v)); },
    settings: () => settings,
    flush() { this.writes++; }
  };
  const queue = new Queue(store, { download }, () => {}, () => ({ freeMemory: 8 * 1024 ** 3, cores: 8, cpuBusy: 0 }));
  const filePath = path.join(dir, 'test.mp4');
  t.after(async () => {
    await queue.close();
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    fs.rmdirSync(dir);
  });
  return { store, queue, filePath, task: id => store.get('task', id) };
}

test('批量暂停覆盖运行、等待和待重试任务，暂停期间不补位，批量继续只写一次数据库', async t => {
  const starts = [];
  const { queue, store, task } = fixture(t, (...args) => { starts.push(args[0].id); return blocked(...args); });
  const ids = queue.enqueue([item(1), item(2), item(3), item(4)]).added;
  store.put('task', ids[3], { ...task(ids[3]), status: 'retry-wait', retryAt: Date.now() + 60000 });
  const before = store.writes;
  await queue.action([...ids, ids[0], 'already-removed'], 'pause');
  assert.deepEqual(starts, ids.slice(0, 2));
  assert.ok(ids.every(id => task(id).status === 'paused'));
  assert.equal(queue.active.size, 0);
  assert.equal(queue.scheduler().waiting, 0);
  assert.equal(store.writes, before + 1);
  await queue.action(ids, 'resume');
  assert.equal(queue.active.size, 2);
  assert.equal(queue.scheduler().waiting, 2);
  assert.equal(store.writes, before + 2);
  await queue.action(ids, 'cancel');
  assert.ok(ids.every(id => task(id).status === 'cancelled'));
  assert.equal(starts.length, 4);
});

test('快速暂停后继续不丢指令，也不会在旧进程退出前重复启动', async t => {
  let calls = 0, finishOld;
  const { queue, task } = fixture(t, (...args) => ++calls === 1 ? new Promise(resolve => { finishOld = resolve; }) : blocked(...args));
  const [id] = queue.enqueue([item(1)]).added;
  const pausing = queue.action(id, 'pause');
  const resuming = queue.action(id, 'resume');
  assert.equal(calls, 1);
  finishOld({});
  await Promise.all([pausing, resuming]);
  await idle();
  assert.equal(calls, 2);
  assert.equal(task(id).status, 'downloading');
});

test('批量移除期间无法重新激活选中的等待任务，未选中的任务正常补位', async t => {
  let finishOld;
  const calls = [];
  const { queue, task } = fixture(t, (...args) => {
    calls.push(args[0].id);
    return calls.length === 1 ? new Promise(resolve => { finishOld = resolve; }) : blocked(...args);
  }, { concurrency: 1 });
  const [first, second, third] = queue.enqueue([item(1), item(2), item(3)]).added;
  const removing = queue.removeRecords('task', [first, second]);
  await queue.action(second, 'retry');
  finishOld({});
  await removing;
  assert.deepEqual(calls, [first, third]);
  assert.equal(task(second), undefined);
  assert.equal(task(third).status, 'downloading');
});

test('已经完成、移除或重试的任务不接受上一轮迟到的进度', async t => {
  const events = [];
  const { queue, filePath, task } = fixture(t, async (_task, _dir, _signal, progress) => {
    events.push(progress);
    if (events.length === 1) throw Error('HTTP Error 404');
    fs.writeFileSync(filePath, 'fixture');
    return { filePath, size: 7 };
  });
  const [id] = queue.enqueue([item(1)]).added;
  await idle();
  events[0]({ status: 'processing', bytes: 2 });
  assert.equal(task(id).status, 'failed');
  await queue.action(id, 'retry');
  await idle();
  events[0]({ status: 'processing', bytes: 2 });
  events[1]({ status: 'processing', bytes: 4 });
  assert.equal(task(id).status, 'completed');
  assert.equal(task(id).logs, '');
  await queue.removeRecords('task', [id]);
  events[1]({ status: 'processing', bytes: 6 });
  assert.equal(task(id), undefined);
});

test('校验后文件损坏不得记为成功，手动重试使用独立路径并保留原文件', async t => {
  const runs = [];
  const { queue, store, filePath, task } = fixture(t, async current => {
    runs.push(current);
    if (runs.length === 1) { fs.writeFileSync(filePath, 'bad'); return { filePath, size: 8 }; }
    throw Error('INVALID_MEDIA ffprobe');
  });
  const [id] = queue.enqueue([item(1)]).added;
  await idle();
  assert.equal(task(id).status, 'failed');
  assert.equal(task(id).error.category, 'merge');
  assert.deepEqual(store.list('media'), []);
  await queue.action(id, 'retry');
  await idle();
  await queue.action(id, 'retry');
  await idle();
  assert.equal(runs[1].id, id);
  assert.ok(runs[1].options.force && runs[1].fileId);
  assert.notEqual(runs[1].fileId, runs[2].fileId);
  assert.equal(fs.readFileSync(filePath, 'utf8'), 'bad');
  queue.enqueue([item(1)]);
  await idle();
  assert.equal(runs[3].options.force, true, '从首页重新提交同一链接时也不复用损坏的文件');
});

test('关闭跳过重复时保留已有媒体，完成时保留下载期间编辑的标签', async t => {
  let finish, options;
  const { queue, store, filePath } = fixture(t, current => {
    options = current.options;
    return new Promise(resolve => { finish = resolve; });
  }, { skipDuplicates: false });
  fs.writeFileSync(filePath, 'fixture');
  const id = mediaKey(item(1));
  const media = { id, filePath, size: 7, tags: ['旧标签'] };
  store.put('media', id, media);
  queue.enqueue([item(1)]);
  store.put('media', id, { ...media, tags: ['新标签'] });
  finish({ filePath, size: 7 });
  await idle();
  assert.equal(options.force, true);
  assert.deepEqual(store.get('media', id).tags, ['新标签']);
});

test('并发网络失败不会缩短同平台的限流时间或提前补位', async t => {
  const { queue, task } = fixture(t, async current => {
    throw Error(current.item.sourceId === 'test1' ? 'HTTP Error 429' : 'ETIMEDOUT');
  });
  const [id, , waiting] = queue.enqueue([item(1), item(2), item(3)]).added;
  await idle();
  assert.ok(queue.scheduler().cooldowns[0].until >= task(id).retryAt);
  assert.equal(task(waiting).status, 'queued');
});

test('空闲时不重复读取数据库，队列重新有任务能立即启动', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const { store, queue, task } = fixture(t);
  queue.pump();
  const reads = store.reads;
  t.mock.timers.tick(10000);
  assert.equal(store.reads, reads);
  const [id] = queue.enqueue([item(1)]).added;
  assert.equal(task(id).status, 'downloading');
});

test('网络和平台错误按真实异常识别，不被视频编号、签名地址中的数字或文本干扰', () => {
  for (const text of [
    '[youtube] a429ab404ab: HTTP Error 502: Bad Gateway',
    'https://example.test/404?token=429&reason=removed fetch failed',
    'EAI_AGAIN', 'getaddrinfo ENOTFOUND', 'net::ERR_CONNECTION_RESET',
    'WECHAT_INCOMPLETE_DOWNLOAD', 'WECHAT_SERVICE_HTTP_503', 'HTTP Error 503: Service Unavailable', 'IncompleteRead(600 bytes read)'
  ]) {
    const result = classifyError(text);
    assert.equal(result.category, 'network', text);
    assert.equal(result.retryable, true, text);
  }
  assert.equal(classifyError('https://example.test/video/429 HTTP Error 404').category, 'unavailable');
  assert.equal(classifyError('WECHAT_SERVICE_HTTP_429').category, 'rate-limit');
  assert.equal(classifyError('HTTP Error 401').retryable, false);
  assert.equal(classifyError('HTTP Error 403').retryable, false);
  assert.equal(classifyError('net::ERR_BLOCKED_BY_CLIENT').retryable, false);
});

test('抖音未返回媒体或要求验证时不误判登录过期、不自动重复请求', async t => {
  const { queue, task } = fixture(t, async current => {
    throw Error(current.item.sourceId === 'test1' ? 'DOUYIN_NO_MEDIA' : 'DOUYIN_VERIFY_REQUIRED');
  });
  let expirations = 0;
  queue.engine.accounts = { active: () => ({ id: 'current' }), markExpired: () => expirations++ };
  const ids = queue.enqueue([1, 2].map(n => ({ ...item(n), platform: '抖音', url: `https://www.douyin.com/video/${n}` }))).added;
  await idle();
  assert.equal(expirations, 0);
  assert.deepEqual(ids.map(id => task(id).error.category), ['extractor', 'verification']);
  assert.ok(ids.every(id => task(id).status === 'failed'));
  assert.match(task(ids[1]).message, /账号管理.*安全验证/);
});

test('入队时资料库写入失败不遗留后台任务，用户重新提交可正常下载', async t => {
  const { queue, store } = fixture(t);
  const flush = store.flush;
  store.flush = () => { throw Error('ENOSPC'); };
  assert.throws(() => queue.enqueue([item(1), item(2)]), /ENOSPC/);
  store.flush = flush;
  queue.pump();
  assert.equal(queue.active.size, 0);
  assert.equal(store.list('task').length, 0);
  assert.equal(queue.enqueue([item(1), item(2)]).added.length, 2);
});

test('文件已通过校验时资料库暂时不可写不应覆盖媒体完成状态或重复传输', async t => {
  let finish;
  const { queue, store, filePath, task } = fixture(t, () => new Promise(resolve => { finish = resolve; }));
  const [id] = queue.enqueue([item(1)]).added;
  fs.writeFileSync(filePath, 'fixture');
  const flush = store.flush;
  store.flush = () => { throw Error('EBUSY'); };
  store.autoSave = () => { try { store.flush(); } catch { store.saveFailures = 1; } };
  finish({ filePath, size: 7 });
  await idle();
  store.flush = flush;
  assert.equal(task(id).status, 'completed');
  assert.equal(store.saveFailures, 1, '由资料库提示暂未保存并安排重试');
  assert.equal(store.list('media').length, 1);
  assert.equal(queue.enqueue([item(1)]).added.length, 0);
});

test('视频号下载默认静默，只有明确单次连接才可以启动微信，批量重试不继承授权', async t => {
  const quiet = [];
  const { queue, task } = fixture(t, async t => {
    quiet.push(t.quietDownload);
    throw Error('WECHAT_CONNECT_REQUIRED');
  });
  const [id] = queue.enqueue([{platform:'视频号',url:'https://weixin.qq.com/sph/abc',sourceId:'abc',title:'test'}]).added;
  await idle();
  assert.equal(task(id).status,'failed');
  await assert.rejects(queue.action([id],'connect-retry'));
  await queue.action(id,'connect-retry');
  await idle();
  await queue.action([id],'retry');
  await idle();
  assert.deepEqual(quiet,[true,false,true]);
});
