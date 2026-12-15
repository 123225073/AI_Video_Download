import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAgentHandler, publicItem, startAgentServer } from '../electron/agent.js';
import { mediaKey } from '../electron/core.js';
import { Queue } from '../electron/queue.js';

import { createHash } from 'node:crypto';
import { videoSession } from '../electron/agent-session.js';

// Hash real bytes on disk. Decoding is exercised by the bundled CLI smoke test.
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'fengsha-legacy-'));
const filePath = path.join(temp,'sample.mp4');
const bytes = Buffer.from('controlled media bytes');
const sha256 = createHash('sha256').update(bytes).digest('hex');
fs.writeFileSync(filePath,bytes);
test.after(()=>{fs.unlinkSync(filePath);fs.rmdirSync(temp);});
const video = id => ({ platform: 'YouTube', sourceId: id, title: '同名视频', url: 'https://www.youtube.com/watch?v=' + id });
const secret = 'PRIVATE_TEST_MARKER';
const collector = {
  platform: '视频号', sourceId: '12345', creatorId: 'test@finder', title: '作品',
  url: 'https://channels.weixin.qq.com/web/pages/feed?oid=12345&username=test%40finder&nid=' + secret + '&extra=' + secret,
  acquisition: 'wechat-collector', objectNonceId: secret, cookie: secret, accountId: secret,
  thumbnail: 'https://cdn.invalid/image?signature=' + secret,
  creatorUrl: 'https://channels.weixin.qq.com/web/pages/profile?username=test%40finder&ticket=' + secret
};
const clean = value => assert.doesNotMatch(JSON.stringify(value), /PRIVATE_TEST_MARKER|objectNonceId|[?&]nid=|xsec_token|signedUrl|cookie/i);

function fixture(items = [video('a')]) {
  const db = { media: new Map(), task: new Map(), creator: new Map() };
  const settings = { skipDuplicates: true, quality: 'best', retries: 0 };
  const store = {
    settings: () => settings, list: kind => [...db[kind].values()],
    get: (kind, id) => db[kind].get(id), put: (kind, id, obj) => db[kind].set(id, obj), flush() {}
  };
  const accounts = { active: () => null };
  const queue = new Queue(store, { accounts }, () => {});
  queue.pump = () => {};
  const parse = async () => [{ platform: items[0].platform, url: items[0].url, accountId: secret, items, headers: secret, signedUrl: secret }];
  const engine = {verify: async () => ({size:bytes.length, duration:3})};
  const config = { accounts, engine, queue, store, parse, busy: () => false };
  const handler = createAgentHandler(config);
  const download = (rows, options = {}) => handler({ command: 'download', items: rows, options });
  const remember = item => db.media.set(mediaKey(item), { ...item, id: mediaKey(item), filePath, duration: 3,
    size: bytes.length, sha256, quality:'best', agentSession:videoSession(accounts,item.platform) });
  return { db, config, settings, handler, download, remember };
}

test('强制下载有旧文件也只返回新任务，在途或暂停时明确报冲突', async () => {
  const f = fixture(), a = video('a');
  f.remember(a);
  const result = await f.download([a], { force: true });
  assert.equal(result.added.length, 1);
  assert.deepEqual(result.existing, []);
  assert.deepEqual(result.files, []);
  const task = f.db.task.get(result.added[0]);
  assert.equal(task.options.force, true);
  for (const status of ['queued', 'processing', 'downloading', 'retry-wait', 'paused']) {
    task.status = status;
    await assert.rejects(f.download([a], { force: true }), { code: 'TASK_CONFLICT', exitCode: 4 });
    await assert.rejects(f.download([a]), { code: 'TASK_CONFLICT', exitCode: 4 });
  }
  assert.equal(f.db.task.size, 1);
});

