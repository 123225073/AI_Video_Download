import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/store.js';
import { VideoWorkflow } from '../electron/video-workflow.js';

async function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsha-startup-unit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const open = () => Store.open(dir, {});
  return { open, store: await open() };
}

test('只读重启和重复保存不导出全库，直接 SQL 删除仍然持久化', async t => {
  const { open, store } = await profile(t);
  store.put('meta', 'schema', { version: 2 });
  store.put('account', 'one', { name: '隔离测试' });
  store.close();
  const second = await open();
  const write = second.writeDatabase.bind(second);
  let writes = 0;
  second.writeDatabase = () => { writes++; write(); };
  assert.equal(second.get('meta', 'schema').version, 2);
  second.flush();
  second.put('account', 'one', { name: '隔离测试' });
  second.flush();
  assert.equal(writes, 0);
  second.db.run("DELETE FROM records WHERE kind='account'");
  second.flush();
  second.close();
  assert.equal(writes, 1);
  const final = await open();
  assert.equal(final.get('account', 'one'), null);
  final.close();
});

test('写入失败后原库完整，自动保存可恢复，未保存时关闭不会丢掉内存中的修改', async t => {
  const { open, store } = await profile(t);
  const state = [];
  store.onSaveState = ok => state.push(ok);
  store.put('settings', 'main', { quality: '720' });
  store.flush();
  const original = fs.readFileSync(store.file);
  // A directory in place of the temporary file causes a real write failure
  // after SQLite has exported and reset its change counter.
  const blocked = store.file + '.tmp';
  fs.mkdirSync(blocked);
  store.put('settings', 'main', { quality: '1080' });
  store.autoSave();
  assert.equal(store.saveFailures, 1);
  assert.ok(store.timer);
  assert.deepEqual(fs.readFileSync(store.file), original);
  assert.throws(() => store.close());
  assert.equal(store.closed, false);
  assert.equal(store.settings().quality, '1080');
  assert.deepEqual(state, [false]);
  fs.rmdirSync(blocked);
  store.autoSave();
  assert.deepEqual(state, [false, true]);
  assert.equal(store.saveFailures, 0);
  store.close();
  const final = await open();
  assert.equal(final.settings().quality, '1080');
  final.close();
});

test('闲置时不重复读取视频稿件，转录更新后恢复处理，摘要状态与详情同步', async t => {
  const { store } = await profile(t);
  const draft = {id:'d',title:'样片',status:'transcribing',source:{},original:{title:'样片'},body:''};
  const tr = {id:'t',title:'样片',status:'queued',source:{kind:'file'}};
  store.put('video-workflow','v',{id:'v',createdAt:1,draftId:'d',transcriptionId:'t'});
  store.put('content-draft','d',draft);
  store.put('transcription','t',tr);
  let reads=0;
  const studio = {
    get: id => { reads++; return store.get('content-draft', id); },
    checkpoint: value => store.put('content-draft',value.id,value),
    progress: () => null
  };
  const workflow = new VideoWorkflow({store,studio,transcriptions:{},pollMs:0});
  assert.equal(workflow.list()[0].status,'processing');
  assert.equal(reads,0);
  await workflow.tick();
  assert.equal(reads,1);
  store.put('task','unrelated',{status:'downloading'});
  await workflow.tick();
  assert.equal(reads,1);
  store.put('transcription','t',{...tr,status:'ready',transcript:'原稿',correctedTranscript:'校对稿'});
  await workflow.tick();
  assert.equal(store.get('content-draft','d').body,'校对稿');
  const compare = () => {
    const item = workflow.list()[0];
    const detail = workflow.get('v');
    for (const key of ['title','status','busy','message']) assert.equal(item[key], detail[key]);
  };
  compare();
  workflow.jobs.add('v');
  workflow.mediaJobs.set('v',{});
  compare();
  assert.equal(workflow.list()[0].status,'fetching-video');
  workflow.jobs.clear();
  workflow.mediaJobs.clear();
  compare();
  await workflow.close();
  store.close();
});

test('自动校对交接期间的新暂停和编辑优先，已完成的稿件不反复打开', async t => {
  const { store } = await profile(t);
  store.put('video-workflow','v',{id:'v',draftId:'d',transcriptionId:'t',autoCorrect:true});
  store.put('transcription','t',{id:'t',title:'原题',transcript:'原稿',status:'ready'});
  store.put('content-draft','d',{id:'d',status:'draft',original:{title:'原题'}});
  const started=Promise.withResolvers(), release=Promise.withResolvers();
  const workflow = new VideoWorkflow({
    store, pollMs:0, ai:{config:()=>({hasKey:true,model:'test'})},
    studio:{get:()=>assert.fail('不应展开未改变的完整稿件'), progress:()=>null},
    transcriptions:{action:async()=>{started.resolve();await release.promise;}}
  });
  const pending=workflow.tick();
  await started.promise;
  const edited={...store.get('video-workflow','v'),paused:true,message:'已停止',article:{title:'编辑后'}};
  store.put('video-workflow','v',edited);
  release.resolve();
  await pending;
  assert.deepEqual(store.get('video-workflow','v'),edited);
  assert.equal(workflow.list()[0].status,'interrupted');
  await workflow.close();
  store.close();
});
