// Exercise the bundled entry point with an isolated library and a local video.
// No platform credentials, third-party downloads or Windows policy changes.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const program = process.argv[2] && path.resolve(process.argv[2]);
const resources = program ? path.join(program, 'resources') : root;
const node = program ? path.join(resources, 'bin/node/node.exe') : process.execPath;
const entry = path.join(resources, 'cli/fengsha.mjs');
const ffmpeg = path.join(resources, 'bin/ffmpeg/ffmpeg.exe');
const out = fs.mkdtempSync(path.join(root, 'output/agent-fetch-'));
const data = path.join(out, '隔离资料库'), saved = path.join(out, '参考 视频');
const fixture = path.join(out, 'clip.mp4');
const env = { ...process.env, FENGSHA_TEST_MODE:'1', FENGSHA_TEST_DATA:data };
delete env.ELECTRON_RUN_AS_NODE;
const run = (args, stdin, exit = 0) => new Promise((resolve, reject) => {
  const child = spawn(node, [entry, ...args, '--data-dir', data], {
    env, cwd: out, timeout: 140000, windowsHide: true, stdio: ['pipe','pipe','pipe']
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data', s=>stdout+=s);child.stderr.on('data', s=>stderr+=s);
  child.once('error',reject);
  child.stdin.end(stdin);
  child.once('close',code=>{
    try {
      assert.equal(code,exit,stdout+stderr);
      assert.equal(stdout.trim().split('\n').length,1);
      assert.doesNotMatch(stdout,/SHOULD_NOT_LEAK|[.]agent-channel|session[.]encrypted|download-cookies/);
      resolve(JSON.parse(stdout));
    } catch(error) {reject(error);}
  });
});
execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=352x240:rate=25','-f','lavfi','-i','sine=frequency=600',
  '-t','3','-c:v','mpeg4','-c:a','aac','-movflags','+faststart',fixture],{windowsHide:true});
const fixtureBytes=fs.readFileSync(fixture);
const hash=buf=>createHash('sha256').update(buf).digest('hex');
const server=http.createServer((req,res)=>{
  res.writeHead(200, {'Content-Type':'video/mp4','Content-Length':fixtureBytes.length});
  res.end(fixtureBytes);
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const source='http://127.0.0.1:'+server.address().port+'/video.mp4';
const result={out,packaged:!!program,ok:false};
try {
  const spec=(await run(['capabilities','fetch'])).data;
  assert.equal(spec.name,'fetch');
  assert.match(spec.loginPolicy,/默认复用/);
  assert.ok(fs.existsSync(spec.manual));
  assert.match(spec.usage,/--guest/);
  const service=(await run(['service'])).data;
  assert.ok(service.background);assert.equal(path.resolve(service.dataDirectory),data);
  assert.equal(service.version,JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version);
  const accounts=(await run(['accounts','--platform','wechat'])).data;
  assert.equal(accounts.liveCheck,false);assert.equal(accounts.platforms[0].sessionState,'missing');
  for(const [url,code,exit] of [
    ['https://weixin.qq.com/sph/fixture','LOGIN_REQUIRED',1],
    ['https://v.douyin.com/fixture/','LOGIN_REQUIRED',1],
    ['https://weixin.qq.com.invalid/sph/fixture','INVALID_LINK',2],
    [source+' '+source+'?other','SINGLE_VIDEO_REQUIRED',2]
  ]) assert.equal((await run(['fetch','--input','-'],url,exit)).error.code,code);
  assert.equal((await run(['tasks'])).data.tasks.length,0);
  result.preflight=true;
  const started=await run(['fetch','--input','-','--output',saved,'--no-wait'],
    '中文分享文案 & %PATH% --force\n'+source+'。 SHOULD_NOT_LEAK');
  const taskId=started.data.taskId;
  assert.ok(taskId);assert.equal(started.data.ready,false);assert.equal(started.data.filePath,undefined);
  const done=(await run(['fetch','--id',taskId,'--timeout','90'])).data;
  assert.equal(done.ready,true);assert.equal(done.state,'completed');assert.equal(done.taskId,taskId);
  assert.equal(done.sha256,hash(fixtureBytes));assert.equal(done.size,fixtureBytes.length);
  assert.equal(path.dirname(done.filePath),saved);assert.equal(hash(fs.readFileSync(done.filePath)),done.sha256);
  execFileSync(ffmpeg,['-v','error','-xerror','-i',done.filePath,'-f','null','-'],{windowsHide:true});
  result.verified=true;
  const duplicate=(await run(['fetch',source])).data;
  assert.equal(duplicate.reused,true);assert.equal(duplicate.filePath,done.filePath);
  const dest=path.join(out,'交接');
  const copied=(await run(['fetch',source,'--output',dest])).data;
  assert.equal(path.dirname(copied.filePath),dest);assert.equal(hash(fs.readFileSync(copied.filePath)),done.sha256);
  assert.equal((await run(['tasks'])).data.tasks.length,1);
  result.reused=true;
  const guest=(await run(['fetch',source,'--guest','--output',saved])).data;
  assert.equal(guest.ready,true);assert.equal(guest.downloadMode,'guest');
  assert.equal(guest.accountId,null);assert.notEqual(guest.filePath,done.filePath);
  assert.equal(guest.sha256,done.sha256);
  const denied=await run(['fetch','https://v.douyin.com/fixture/','--guest'],undefined,2);
  assert.equal(denied.error.code,'GUEST_UNSUPPORTED');
  result.guestIsolated=true;
  const service2=(await run(['service'])).data;
  assert.ok(service2.background);assert.equal(service2.pid,service.pid);
  await run(['service','stop']);await new Promise(resolve=>setTimeout(resolve,2000));
  const again=(await run(['fetch','--id',taskId])).data;
  assert.equal(again.sha256,done.sha256);assert.equal(again.ready,true);
  result.coldRestart=true;
  fs.truncateSync(done.filePath,50);
  const missing=await run(['fetch','--id',taskId],undefined,1);
  assert.equal(missing.error.code,'FILE_CHANGED');assert.ok(!missing.data.ready);assert.equal(missing.data.filePath,undefined);
  result.rejectsCorruption=true;
  result.ok=true;
} finally {
  server.close();
  await run(['service','stop']).catch(()=>{});
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
}