test('多选同名视频按作品区分复用、在途、新任务及不可用项目，没有漏报', async () => {
  const f = fixture(), a = video('a'), b = video('b'), c = video('c'), d = { ...video('d'), available: false };
  f.remember(a); f.remember(b); f.remember(d);
  await f.download([b], { force: true });
  const mixed = await f.download([a, b, c, d], { all: true });
  assert.equal(mixed.partial, true);
  assert.equal(mixed.skipped.length, 3);
  assert.deepEqual(mixed.existing.map(m => m.id), [mediaKey(a)]);
  assert.deepEqual(mixed.files, mixed.existing);
  assert.deepEqual(mixed.added.map(id => f.db.task.get(id).item.sourceId), ['c']);
  const skipped = await f.download([d, a], { all: true });
  assert.equal(skipped.partial, true);
  assert.deepEqual(skipped.added, []);
  assert.deepEqual(skipped.files.map(m => m.id), [mediaKey(a)]);
  await assert.rejects(f.download([d]), { code: 'NO_DOWNLOAD', exitCode: 4 });
  const reuse = await f.download([a]);
  assert.ok(!reuse.partial);
  assert.equal(reuse.files[0].filePath, filePath);
  f.settings.skipDuplicates = false;
  const fresh = await f.download([a]);
  assert.equal(fresh.added.length, 1);
  assert.deepEqual(fresh.existing, []);
});

test('inspect 不返回凭据或微信内部标识，直接下载和导入旧、新清单仍使用原始定位信息', async () => {
  for (const mode of ['direct', 'list', 'old-list']) {
    const f = fixture([collector]);
    const inspected = await f.handler({ command: 'inspect', source: collector.url });
    clean(inspected);
    assert.equal(inspected.groups[0].items[0].localRef, inspected.items[0].localRef);
    assert.equal(new URL(inspected.items[0].url).searchParams.get('oid'), '12345');
    assert.equal(inspected.items[0].thumbnail, 'https://cdn.invalid/image');
    const rows = mode === 'list' ? JSON.parse(JSON.stringify(inspected.items)) : [collector];
    const result = mode === 'direct' ? await f.handler({ command: 'download', source: collector.url }) : await f.download(rows);
    const task = f.db.task.get(result.added[0]);
    assert.equal(task.item.url, collector.url);
    assert.equal(task.item.objectNonceId, secret);
    assert.equal(task.item.cookie, undefined);
    assert.equal(task.item.accountId, null);
    assert.equal(task.item.localRef, undefined);
    task.progress = { bytes: 77, cookie: secret, signedUrl: secret };
    task.error = { category: 'network', message: '地址 ' + collector.url, internal: secret };
    f.config.queue.scheduler = () => ({ active: 1, cookie: secret, cooldowns: [{ platform: '视频号', until: 3, token: secret }] });
    const snapshot = await f.handler({ command: 'tasks' });
    clean(snapshot); assert.equal(snapshot.tasks[0].progress.bytes, 77);
    clean(await f.handler({ command: 'task', options: { id: task.id, action: 'pause' } }));
    f.remember(collector);
    clean(await f.handler({ command: 'media' }));
    assert.equal(task.item.objectNonceId, secret);
  }
});

test('常规清单重启后可用，保留 YouTube 作品、B站分 P 和视频号公开标识', async () => {
  const items = [
    { ...video('abc'), url: 'https://www.youtube.com/watch?v=abc&si=' + secret },
    { platform: 'B站', sourceId: 'BV1abc', part: 2, url: 'https://www.bilibili.com/video/BV1abc?p=2&spm_id_from=' + secret },
    { platform: '视频号', sourceId: 'video123', url: 'https://weixin.qq.com/sph/video123' }
  ];
  const f = fixture(items);
  const response = await f.handler({ command: 'inspect' });
  clean(response);
  assert.ok(response.items.every(item => !item.localRef));
  const restarted = createAgentHandler(f.config);
  const result = await restarted({ command: 'download', items: JSON.parse(JSON.stringify(response.items)), options: { all: true } });
  assert.deepEqual(result.added.map(id => f.db.task.get(id).item.url), [
    video('abc').url, 'https://www.bilibili.com/video/BV1abc?p=2', items[2].url
  ]);
  assert.ok(!result.partial);
});

