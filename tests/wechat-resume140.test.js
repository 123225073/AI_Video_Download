import test from 'node:test';
import assert from 'node:assert/strict';
import {Creators} from '../electron/creators.js';
import {collectibleIndexes} from '../electron/wechat-profile-state.js';

const name='主页甲',id='authorA@finder';
const link=n=>'https://weixin.qq.com/sph/test'+n;
const title=n=>'测试公开作品第'+n+'条';
const item=n=>({platform:'视频号',url:link(n),key:'item'+n,title:title(n),duration:20,author:name,available:true,accountId:'a'});
const page=(numbers,creatorId=id)=>({ok:true,matched:1,status:'profile',name,creatorId,
  cards:numbers.map(n=>'封面 00:20 推荐 5 '+title(n))});
function setup(){
  const rows=new Map();
  const store={get:(k,i)=>rows.get(k+i),put:(k,i,v)=>rows.set(k+i,structuredClone(v)),
    list:k=>[...rows.keys()].filter(x=>x.startsWith(k)).map(x=>rows.get(x)),flush(){}};
  const account={id:'a'};
  const engine={accounts:{active:()=>account},parse:async url=>({items:[{...item(Number(url.slice(-1))),accountId:account.id}]})};
  const helper={profile:async()=>page([1,2,3]),copyProfileLink:async()=>link(2)};
  const reopen=()=>{
    const svc=new Creators(store,engine,null,()=>{},{config:()=>({enabled:true,automatic:true})});
    svc.connection={windowHelper:helper,online:async()=>false};
    return svc;
  };
  const service=reopen();
  return {store,engine,account,helper,reopen,service,identify:(n=1)=>service.identify(link(n),{desktop:true})};
}
test('切换博主后重开并用原链接识别，在短页恢复清单和已取得的链接',async()=>{
  const {service,helper,reopen,identify,store}=setup();
  const start=await identify();
  await service.readWechatView(start.id,{collect:[1]});
  helper.profile=async()=>page([4,5],'authorB@finder');
  assert.equal((await identify(4)).wechatView.creatorId,'authorB@finder');
  helper.profile=async()=>page([2]);
  const again=await reopen().identify(link(1),{desktop:true});
  assert.equal(again.wechatView.creatorId,id);
  assert.equal(again.wechatView.cards.length,3);
  assert.deepEqual(again.wechatView.positions,[0,1]);
  assert.equal(store.get('creator',start.id).wechatView.cards.length,3);
  assert.match(again.creator.reason,/上次/);
});
test('相同昵称或新链接不能借用旧清单。不同主页、账号或被替换的分享不得继承',async()=>{
 for(const change of ['author','account','link','changed','ambiguous']){
  const {helper,engine,account,identify}=setup();
  await identify();
  helper.profile=async()=>change==='ambiguous'?{status:'ambiguous'}:page([2],change==='author'?'authorB@finder':id);
  if(change==='account')account.id='b';
  if(change==='changed')engine.parse=async()=>({items:[{...item(1),url:link(3)}]});
  const r=await identify(change==='link'?4:1);
  assert.equal(r.wechatView.cards.length,0,change);
 }
});
test('重排和新增无损合并，按作品重算位置，保留重复标题的歧义',async()=>{
 const {service,helper,identify}=setup();
 const r=await identify();
 await service.readWechatView(r.id,{collect:[1]});
 helper.profile=async()=>page([4,2,1]);
 const changed=await service.readWechatView(r.id,{automatic:true});
 assert.equal(changed.wechatView.loadedCount,3);
 assert.equal(changed.wechatView.retainedCount,1);
 assert.deepEqual(changed.wechatView.cards.map(c=>c.title),[4,2,1,3].map(title));
 assert.deepEqual(changed.wechatView.positions,[2,1]);
 helper.profile=async()=>page([4,4,2,1,3]);
 const duplicate=await service.readWechatView(r.id,{});
 assert.deepEqual([...collectibleIndexes(duplicate.wechatView)],[4]);
});
test('新分享在已验证主页严格匹配时能续读同一作者，但不升级原分享身份',async()=>{
 const {helper,identify}=setup();
 await identify();
 helper.profile=async()=>page([4]);
 const r=await identify(4);
 assert.equal(r.wechatView.cards.length,4);
 assert.equal(r.wechatView.original,0);
 assert.equal(r.creator.identityStatus,'pending');
});
test('只在手动续读时翻页，遇到不再增长或切换主页停止',async()=>{
 const {service,helper,identify,reopen}=setup();
 const r=await identify();let calls=0;
 helper.nextProfile=async()=>{calls++;return {ok:true,status:'scrolled'};};
 helper.profile=async()=>page([1,2,3,4]);
 await assert.rejects(service.readWechatView(r.id,{untilEnd:true,more:true,automatic:true}),/单独/);
 assert.equal(calls,0);
 const result=await service.readWechatView(r.id,{more:true,untilEnd:true});
 assert.equal(calls,3);
 assert.equal(result.wechatView.cards.length,4);
 assert.match(result.viewNote,/保留/);
 helper.profile=async()=>page([1,2,3,4,5],'other@finder');
 const switched=await reopen().readWechatView(r.id,{more:true,untilEnd:true});
 assert.equal(calls,4);assert.equal(switched.wechatView.cards.length,4);
 assert.match(switched.viewNote,/不同/);
});
test('终止连续读取不等待悬挂窗口，重开保留已存进度',async()=>{
 const {service,helper,identify,reopen}=setup();
 const r=await identify();let calls=0;
 helper.profile=async()=>page([1,2,3,4]);
 helper.nextProfile=async()=>{
   if(++calls===1)return {ok:true,status:'scrolled'};
   setImmediate(()=>service.cancel());
   return new Promise(()=>{});
 };
 await assert.rejects(service.readWechatView(r.id,{more:true,untilEnd:true}));
 assert.equal(reopen().last().wechatView.cards.length,4);
 assert.equal(service.progress(),null);
});
test('同名目标公开主页优先于在线旧服务，播放器不会自动打开主页',async()=>{
 const {service,helper,identify}=setup();
 service.connection.online=async()=>true;
 service.connection.adapterReady=async()=>true;
 const r=await identify();
 assert.equal(r.wechatView.cards.length,3);
 helper.profile=async()=>({ok:true,status:'feed',pageKind:'player',matched:0});
 let calls=0;helper.openProfile=async()=>{calls++};
 await assert.rejects(service.readWechatView(r.id,{}),/单条/);
 assert.equal(calls,0);
});
test('重新识别同一视频时首屏可能同时新增和缺少原分享，仍保留两个页面的作品',async()=>{
 const {helper,identify}=setup();
 await identify();
 helper.profile=async()=>page([4,3]);
 const r=await identify();
 assert.deepEqual(r.wechatView.cards.map(c=>c.title),[4,3,1,2].map(title));
 assert.equal(r.wechatView.original,2);
 assert.equal(r.wechatView.retainedCount,2);
 assert.equal(r.wechatView.loadedCount,2);
});
test('重启后最小化只恢复原链接的清单，旧账号和不同分享不能继承',async()=>{
 const {helper,identify,reopen,account}=setup();
 await identify();
 helper.profile=async()=>({ok:true,matched:0,status:'minimized'});
 assert.equal((await reopen().identify(link(1),{desktop:true})).wechatView.cards.length,3);
 assert.equal((await identify(4)).wechatView.cards.length,0);
 account.id='b';
 assert.equal((await identify()).wechatView.cards.length,0);
});
test('手动补充链接时终止第二次解析，第一条链接已保存',async()=>{
 const {service,identify,engine,reopen}=setup();
 const r=await identify();
 const parse=engine.parse;
 engine.parse=async url=>{
   if(url===link(2))return parse(url);
   setImmediate(()=>service.cancel());
   return new Promise(()=>{});
 };
 await assert.rejects(service.readWechatView(r.id,{shares:[link(2),link(3)].join(' ')}));
 assert.deepEqual(reopen().last().wechatView.positions,[0,1]);
});
test('达到上限时不为新首屏覆盖已经保存的条目',async()=>{
 const {service,helper,identify}=setup();
 helper.profile=async()=>page(Array.from({length:500},(_,i)=>i+1));
 const r=await identify();
 helper.profile=async()=>page([501]);
 const result=await service.readWechatView(r.id,{});
 assert.match(result.viewNote,/500 条/);
 assert.equal(result.wechatView.cards.length,500);
 assert.equal(result.wechatView.cards[0].title,title(1));
});
