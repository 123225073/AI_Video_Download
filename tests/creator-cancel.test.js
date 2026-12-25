import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {Creators} from '../electron/creators.js';

const video='https://weixin.qq.com/sph/abc123', author='公开作者', home='https://www.douyin.com/user/demo';
const item={author,platform:'视频号',url:video,title:'这是公开作品的标题',key:'one'};
const deferred=()=>{let resolve,reject;const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});return {promise,resolve,reject};};
const fixture=()=>{
  const data=new Map();
  const store={get:(k,id)=>data.get(k+id),put:(k,id,r)=>data.set(k+id,r),flush(){}};
  const engine={parse:async()=>({items:[item]})};
  const browser={close(){},identify:async()=>({name:author,platform:'抖音'})};
  const svc=new Creators(store,engine,browser,()=>{},{config:()=>({enabled:true,automatic:true})});
  return {data,engine,browser,svc};
};
async function prompt(promise) {
  let timer;
  try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('操作未及时结束')),800);})]);}
  finally{clearTimeout(timer);}
}

test('分享解析不响应也可及时取消，迟到结果不能写入或释放新任务',async()=>{
  const {svc,data,engine,browser}=fixture(),old=deferred(),fresh=deferred();
  engine.parse=()=>old.promise;
  browser.identify=()=>fresh.promise;
  const first=svc.identify(video,{desktop:true});
  svc.cancel();
  await assert.rejects(prompt(first),{code:'CREATOR_CANCELLED'});
  assert.equal(svc.progress(),null);
  const next=svc.identify(home);
  old.resolve({items:[item]});
  await tick();
  assert.equal(data.size,0);
  assert.ok(svc.progress());
  await assert.rejects(svc.identify(video),/正在读取/);
  fresh.resolve({name:author,platform:'抖音'});
  const saved=await next;
  assert.equal(data.get('metalastCreator').id,saved.id);
  assert.equal(data.size,2);
});

test('底层浏览器或微信主页读取无响应时，退出不会等待迟到返回，也不会在退出后写库',async()=>{
  for(const source of [home,video]){
    const {svc,browser,data}=fixture(),pending=deferred();
    browser.identify=()=>pending.promise;
    svc.connection={online:async()=>false,windowHelper:{profile:()=>pending.promise}};
    const work=svc.identify(source,{desktop:true});
    await tick();
    const stopped=assert.rejects(prompt(work),{code:'CREATOR_CANCELLED'});
    await prompt(svc.close());
    await stopped;
    assert.equal(svc.progress(),null);
    pending.resolve({ok:true,status:'not-found'});
    await tick();
    assert.equal(data.size,0);
    await assert.rejects(svc.identify(home),/退出/);
  }
});

test('识别期限届满会中止请求，允许重试，迟到失败不会影响下一次',async()=>{
  const {svc,engine,data}=fixture(),delayed=deferred();
  let signal;
  svc.identifyTimeoutMs=20;
  engine.parse=(_url,opt)=>{signal=opt.signal;return delayed.promise;};
  await assert.rejects(prompt(svc.identify(video)),e=>e.code==='CREATOR_TIMEOUT'&&/重试/.test(e.message));
  assert.equal(signal.aborted,true);
  assert.equal(svc.progress(),null);
  const saved=await svc.identify(home);
  delayed.reject(Error('迟到的解析失败'));
  await tick();
  assert.equal(data.get('metalastCreator').id,saved.id);
  assert.equal(data.size,2);
});

test('取消只中断旧连接中的识别，关闭和下一次操作都必须等原网络恢复',async()=>{
  const {svc,data}=fixture(),pending=deferred(),restore=deferred(),entered=deferred();
  let releasing=false,closed=false;
  svc.wechatCreators.identify=()=>{entered.resolve();return pending.promise;};
  svc.connection={withConnection:async(_s,op)=>{try{return await op();}finally{releasing=true;await restore.promise;}}};
  const work=svc.identify(video);
  await prompt(entered.promise);
  svc.cancel();
  await tick();
  assert.equal(releasing,true);
  await assert.rejects(svc.identify(home),/正在读取/);
  const done=svc.close().then(()=>{closed=true;});
  await tick();
  assert.equal(closed,false);
  restore.resolve();
  await assert.rejects(prompt(work),{code:'CREATOR_CANCELLED'});
  await prompt(done);
  pending.resolve({id:'late@finder',name:author});
  await tick();
  assert.equal(data.size,0);
});

test('B站二次查询作品数无响应时，取消和退出不等待迟到的作者信息',async()=>{
  const {svc,engine,data}=fixture(),pending=deferred(),entered=deferred();
  engine.accounts={active:()=>({id:'a',platform:'B站',lastSync:1}),bilibiliLoginReady:()=>true};
  let calls=0;
  svc.identityMetadata=()=>{
    if(++calls===1)return {name:author,id:'123'};
    entered.resolve();
    return pending.promise;
  };
  const work=svc.identify('https://space.bilibili.com/123/video');
  await prompt(entered.promise);
  const stopped=assert.rejects(prompt(work),{code:'CREATOR_CANCELLED'});
  await Promise.all([prompt(svc.close()),stopped]);
  assert.equal(svc.progress(),null);
  pending.resolve({id:'123',total:100});
  await tick();
  assert.equal(data.size,0);
});
