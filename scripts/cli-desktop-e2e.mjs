// Exercise the public CLI exactly as an external Agent would, using an isolated library.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const installed = process.env.FENGSHA_CLI_PROGRAM;
const node = installed ? path.join(installed,'resources/bin/node/node.exe') : process.execPath;
const cli = installed ? path.join(installed,'resources/cli/fengsha.mjs') : fileURLToPath(new URL('../cli/fengsha.mjs',import.meta.url));
const directory = fs.mkdtempSync(path.join(process.env.FENGSHA_CLI_TEST_ROOT || os.tmpdir(),'cli-verification-'));
const profile = path.join(directory,'profile');
function run(args,input,code=0) {
  const r = spawnSync(node,[cli,...args,'--data-dir',profile],{input:input && JSON.stringify(input),
    encoding:'utf8',windowsHide:true,timeout:240000,maxBuffer:16*1024*1024});
  if (r.error) throw r.error;
  const reply = JSON.parse(r.stdout.trim());
  assert.equal(r.status,code,JSON.stringify(reply.error || reply.data?.message));
  return reply.data;
}
const call = (name,input) => run(['call',name,...(input ? ['--input','-'] : [])],input);
try {
  const version = run(['version']).version;
  const catalog = run(['capabilities']).operations;
  assert.deepEqual(run(['capabilities','articles-collect']).parameters,catalog['articles-collect']);
  run(['call','articles-collect','--input','-'],{ids:'bad'},2);
  const readOps = ['articles-list','video-list','content-drafts','comments-history','contact-batch-last',
    'creator-last','user-search-last','transcription-folders','settings-get','ai-config','voice-config','collector-connection-status'];
  for (const op of readOps) call(op);
  const settings = call('settings-get');
  assert.equal(call('settings-save',{value:{retries:2}}).quality,settings.quality);
  assert.equal(call('settings-get').retries,2);
  const folder = call('transcription-folder',{action:'create',options:{name:'验收目录'}});
  const input = path.join(directory,'中文 文稿.txt'), original = 'Agent 实际导出测试。';
  fs.writeFileSync(input,original);
  const chosen = call('transcription-choose',{file:input});
  const record = call('transcription-start',{request:{inputId:chosen.id,folderId:folder.id}});
  let t;
  for (let i=0;i<40;i++) {
    t = call('transcription-get',{id:record.id});
    if (t.status === 'ready') break;
    await delay(250);
  }
  assert.equal(t.status,'ready');
  const output = path.join(directory,'导出结果.txt');
  call('transcription-export',{id:record.id,format:'txt',output});
  assert.equal(fs.readFileSync(output,'utf8').trim(),original);
  run(['call','transcription-archive','--input','-'],{id:record.id},2);
  assert.equal(call('transcription-archive',{id:record.id,draft:{title:'验收归档',tags:'CLI',notes:'保留备注'}}).status,'archived');
  assert.equal(call('transcription-get',{id:record.id}).notes,'保留备注');
  assert.equal(call('transcription-unarchive',{id:record.id}).status,'ready');
  let article;
  if (process.env.FENGSHA_CLI_ARTICLE_URL) {
    article = run(['articles',process.env.FENGSHA_CLI_ARTICLE_URL,'--output',directory]);
    assert.ok(fs.statSync(article.html).size>0);
    const existing = run(['articles','--id',article.id,'--output',directory]);
    assert.notEqual(existing.directory,article.directory);
    assert.deepEqual(fs.readFileSync(existing.html),fs.readFileSync(article.html));
    assert.ok(run(['articles']).library.some(i=>i.id===article.id));
  }
  console.log(JSON.stringify({version,operations:Object.keys(catalog).length,readOps,transcript:output,article},null,2));
} finally {
  run(['service','stop']);
}
