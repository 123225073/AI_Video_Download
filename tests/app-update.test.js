import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createUpdater } from '../electron/app-update.js';
import { backupDatabases, unsafeLocation } from '../electron/install-update.js';

const bytes = Buffer.from('test installer');
const release = {version:'1.4.0',name:'test.exe',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
function setup(t, overrides={}) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fengsha-updater-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const state={directory,checks:0,downloads:0,installs:0,phases:[]};
  const updater=createUpdater({
    directory,currentVersion:'1.3.0',
    notify:s=>state.phases.push(s.phase),
    check:async()=>{state.checks++;return release;},
    download:async(_,file)=>{state.downloads++;state.file=file.slice(0,-5);fs.writeFileSync(file,bytes);},
    blocked:()=>state.busy,install:async()=>{state.installs++;},
    ...overrides
  });
  return {updater,state};
}
test('启动只检查一次，不自动安装，连续操作不重复下载或安装',async t=>{
  const {updater,state}=setup(t);
  updater.onVisible(1);updater.onVisible(1);
  await delay(30);
  assert.equal(state.checks,1);
  assert.equal(state.downloads,0);
  await Promise.all([updater.install(),updater.install(),updater.check()]);
  await updater.install();
  assert.deepEqual([state.checks,state.downloads,state.installs],[1,1,1]);
  assert.deepEqual(state.phases,['checking','available','downloading','verifying','installing']);
});
test('任务繁忙保留安装包，用户确认后再次校验，不重复下载',async t=>{
  const {updater,state}=setup(t);
  state.busy='任务进行中';
  await updater.check();
  assert.equal((await updater.install()).phase,'ready');
  assert.equal(state.installs,0);
  state.busy='';
  await updater.install();
  assert.equal(state.installs,1);
  assert.equal(state.downloads,1);
});
test('同大小文件被替换时拒绝安装并清除缓存，重试下载',async t=>{
  const {updater,state}=setup(t);
  state.busy='等待保存';
  await updater.check(); await updater.install();
  fs.writeFileSync(state.file,Buffer.alloc(bytes.length));
  state.busy=false;
  assert.equal((await updater.install()).phase,'error');
  assert.equal(state.installs,0);
  assert.deepEqual(fs.readdirSync(state.directory),[]);
  await updater.install();
  assert.equal(state.installs,1);
  assert.equal(state.downloads,2);
});
test('下载取消后只清理自己的临时文件，允许重试',async t=>{
  const {updater,state}=setup(t,{download:async(_,file,{signal,onProgress})=>{
    fs.writeFileSync(file,'test');onProgress(4);updater.cancel();signal.throwIfAborted();
  }});
  fs.writeFileSync(path.join(state.directory,'keep'),'keep');
  await updater.check();
  assert.equal((await updater.install()).phase,'available');
  assert.deepEqual(fs.readdirSync(state.directory),['keep']);
  assert.equal(state.installs,0);
});
test('网络错误仅给出安全提示，关闭后不再检查',async t=>{
  const {updater}=setup(t,{check:async()=>{throw Error('https://example.invalid/private');}});
  const result=await updater.check();
  assert.equal(result.phase,'error');
  assert.doesNotMatch(result.message,/private/);
  updater.close();
  assert.equal(await updater.check(),result);
});
test('资料库、下载目录或媒体落在程序目录时阻止覆盖，允许同名前缀的独立目录',t=>{
  const {state}=setup(t);
  const dir=path.join(state.directory,'程序');
  fs.mkdirSync(dir);
  const file=path.join(dir,'video.mp4');
  fs.writeFileSync(file,'test');
  const store={settings:()=>({savePath:dir+'-下载'}),list:()=>[]};
  const exe=path.join(dir,'test.exe');
  assert.equal(unsafeLocation(exe,state.directory,store),false);
  assert.equal(unsafeLocation(exe,dir,store),true);
  store.list=()=>[{filePath:file}];
  assert.equal(unsafeLocation(exe,state.directory,store),true);
  store.list=()=>[];
  store.settings=()=>({savePath:dir});
  assert.equal(unsafeLocation(exe,state.directory,store),true);
});
test('原目录升级分别备份两份资料库，不改动登录或覆盖旧备份',t=>{
  const {state}=setup(t);
  const data=path.join(state.directory,'用户数据');
  fs.mkdirSync(path.join(data,'文章中心'),{recursive:true});
  fs.writeFileSync(path.join(data,'library.sqlite'),'main');
  fs.writeFileSync(path.join(data,'文章中心','library.sqlite'),'article');
  fs.writeFileSync(path.join(data,'accounts'),'intact');
  const first=backupDatabases(data,'1.3.0');
  assert.notEqual(backupDatabases(data,'1.3.0'),first);
  assert.equal(fs.readFileSync(path.join(first,'library.sqlite'),'utf8'),'main');
  assert.equal(fs.readFileSync(path.join(first,'文章中心','library.sqlite'),'utf8'),'article');
  assert.equal(fs.readFileSync(path.join(data,'accounts'),'utf8'),'intact');
});
