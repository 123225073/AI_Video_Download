import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { parseArgs } from '../cli/options.mjs';
import { readShare, fetchVideo } from '../cli/fetch.mjs';
import { createAgentHandler } from '../electron/agent.js';
import { Queue } from '../electron/queue.js';
import { mediaKey } from '../electron/core.js';
import { Engine } from '../electron/engine.js';
import { WeChat } from '../electron/wechat.js';
import { videoSession } from '../electron/agent-session.js';

const link = 'https://www.douyin.com/video/123456789';
const wechat = 'https://weixin.qq.com/sph/test123';
const sample = Buffer.from('sample-video');
const hash = createHash('sha256').update(sample).digest('hex');
const session = (platform = '抖音') => ({ id: 'account-1', platform, name: '测试账号', active: true, lastSync: 120,
  lastVerified: 130, status: '最近解析成功', cookie: 'SHOULD_NOT_LEAK', message: 'SHOULD_NOT_LEAK' });
const turn = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, platform = '抖音') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsha-agent-'));
  const db = { media: new Map(), task: new Map() };
  const state = { account: session(platform), count: 0, parsed: 0, dir, db };
  const accounts = { active: p => p === state.account?.platform ? state.account : null, list: () => state.account ? [state.account] : [] };
  const store = {
    settings: () => ({ savePath: dir, archive: 'collection', retries: 0, quality: 'best', skipDuplicates: true, concurrency: 2 }),
    get: (k,id) => structuredClone(db[k].get(id)), list: k => [...db[k].values()].map(v => structuredClone(v)),
    put: (k,id,v) => db[k].set(id,structuredClone(v)), remove: (k,id) => db[k].delete(id), flush() {}
  };
  const engine = {
    accounts, wechat: {connection: {status: () => ({ phase: 'idle', allowed: true, sensitive: 'SHOULD_NOT_LEAK' })}},
    async download(task, directory, signal) {
      state.count++;
      state.bound = task.item.accountId;
      if (state.block) await new Promise((resolve,reject) => signal.addEventListener('abort',()=>reject(Error('CANCELLED')), {once:true}));
      if (state.downloadError) throw Error(state.downloadError);
      fs.mkdirSync(directory, {recursive:true});
      const filePath = path.join(directory, task.id + '.mp4');
      fs.writeFileSync(filePath, sample);
      return { filePath, size: sample.length, duration: 4, height: 720 };
    },
    async verify(file) {
      if (state.onVerify) state.onVerify(file);
      if (!fs.readFileSync(file).equals(sample)) throw Error('INVALID_MEDIA');
      return { size: sample.length, height: 720, duration: 4, key: 'SHOULD_NOT_LEAK' };
    }
  };
  const queue = new Queue(store,engine,()=>{},()=>({freeMemory:8*1024**3, cores:8, cpuBusy:0}));
  t.after(async()=>{await queue.close(); fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  const parse = async (url, limit, quiet, attach, deadline, binding) => {
    state.parsedBinding = binding;
    state.parsed++;state.quiet = quiet;
    state.onParse?.();
    if (state.parseError) return [{ error: 'SHOULD_NOT_LEAK', category: state.parseError, items: [] }];
    const item = { url, platform, sourceId: '123456789', title: '作品名', available: true,
      thumbnail: 'https://cdn.test/SHOULD_NOT_LEAK', objectNonceId: 'SHOULD_NOT_LEAK', ...state.item };
    return [{items:[item], platform, total:1, complete:true, ...state.group}];
  };
  const handler = createAgentHandler({engine,queue,store,accounts,parse,busy:()=>state.busy});
  return Object.assign(state,{queue,handler,engine,fetch:(source=link,options={},deadline)=>handler({command:'fetch',source,options,deadline}),
    poll:async(id, options={})=>{
      if (!state.block) await queue.active.get(id)?.promise;
      return handler({command:'fetch',options:{id,...options}});
    }});
}

test('fetch 只接受一个来源，原样接收 UTF-8 文案，不能注入命令参数',async()=>{
  const text = '来看看！\n'+link+'?a=12&b=9 --force';
  assert.equal(await readShare(Readable.from([Buffer.from('\uFEFF'+text)])),text);
  for (const chunk of [Buffer.from([0xff]),Buffer.alloc(65537),Buffer.from(' '),Buffer.from('abc\0')])
    await assert.rejects(readShare(Readable.from([chunk])));
  for (const args of [[],['--id','abc',link],[link,'--list','list.json'],[link,'--all'],['--id','1','--force'],
    [link,'--account','a','--account','b'],['--input','1.json'],['--input','-',link],[link,'--account','../id'],
    [link,'--platform','fake'],[link,'--action','retry']]) assert.throws(()=>parseArgs(['fetch',...args]));
  assert.equal(parseArgs(['accounts','--platform','wechat']).options.platform,'视频号');
  assert.equal(parseArgs(['fetch',link,'--platform','douyin']).options.platform,'抖音');
  assert.throws(()=>parseArgs(['download',link,'--account','a']));
  assert.throws(()=>parseArgs(['accounts','--force']));
});

test('账号查询仅报告本机保存状态，区分浏览器登录、下载能力和电脑微信连接',async t=>{
  const f=fixture(t,'视频号');
  const get=()=>f.handler({command:'accounts',options:{platform:'视频号'}});
  const saved=await get();
  assert.equal(saved.liveCheck,false);assert.equal(saved.platforms[0].wechatConnected,false);
  assert.equal(saved.accounts[0].downloadMode,'embedded');assert.equal(saved.accounts[0].sessionState,'saved');
  assert.equal(JSON.stringify(saved).includes('SHOULD_NOT_LEAK'),false);
  f.account.loginBackend='external-chrome';
  assert.equal((await get()).accounts[0].downloadMode,'browser');
  f.account=session('YouTube');f.account.loginBackend='external-chrome';
  assert.equal((await f.handler({command:'accounts'})).accounts[0].downloadMode,'web_only');
  f.account.internalSession={lastSync:1,private:'SHOULD_NOT_LEAK'};
  assert.equal((await f.handler({command:'accounts'})).accounts[0].downloadMode,'embedded');
  assert.equal((await get()).platforms[0].sessionState,'missing');
  assert.equal(f.parsed,0);assert.equal(f.count,0);
});

for (const [platform,source] of [['抖音',link],['视频号',wechat]]) {
  test(platform+' 分享文案静默复用原账号，复核真实文件，不回传来源、凭据与内部字段',async t=>{
    const f=fixture(t,platform);
    const first=await f.fetch('分享 '+source+'?ticket=SHOULD_NOT_LEAK。',{account:'account-1',platform});
    const ready=await f.poll(first.taskId);
    assert.equal(ready.ready,true);assert.equal(f.quiet,true);assert.equal(f.bound,'account-1');
    assert.equal(ready.sha256,hash);assert.equal(ready.size,sample.length);assert.equal(path.isAbsolute(ready.filePath),true);
    assert.doesNotMatch(JSON.stringify(ready),/SHOULD_NOT_LEAK|cookie|session|ticket|https:/i);
    const again=await f.fetch(source);
    assert.equal(again.filePath,ready.filePath);assert.equal(again.reused,true);assert.equal(f.count,1);
    const output=path.join(f.dir,'中文 交接');
    const copy=await f.fetch(source,{output});
    assert.equal(path.dirname(copy.filePath),output);assert.equal(copy.sha256,ready.sha256);
    assert.equal((await f.fetch(source,{output})).filePath,copy.filePath);assert.equal(f.count,1);
    fs.writeFileSync(copy.filePath,'原来已有');
    await assert.rejects(f.fetch(source,{output}),{code:'OUTPUT_CONFLICT'});
    assert.equal(fs.readFileSync(copy.filePath,'utf8'),'原来已有');
  });
}

test('平台、登录身份、失效及待确认登录错误在请求前阻断，不切换桌面账号',async t=>{
  const f=fixture(t);
  await assert.rejects(f.fetch(link,{platform:'视频号'}),{code:'PLATFORM_MISMATCH'});
  await assert.rejects(f.fetch(link,{account:'other'}),{code:'ACCOUNT_MISMATCH'});
  f.account.status='需要重新登录';
  await assert.rejects(f.fetch(),{code:'LOGIN_REQUIRED'});
  f.account.pendingLoginBackend='external-chrome';
  await assert.rejects(f.fetch(),{code:'LOGIN_PENDING'});
  f.account=null;
  await assert.rejects(f.fetch(),{code:'LOGIN_REQUIRED'});
  assert.equal(f.count,0);assert.equal(f.parsed,0);
});

test('抖音遗留的浏览器待确认标记不会盖住已保存的内置会话，真实切换仍然阻断',async t=>{
  const f=fixture(t);
  f.account.pendingLoginBackend='external-chrome';
  f.account.pendingBrowserMode='managed';
  let open=false;
  f.engine.accounts.hasOpenLogin=id=>{assert.equal(id,'account-1');return open;};
  const get=async()=>(await f.handler({command:'accounts',options:{platform:'douyin'}})).accounts[0];
  const saved=await get();
  assert.equal(saved.sessionState,'saved');assert.equal(saved.downloadMode,'embedded');
  assert.equal(saved.browserConfirmationPending,true);
  const first=await f.fetch('https://v.douyin.com/example/',{account:'account-1'});
  assert.equal((await f.poll(first.taskId)).ready,true);
  assert.equal(f.db.task.get(first.taskId).agentSession.mode,'embedded');
  assert.equal(f.account.pendingLoginBackend,'external-chrome');
  open=true;
  assert.equal((await get()).sessionState,'pending');
  await assert.rejects(f.fetch(),{code:'LOGIN_PENDING'});
  open=false;f.account.loginBackend='external-chrome';
  await assert.rejects(f.fetch(),{code:'LOGIN_PENDING'});
  f.account.loginBackend='embedded';f.account.status='登录中';
  await assert.rejects(f.fetch(),{code:'LOGIN_PENDING'});
  f.account.status='会话已保存';f.account.lastSync=null;
  await assert.rejects(f.fetch(),{code:'LOGIN_PENDING'});
  assert.equal(f.count,1);
});

test('拒绝站外链接、伪造平台、合集、截断清单、未授权内容及两条独立链接',async t=>{
  const f=fixture(t);
  for (const text of [link+' '+wechat,'https://www.douyin.com.example.test/a','https://a@www.douyin.com/video/1',
    'http://www.douyin.com/video/1','https://weixin.qq.com/not-a-video','https://www.douyin.com:8999/video/1','no url'])
    await assert.rejects(f.fetch(text),{exitCode:2});
  assert.equal(f.parsed,0);
  for (const group of [{complete:false},{total:2},{items:[]}]) {
    f.group=group;await assert.rejects(f.fetch(),{code:'SINGLE_VIDEO_REQUIRED'});
  }
  f.group={};f.item={platform:'视频号'};await assert.rejects(f.fetch(),{code:'SOURCE_MISMATCH'});
  f.item={available:false};await assert.rejects(f.fetch(),{code:'RESTRICTED'});
  f.item={collection:'合集'};await assert.rejects(f.fetch(),{code:'SINGLE_VIDEO_REQUIRED'});
  assert.equal(f.count,0);
});

test('识别中切换身份不会入队，暂停后即使切换账号再继续也不能借用新账号',async t=>{
  const f=fixture(t);
  f.onParse=()=>{f.account.id='account-2';};
  await assert.rejects(f.fetch(),{code:'ACCOUNT_CHANGED'});assert.equal(f.count,0);
  f.onParse=null;f.block=true;
  const result=await f.fetch();
  assert.equal(result.ready,false);
  assert.equal((await f.fetch()).taskId,result.taskId);
  await f.queue.action(result.taskId,'pause');
  await assert.rejects(f.fetch(),{code:'TASK_PAUSED'});
  f.account.id='account-3';f.block=false;
  await assert.rejects(f.fetch(),{code:'TASK_CONFLICT'});
  await f.queue.action(result.taskId,'resume');await turn();
  await assert.rejects(f.poll(result.taskId),{code:'ACCOUNT_CHANGED'});
  assert.equal(f.count,1);
  assert.equal(f.db.task.get(result.taskId).item.accountId,'account-2');
});

test('媒体丢失、同大小损坏及校验中改写时不交付错误路径',async t=>{
  const f=fixture(t);
  const submitted=await f.fetch(), ready=await f.poll(submitted.taskId);
  fs.writeFileSync(ready.filePath,Buffer.alloc(sample.length));
  await assert.rejects(f.fetch(),{code:'FILE_INVALID'});
  fs.writeFileSync(ready.filePath,sample);
  f.onVerify=file=>fs.appendFileSync(file,'X');
  await assert.rejects(f.poll(submitted.taskId),{code:'FILE_CHANGED'});
  fs.unlinkSync(ready.filePath);
  await assert.rejects(f.poll(submitted.taskId),{code:'FILE_MISSING'});
  await assert.rejects(f.poll('missing'),{code:'TASK_MISSING'});
});

test('超时和忙碌不入队，平台验证、限流和微信连接缺失均可由调用方区分',async t=>{
  const f=fixture(t);
  await assert.rejects(f.fetch(link,{},Date.now()-1),{code:'TIMEOUT'});
  f.busy=true;await assert.rejects(f.fetch(),{code:'BUSY'});f.busy=false;
  for (const [category,code] of [['verification','VERIFICATION_REQUIRED'],['auth','LOGIN_REQUIRED'],['rate-limit','RATE_LIMITED'],['wechat-connect','WECHAT_CONNECT_REQUIRED'],['restricted','RESTRICTED']]) {
    f.parseError=category;
    await assert.rejects(f.fetch(),e=>e.code===code&&!e.message.includes('SHOULD_NOT_LEAK'));
  }
  assert.equal(f.count,0);
});

test('CLI 轮询只提交一次，超时保留原任务号且不捏造已下载文件',async()=>{
  const calls=[];
  const result=await fetchVideo({command:'fetch',source:link,options:{}},3000,async req=>{
    calls.push(req);
    if (calls.length===1)return {ok:true,data:{taskId:'first',ready:false,state:'queued'}};
    throw Object.assign(Error('transport'),{code:'TIMEOUT'});
  });
  assert.equal(result.exitCode,3);assert.equal(result.data.taskId,'first');assert.equal(result.data.ready,false);
  assert.equal(calls.length,2);assert.equal(calls[1].source,undefined);assert.equal(calls[1].options.id,'first');
});

test('抖音取址使用账号原有登录方式，外部登录不能混入旧内置会话',async()=>{
  const account=session(), calls=[];
  const engine=new Engine('bin',{active:()=>account,markVerified(){},cookieFile(){throw Error('unexpected');}});
  engine.douyinBrowser=()=>({videoInfo:async(url,id,signal,embedded)=>{calls.push([id,embedded]);return {id:'123456789',webpage_url:url};},close(){}});
  const parse=()=>engine.parse(link,{agentSession:videoSession(engine.accounts,'抖音')});
  await parse();account.loginBackend='external-chrome';await parse();
  assert.deepEqual(calls,[['account-1',true],['account-1',false]]);
  const args=await engine.arguments('抖音',account.id,videoSession(engine.accounts,'抖音'));
  assert.ok(!args.includes('--cookies'));
  assert.equal(mediaKey((await parse()).items[0]).length,24);
});

test('过期账号或仅网页登录的公开视频请求不使用旧内置会话',async()=>{
  for (const platform of ['小红书','B站','YouTube']) {
    const account = { ...session(platform), status:'需要重新登录' };
    const engine = new Engine('bin',{active:()=>account,cookieFile(){throw Error('不能调用已失效的登录');}});
    const args = () => engine.arguments(platform, account.id, videoSession(engine.accounts, platform));
    assert.ok(!(await args()).includes('--cookies'));
    account.status='会话已保存';account.loginBackend='external-chrome';
    assert.ok(!(await args()).includes('--cookies'));
  }
});

test('浏览器登录刚开始时，识别、单条和传统批量下载均不能提前使用账号',async t=>{
  const f=fixture(t);
  const accounts=f.engine.accounts;
  accounts.isOpeningLogin=()=>true;
  const engine=new Engine('bin',accounts);
  let opened=false;
  engine.douyinBrowser=()=>{opened=true;throw Error('不应调用浏览器');};
  await assert.rejects(engine.parse(link,{agentSession:videoSession(accounts,'抖音')}),/AGENT_LOGIN_PENDING/);
  assert.equal(opened,false);
  await assert.rejects(f.fetch(),{code:'LOGIN_PENDING'});
  const items=[{platform:'YouTube',url:'https://youtu.be/unit',sourceId:'unit'},{platform:'抖音',url:link,sourceId:'123456789'}];
  await assert.rejects(f.handler({command:'download',items,options:{all:true}}),{code:'LOGIN_PENDING'});
  assert.equal(f.count,0);assert.equal(f.db.task.size,0);
  accounts.isOpeningLogin=()=>false;
  const result=await f.handler({command:'download',items,options:{all:true}});
  assert.equal(result.added.length,2);
  for (const [i,id] of result.added.entries()) {
    assert.equal(f.db.task.get(id).agentSession.platform,items[i].platform);
    assert.equal(f.db.task.get(id).options.force,true);
    assert.equal((await f.poll(id)).ready,true);
  }
});

test('普通桌面历史记录或缺原始校验值的文件不能按任务号充当已验证结果',async t=>{
  const f=fixture(t);
  const first=await f.fetch();
  await f.poll(first.taskId);
  const task=f.db.task.get(first.taskId);
  delete task.sha256;
  await assert.rejects(f.poll(first.taskId),{code:'TASK_UNVERIFIED',exitCode:4});
  task.sha256=hash;delete task.agentSession;
  await assert.rejects(f.poll(first.taskId),{code:'TASK_UNVERIFIED',exitCode:4});
});

test('匿名下载遇到平台认证要求时不把仅网页登录的账号改成过期',async t=>{
  const f=fixture(t,'B站');
  f.account.loginBackend='external-chrome';
  f.downloadError='Login required';
  let marked=0;
  f.engine.accounts.markExpired=()=>marked++;
  const url='https://www.bilibili.com/video/BV12345678';
  const web=await f.fetch(url);
  await assert.rejects(f.poll(web.taskId),{code:'LOGIN_REQUIRED'});
  assert.equal(marked,0);
  f.account.loginBackend='embedded';
  const current=await f.fetch(url);
  await assert.rejects(f.poll(current.taskId),{code:'LOGIN_REQUIRED'});
  assert.equal(marked,1);
});

test('电脑微信作品不会绑定网页身份，查询和恢复时也不能冒充网页账号',async t=>{
  const f=fixture(t,'视频号'), feed='https://channels.weixin.qq.com/web/pages/feed?oid=123123';
  f.item={acquisition:'wechat-collector'};
  await assert.rejects(f.fetch(feed,{account:'account-1'}),{code:'ACCOUNT_MISMATCH'});
  await assert.rejects(f.fetch(feed,{quality:'480'}),{code:'QUALITY_UNSUPPORTED'});
  assert.equal(f.parsed,0);
  f.block=true;
  const first=await f.fetch(feed);
  assert.equal(first.accountId,null);
  await f.queue.action(first.taskId,'pause');
  f.account.id='account-2';f.block=false;
  await f.queue.action(first.taskId,'resume');
  const done=await f.poll(first.taskId);
  assert.equal(done.ready,true);assert.equal(done.accountId,null);
  assert.equal(f.bound,null);
  await assert.rejects(f.poll(first.taskId,{account:'account-2'}),{code:'ACCOUNT_MISMATCH'});
  const record=[...f.db.media.values()][0];
  assert.equal(record.accountId,null);assert.equal(record.quality,'best');
  assert.equal((await f.fetch(feed)).reused,true);
});

test('新任务独立命名，同大小的可播放替换件会被拒绝，重新登录后不交接旧会话文件',async t=>{
  const f=fixture(t);
  const first=await f.fetch();
  const ready=await f.poll(first.taskId);
  assert.equal(f.db.task.get(first.taskId).options.force,true);
  assert.equal(f.db.task.get(first.taskId).sha256,hash);
  f.engine.verify=async()=>({size:sample.length,height:720,duration:4});
  fs.writeFileSync(ready.filePath,Buffer.alloc(sample.length,3));
  await assert.rejects(f.poll(first.taskId),{code:'FILE_CHANGED'});
  await assert.rejects(f.fetch(),{code:'FILE_CHANGED'});
  fs.writeFileSync(ready.filePath,sample);
  f.account.lastSync++;
  const second=await f.fetch();
  assert.notEqual((await f.poll(second.taskId)).filePath,ready.filePath);
  assert.equal(f.count,2);
});

test('在途强制下载及未绑定账号的桌面任务不能被接手，输出异常在提交前阻断',async t=>{
  const f=fixture(t);
  const file=path.join(f.dir,'ordinary-file');
  fs.writeFileSync(file,'untouched');
  await assert.rejects(f.fetch(link,{output:file}),{code:'OUTPUT_INVALID'});
  assert.equal(f.parsed,0);assert.equal(fs.readFileSync(file,'utf8'),'untouched');
  f.block=true;
  const first=await f.fetch();
  await assert.rejects(f.fetch(link,{force:true}),{code:'TASK_CONFLICT'});
  delete f.db.task.get(first.taskId).agentSession;
  await assert.rejects(f.fetch(),{code:'TASK_CONFLICT'});
  await assert.rejects(f.poll(first.taskId),{code:'TASK_CONFLICT'});
  assert.equal(f.count,1);
});

test('视频号缓存只对同一会话有效，重新登录和退出后不会交接旧地址',async()=>{
  let count=0;
  const account=session('视频号');
  const api=new WeChat({account:()=>account,markVerified(){}},'bin');
  api.request=async (_id,_url,_body,authenticated)=>{
    count++;
    if (authenticated) return {code:0,data:{playable_url:'https://channels.weixin.qq.com/page?token=test&eid=test'}};
    return {data:{feedInfo:{videoUrl:'https://finder.video.qq.com/'+count}}};
  };
  const get=()=>api.resolve(wechat,account.id);
  const first=await get();
  assert.equal((await get()).url,first.url);assert.equal(count,2);
  account.lastSync++;
  assert.notEqual((await get()).url,first.url);assert.equal(count,4);
  account.status='需要重新登录';
  await assert.rejects(get(),/WECHAT_LOGIN_REQUIRED/);assert.equal(count,4);
});

test('CLI 阻断冒用同任务号的跨账号回执和缺少校验的成功回执',async()=>{
  const parsed = {command:'fetch',source:link,options:{}};
  const task = {taskId:'t',platform:'抖音',accountId:'a'};
  let calls = 0;
  const result=await fetchVideo(parsed,5000,async()=>({ok:true,data:++calls===1 ?
    {...task,ready:false,state:'queued'} : {...task,accountId:'b',ready:true,state:'completed',filePath:path.resolve('sample.mp4'),size:1,sha256:hash}}));
  assert.equal(result.error.code,'ACCOUNT_CHANGED');assert.equal(result.data.ready,false);
  assert.equal((await fetchVideo(parsed,5000,async()=>({ok:true,data:{...task,ready:true,state:'completed'}}))).error.code,'INVALID_RESPONSE');
  assert.equal((await fetchVideo(parsed,5000,async()=>({ok:false,error:{code:'TASK_PAUSED',details:{taskId:'t'}}}))).data.taskId,'t');
});

test('未关闭的 stdin 也遵守超时，不启动服务并返回一个明确的失败回执',async t=>{
  const f=fixture(t);
  const profile=path.join(f.dir,'never-started');
  const entry=fileURLToPath(new URL('../cli/fengsha.mjs',import.meta.url));
  const child=spawn(process.execPath,[entry,'fetch','--input','-','--timeout','1','--data-dir',profile],{windowsHide:true,timeout:10000});
  let out='';
  child.stdout.setEncoding('utf8');child.stdout.on('data',d=>out+=d);
  child.stdin.write(link);
  const [exit]=await once(child,'close');
  assert.equal(exit,3);const result=JSON.parse(out);
  assert.equal(result.error.code,'TIMEOUT');assert.equal(result.data.ready,false);assert.ok(!fs.existsSync(profile));
});

test('不传账号和平台参数时，解析与下载默认使用同一份已保存的登录',async t=>{
  for (const [name,url] of [['抖音',link],['视频号',wechat],['B站','https://www.bilibili.com/video/BV12345678']]) {
    const f=fixture(t,name);
    const start=await f.fetch(url);
    const result=await f.poll(start.taskId);
    assert.equal(f.parsedBinding.id,'account-1');
    assert.equal(f.bound,'account-1');
    assert.equal(result.accountId,'account-1');
    assert.equal(result.downloadMode,'embedded');
    assert.equal(result.ready,true);
    assert.equal((await f.fetch(url)).reused,true);
    assert.equal(f.count,1);
    await assert.rejects(f.fetch(url,{account:'another'}),{code:'ACCOUNT_MISMATCH'});
  }
});

test('只有明确要求访客时才忽略默认登录，访客不能复用已登录文件或查询账号',async t=>{
  const url='https://www.bilibili.com/video/BV12345678';
  const f=fixture(t,'B站');
  await f.poll((await f.fetch(url)).taskId);
  const original=f.engine.accounts.active;
  f.engine.accounts.active=()=>{throw Error('访客不可读取账号');};
  const start=await f.fetch(url,{guest:true});
  const result=await f.poll(start.taskId);
  assert.equal(f.parsedBinding.mode,'guest');
  assert.equal(f.bound,null);
  assert.equal(result.accountId,null);
  assert.equal(result.downloadMode,'guest');
  assert.equal(result.ready,true);
  assert.equal(f.count,2);
  assert.equal((await f.fetch(url,{guest:true})).reused,true);
  const args=await Engine.prototype.arguments.call({bin:f.dir,accounts:{cookieFile:()=>assert.fail('访客不读取登录信息')}},'B站',null,f.parsedBinding);
  assert.ok(!args.includes('--cookies'));
  f.engine.accounts.active=original;
  const resumed=await f.fetch(url);
  assert.equal((await f.poll(resumed.taskId)).accountId,'account-1');
  assert.equal(f.count,3);
});

test('访客参数冲突、平台不支持时在解析前返回，禁止悄悄改用账号',async t=>{
  assert.equal(parseArgs(['fetch',link,'--guest']).options.guest,true);
  for (const args of [['fetch',link,'--account','other'],['fetch','--id','task'],['download',link],['accounts']])
    assert.throws(()=>parseArgs([...args,'--guest']));
  for (const [name,url] of [['抖音',link],['视频号',wechat]]) {
    const f=fixture(t,name);
    await assert.rejects(f.fetch(url,{guest:true}),{code:'GUEST_UNSUPPORTED',exitCode:2});
    assert.equal(f.parsed,0);
    assert.equal(f.count,0);
  }
});

test('内置下载登录和网页登录分别判断，缺失内置会话时不谎报已使用账号',async()=>{
  for(const platform of ['YouTube','B站','小红书']){
    const account={...session(platform),status:'需要重新登录',lastSync:null,loginBackend:'external-chrome',internalSession:{lastSync:123,status:'会话已保存'}};
    const accounts={active:()=>account,cookieFile:async()=>null};
    const engine=new Engine('bin',accounts);
    const binding=videoSession(accounts,platform);
    assert.equal(binding.mode,'embedded');
    assert.equal(binding.state,'saved');
    await assert.rejects(engine.arguments(platform,account.id,binding),/AGENT_LOGIN_REQUIRED/);
    account.status='登录中';
    assert.equal(videoSession(accounts,platform).state,'pending');
  }
});

test('过期抖音账号不能通过旧清单或识别入口改用浏览器',async t=>{
  const f=fixture(t);
  f.account.status='需要重新登录';
  const engine=new Engine('bin',f.engine.accounts);
  engine.douyinBrowser=()=>assert.fail('不能打开浏览器');
  const binding=videoSession(f.engine.accounts,'抖音');
  await assert.rejects(engine.parse(link,{agentSession:binding}),/AGENT_LOGIN_REQUIRED/);
  await assert.rejects(f.handler({command:'download',items:[{url:link,platform:'抖音',sourceId:'123456789'}]}),{code:'LOGIN_REQUIRED'});
  assert.equal(f.count,0);
});

test('B站回退路径不调用已过期的登录或切换到外层浏览器',async t=>{
  const f=fixture(t,'B站');
  const account=f.account;
  const accounts={active:()=>account,cookieFile:async()=> 'fake-test-session'};
  const engine=new Engine(f.dir,accounts);
  let calls=0;
  engine.bilibili={detail:()=>{calls++;throw Error('unexpected');}};
  for (const state of [{status:'需要重新登录'},{status:'会话已保存',loginBackend:'external-chrome',internalSession:{lastSync:12}}]) {
    Object.assign(account,state);
    await assert.rejects(engine.parse('https://www.bilibili.com/video/BV12345678',{agentSession:videoSession(accounts,'B站')}));
  }
  assert.equal(calls,0);
});
