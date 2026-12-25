import test from 'node:test';
import assert from 'node:assert/strict';
import { closeQuestion, stopWorkers, retryAfterSave } from '../electron/shutdown.js';

test('关闭确认默认继续，只在有博主任务时提供单独取消', () => {
  for (const creator of [false,true]) {
    const options = closeQuestion(creator);
    assert.equal(options.buttons[options.defaultId], '继续处理');
    assert.equal(options.cancelId, options.defaultId);
    assert.equal(options.buttons[1], '停止任务并退出');
    assert.equal(options.buttons.includes('仅取消博主任务'), creator);
    assert.equal(options.buttons.length, creator ? 3 : 2);
  }
});

test('某组件尚未停止时，先通知博主任务、解析、下载暂停，串行保存关联任务', async () => {
  const seen = [];
  const service = (name, wait) => ({ close() { seen.push(name); return wait; } });
  const held = Promise.withResolvers();
  const video = Promise.withResolvers();
  const stopped = stopWorkers({
    agentServer: service('agent', held.promise),
    parseController: {abort() { seen.push('parse'); }},
    creators: service('creator'), queue: service('queue'),
    videoWorkflow: service('workflow', video.promise), contentStudio: service('studio'),
    transcriptions: service('transcripts'), others: [undefined, service('search')]
  }).then(() => seen.push('done'));
  assert.deepEqual(new Set(seen), new Set(['agent','parse','creator','queue','workflow','search']));
  video.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen.slice(-2), ['studio','transcripts']);
  held.resolve();
  await stopped;
  assert.equal(seen.at(-1),'done');
});

test('个别组件关闭抛错仍通知其他组件并完成关闭屏障', async () => {
  let notified = 0;
  const broken = { close() {throw Error('simulated');} };
  const ok = { close(){notified++;} };
  const errors = [];
  await stopWorkers({
    agentServer: broken, creators: ok, queue: ok, videoWorkflow: broken,
    contentStudio: { async close(){throw Error('simulated');} },
    transcriptions: ok, others: [ok]
  }, service => errors.push(service));
  assert.equal(notified, 4);
  assert.equal(errors.length, 3);
});

test('网络待恢复时保存成功不能触发退出，手动重试也不得与自动重试并发', async () => {
  let reason='network', exits=0;
  const saved=()=>retryAfterSave(()=>reason,()=>exits++);
  saved();
  await Promise.resolve();
  assert.equal(exits,0);
  reason='save';
  saved();
  reason=null; // A manual retry has already started.
  await Promise.resolve();
  assert.equal(exits,0);
  reason='save';
  saved();
  await Promise.resolve();
  assert.equal(exits,1);
});