test('临时清单被改写、跨进程或账号变化时拒绝整批提交，原始链接不会出现在错误中', async () => {
  const item = { ...video('private'), url: video('private').url + '&t%6fken=' + secret + '#token=' + secret };
  const f = fixture([item]);
  f.config.accounts.active = () => ({ id: 'userA', platform: 'YouTube', lastSync: 1 });
  const inspected = await f.handler({ command: 'inspect' });
  clean(inspected);
  const [row] = inspected.items;
  assert.ok(row.localRef);
  for (const bad of [{ ...row, url: video('other').url }, { ...row, sourceId: 'other' }, { ...row, localRef: 'unknown' }]) {
    await assert.rejects(f.download([video('public'), bad], { all: true }), { code: 'MANIFEST_EXPIRED', exitCode: 2 });
  }
  const restarted = createAgentHandler(f.config);
  await assert.rejects(restarted({ command: 'download', items: inspected.items }), { code: 'MANIFEST_EXPIRED', exitCode: 2 });
  f.config.accounts.active = () => ({ id: 'userB', platform: 'YouTube', lastSync: 2 });
  await assert.rejects(f.download(inspected.items), { code: 'ACCOUNT_CHANGED' });
  assert.equal(f.db.task.size, 0);
});

test('博主清单重启后按本机原记录还原，记录被替换时拒绝错配', async () => {
  const f = fixture();
  const record = {
    id: 'saved', items: [collector], creator: { id: 'author', platform: '视频号', accountId: secret, url: collector.creatorUrl, source: collector.url, extra: secret },
    filters: { keyword: '作品', headers: secret }, skipped: { cookie: secret }
  };
  f.db.creator.set(record.id, record);
  const exported = await f.handler({ command: 'creator', options: { record: record.id } });
  clean(exported);
  const restarted = createAgentHandler(f.config);
  const request = { command: 'download', items: JSON.parse(JSON.stringify(exported.items)) };
  const result = await restarted(request);
  assert.equal(f.db.task.get(result.added[0]).item.objectNonceId, secret);
  record.items[0] = video('replacement');
  await assert.rejects(restarted(request), { code: 'MANIFEST_EXPIRED' });
  assert.equal(f.db.task.size, 1);
});

test('搜索、作品、报错详情和网址型来源 ID 均不带内部字段或敏感参数', async () => {
  const sourceId = 'https://www.youtube.com/watch?v=abc&OTHER=' + secret;
  const item = { ...collector, sourceId, avatar: collector.thumbnail, title: '原作品 ' + sourceId };
  const visible = publicItem(item);
  clean(visible); assert.equal(visible.sourceId, video('abc').url);
  const search = { users: [item], accountId: secret, message: '链接 ' + collector.url };
  const handler = createAgentHandler({
    busy: () => false,
    userSearch: { start: async () => search, more: async () => { throw Object.assign(Error('失败'), { details: search }); } },
    contentSearch: { start: async () => ({ items: [item], all: [item], action: { message: collector.url, headers: secret } }) },
    parse: async () => [{ error: '登录失败 ' + sourceId, category: 'auth', items: [item] }]
  });
  for (const command of ['search', 'notes']) clean(await handler({ command }));
  for (const command of ['search', 'inspect']) {
    await assert.rejects(handler({ command, options: { record: 'old' } }), error => {
      clean({ message: error.message, details: error.details });
      return true;
    });
  }
});

