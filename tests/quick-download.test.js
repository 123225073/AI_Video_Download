import test from 'node:test';
import assert from 'node:assert/strict';
import { quickItems, progressPercent } from '../src/quick-download.js';
import { CollectorConnection } from '../electron/collector-connection.js';
import { Engine } from '../electron/engine.js';
import { classifyError } from '../electron/core.js';

const group = key => ({ complete: true, total: 1, items: [{ key, available: true }] });

test('直接下载只接受完整单条，批量需要显式选择且整批可用，按媒体键去重', () => {
  const a = group('a'), b = group('b');
  assert.deepEqual(quickItems([a]), a.items);
  assert.deepEqual(quickItems([a,b]), []);
  assert.deepEqual(quickItems([a,b,a],true), [...a.items,...b.items]);
  for (const bad of [{...a, error:'无法访问'}, {...a, complete:false}, {...a, total:3},
    {...a,items:[]}, {...a, items:[...a.items,...b.items]}, {...a, items:[{key:'a',available:false}]},
    {...a, items:[{key:'a',available:true,collection:'分集'}]}]) {
    assert.deepEqual(quickItems([b,bad], true), []);
  }
});

test('无总大小、进度不完整和进度超界时不显示错误百分比', () => {
  assert.equal(progressPercent({total:30}),null);
  assert.equal(progressPercent({bytes:2,total:0}),null);
  assert.equal(progressPercent({bytes:2,total:3}),67);
  assert.equal(progressPercent({bytes:32,total:30}),100);
});

test('微信静默识别及下载不准备网络、不拉起微信，已连接和手动模式复用现有连接', async () => {
  const connection = Object.create(CollectorConnection.prototype);
  let calls = 0;
  Object.assign(connection,{
    config:()=>({automatic:true,enabled:true}), state:{phase:'idle'}, status:()=>({allowed:true}),
    prepare:()=>assert.fail('must not prepare'), begin:()=>assert.fail('must not open WeChat'),
    changed() {}, members:new Set(['owner']), startedRequired:['detail']
  });
  const engine = new Engine('',null,{connection,collector:{config:connection.config}});
  const url = 'https://weixin.qq.com/sph/abc';
  const missing = e => classifyError(e.message).category === 'wechat-connect';
  await assert.rejects(engine.parse(url,{quiet:true}),missing);
  await assert.rejects(engine.download({quietDownload:true,item:{platform:'视频号',acquisition:'wechat-collector'}},process.cwd()),missing);
  connection.state.phase='connected';
  connection.started=Promise.resolve();
  const run = () => connection.withConnection(undefined,()=>++calls,['detail'],{quiet:true});
  assert.equal(await run(),1);
  connection.started=null;
  connection.config=()=>({automatic:false});
  assert.equal(await run(),2);
});