test('call 的博主、搜索、转录来源等别名同样隐藏链接上的敏感参数，并保留作品正文', async () => {
  const records = {
    'creator-last': { id: 'record', creator: { id: 'author', url: collector.creatorUrl }, items: [collector], source: collector.url },
    'user-search-last': { users: [{ ...collector, avatar: collector.thumbnail }] },
    'content-last': { items: [{ ...collector, text: '保留用户正文', images: [collector.thumbnail] }] },
    'transcription-source': { url: collector.url, file: filePath }
  };
  const handler = createAgentHandler({ dispatch: async source => records[source] });
  for (const source of Object.keys(records)) {
    const data = await handler({ command: 'call', source });
    clean(data);
    if (source === 'content-last') {
      assert.equal(data.items[0].text, '保留用户正文');
      assert.deepEqual(data.items[0].images, ['https://cdn.invalid/image']);
    }
    if (source === 'transcription-source') assert.equal(data.file, filePath);
  }
});

test('批量下载只复用同一登录、同画质且可验证的媒体，不接收同大小替换文件',async()=>{
  for (const reason of ['account','guest','quality','missingHash','tamper','wrongType']) {
    const f=fixture(),a=video('saved');
    f.remember(a);
    const m=f.db.media.get(mediaKey(a));
    if (reason==='account') f.config.accounts.active=()=>({id:'other',platform:a.platform,lastSync:99});
    if (reason==='guest') m.agentSession={id:null,platform:a.platform,mode:'guest',state:'guest'};
    if (reason==='quality') m.quality='720';
    if (reason==='missingHash') delete m.sha256;
    if (reason==='tamper') {
      m.sha256='f'.repeat(64);
      await assert.rejects(f.download([a]),{code:'FILE_CHANGED'}); continue;
    }
    if (reason==='wrongType') {
      m.filePath=fileURLToPath(import.meta.url);m.size=fs.statSync(m.filePath).size;
      await assert.rejects(f.download([a]),{code:'FILE_INVALID'}); continue;
    }
    const result=await f.download([a]);
    assert.equal(result.added.length,1);
    assert.deepEqual(result.files,[]);
  }
});

test('真实 CLI 读取混合清单后等待新增任务，交接新旧结果并保留部分失败退出码', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsha-guard-'));
  const list = path.join(directory, 'list.json');
  const f = fixture(), existing = video('old');
  f.remember(existing);
  const rows = [existing, video('new'), { ...video('unavailable'), available: false }];
  let polls = 0;
  const server = await startAgentServer(directory, async request => {
    if (request.command === 'service') return { background: true };
    if (request.command === 'tasks') {
      polls++;
      for (const task of f.db.task.values()) Object.assign(task, { status: 'completed', filePath, size: 123, duration: 1 });
    }
    return f.handler(request);
  });
  t.after(() => {
    server.close();
    fs.rmSync(list, { force: true });
    fs.rmdirSync(directory);
  });
  fs.writeFileSync(list, JSON.stringify({ data: { items: rows } }), { flag: 'wx' });
  const args = [fileURLToPath(new URL('../cli/fengsha.mjs', import.meta.url)), 'download', '--list', list, '--all', '--data-dir', directory, '--timeout', '10'];
  const { code, stdout } = await new Promise(resolve => execFile(process.execPath, args, {
    windowsHide: true, timeout: 15000, env: { ...process.env, FENGSHA_TEST_MODE: '1', FENGSHA_TEST_DATA: directory }
  }, (error, stdout) => resolve({ code: error?.code ?? 0, stdout })));
  const reply = JSON.parse(stdout);
  assert.equal(code, 4);
  assert.equal(reply.ok, false);
  assert.equal(reply.error.code, 'PARTIAL_RESULT');
  assert.equal(reply.data.partial, true);
  assert.equal(reply.data.added.length, 1);
  assert.equal(reply.data.files.length, 2);
  assert.equal(reply.data.files[0].id, mediaKey(existing));
  assert.equal(reply.data.files[1].taskId, reply.data.added[0]);
  assert.equal(polls, 1);
});
