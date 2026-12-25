import test from 'node:test';
import assert from 'node:assert/strict';
import { Creators } from '../electron/creators.js';
import { collectibleIndexes } from '../electron/wechat-profile-state.js';
import { profileView } from '../electron/wechat-profile.js';
const author='公开账号',id='test@finder';
const titles=['用户已经保存的原始作品','需要获取链接的作品甲','需要获取链接的作品乙'];
const link=n=>'https://weixin.qq.com/sph/link'+n;
const item=n=>({author,title:titles[n],url:link(n),key:'clip'+n,platform:'视频号',duration:65,available:true,accountId:'user'});
const raw={ok:true,status:'profile',matched:1,name:author,creatorId:id,cards:titles.map(t=>'封面 01:05 推荐 11 '+t)};
test('连续取链接时恢复预览页，同一作者重新加载已选作品，不能用另一作者的同名视频',async()=>{
 for(const changed of [false,true]){
  const {helper,read,calls,stored}=fixture();
  let step=0,opens=0;
  helper.profile=async()=>step===1?{ok:true,status:'feed',matched:0}:step===2?{...raw,cards:raw.cards.slice(0,2)}:step===3&&changed?{...raw,creatorId:'wrong@finder'}:raw;
  helper.openProfile=async name=>{assert.equal(name,author);opens++;step=2;return {ok:true,status:'opened'};};
  helper.nextProfile=async(name,expected)=>{assert.equal(expected,id);step=3;return {ok:true,status:'scrolled'};};
  const copy=helper.copyProfileLink;
  helper.copyProfileLink=async(...args)=>{step=1;return copy(...args);};
  await read([1,2]);
  assert.equal(opens,1);assert.deepEqual(calls,changed?[1]:[1,2]);
  assert.deepEqual(stored().wechatView.positions,changed?[0,1]:[0,1,2]);
 }
});
test('被动刷新不点击微信预览页，主动读取后重新核对作者',async()=>{
 const {svc,helper}=fixture();
 let opened=0;
 helper.profile=async()=>opened?raw:{ok:true,status:'feed',matched:0};
 helper.openProfile=async()=>{opened++;return {ok:true,status:'opened'};};
 await svc.readWechatView('one',{automatic:true});
 assert.equal(opened,0);
 const result=await svc.readWechatView('one',{});
 assert.equal(opened,1);assert.equal(result.wechatView.status,'matched');
});
function fixture(){
  let record={id:'one',creator:{platform:'视频号',name:author,accountId:'user',supported:false},
    items:[],status:'wechat-preview',wechatSeed:item(0),wechatView:profileView(raw,item(0))};
  const store={get:k=>k==='creator'?record:null,put:(k,i,r)=>{if(k==='creator') record=r;},flush(){}};
  const calls=[];
  const engine={accounts:{active:()=>({id:'user'})},parse:async(url,options)=>{
    assert.equal(options.allowCollector,false);
    return {items:[item(Number(url.at(-1)))]};
  }};
  const svc=new Creators(store,engine,null,()=>{},{config:()=>({enabled:true,automatic:true})});
  const helper={profile:async()=>raw,copyProfileLink:async(name,ident,card)=>{
    assert.equal(name,author);assert.equal(ident,id);
    const n=raw.cards.indexOf(card);calls.push(n);return link(n);
  }};
  svc.connection={windowHelper:helper,withConnection(){throw Error('不可自动切换代理')}};
  return {svc,engine,record,helper,calls,stored:()=>record,read:collect=>svc.readWechatView('one',{collect})};
}
test('已知作者在微信窗口关闭、最小化或仅播放单条时都不会自动连接旧服务',async()=>{
 for(const status of ['not-found','minimized','feed']){
  const {svc,helper}=fixture();
  svc.connection.online=async()=>false;
  helper.profile=helper.inspect=async()=>({ok:true,status,matched:0});
  const result=await svc.identify(link(0),{desktop:true});
  assert.equal(result.status,'wechat-preview');
  assert.equal(result.wechatView.status,status==='not-found'?'waiting':status);
  assert.equal(result.wechatView.cards.length,0);
  assert.equal(result.creator.needsCollector,false);
  assert.match(result.creator.reason,status==='minimized'?/最小化|展开/:status==='feed'?/播放|单条/:/主页/);
 }
});
test('返回软件时轻提示当前微信页面状态，保存的主页与链接不回退',async()=>{
 const {svc,record,helper,stored}=fixture();
 helper.profile=async()=>({ok:true,status:'feed',matched:0});
 const result=await svc.readWechatView('one',{automatic:true});
 assert.match(result.viewNote,/播放|单条/);
 assert.deepEqual(result.wechatView.positions,[0]);
 assert.equal(stored().wechatView.cards.length,3);
 record.wechatView=profileView(null,record.wechatSeed);
 helper.profile=async()=>({ok:true,status:'minimized',matched:0});
 const empty=await svc.readWechatView('one',{automatic:true});
 assert.equal(empty.wechatView.status,'minimized');
 assert.match(empty.creator.reason,/最小化|展开/);
});
test('旧采集离线或探测出错时，主页识别和尝试完整采集都优先读取微信已打开的作品',async()=>{
 for(const mode of ['offline','probe-error','adapter-error']){
  const {svc,helper}=fixture();
  svc.connection.online=async()=>{if(mode==='probe-error')throw Error('旧服务不在线');return mode==='adapter-error';};
  svc.connection.adapterReady=async()=>{throw Error('旧适配器异常');};
  const result=await svc.identify(link(0),{desktop:true});
  assert.equal(result.wechatView?.status,'matched');
  assert.equal(result.wechatView.cards.length,3);
  helper.profile=async()=>({...raw,cards:[...raw.cards,'封面 01:05 推荐 12 新的一条公开视频']});
  const updated=await svc.readWechatView(result.id,{connect:true});
  assert.equal(updated.status,'wechat-preview');
  assert.equal(updated.wechatView.cards.length,4);
  assert.equal(updated.creator.supported,false);
 }
});
test('已识别新版主页后，微信最小化、正在播放或只加载少数作品时不重启代理，不覆盖旧清单',async()=>{
 for(const status of ['not-found','liteapp','timeout','profile']){
  const {svc,read,helper,stored}=fixture();
  await read([1]);
  svc.connection.online=async()=>false;
  helper.profile=async()=>status==='profile'?{...raw,cards:[raw.cards[2]]}:{ok:true,status:'not-found'};
  helper.inspect=async()=>({ok:status!=='timeout',status});
  if(status==='profile'){
   const result=await svc.readWechatView('one',{connect:true});
   assert.match(result.viewNote,/保留/);
  }else await assert.rejects(svc.readWechatView('one',{connect:true}),/展开|微信主页/);
  assert.deepEqual(stored().wechatView.positions,[0,1]);
  assert.equal(stored().wechatView.cards.length,3);
 }
});
test('识别出同名主页不会直接授权，旧连接途中切换到新版也要确认',async()=>{
 for(const mode of ['already','handoff']){
  const {svc,helper,record}=fixture();
  record.wechatView=profileView(null,record.wechatSeed);
  svc.connection.online=async()=>false;
  const sameName={...raw,cards:raw.cards.slice(1)};
  if(mode==='already')helper.profile=async()=>sameName;
  else{
   helper.profile=async()=>({ok:true,status:'not-found'});
   helper.inspect=async()=>({ok:true,status:'found'});
   svc.connection.withConnection=async(_signal,_op,_required,options)=>{
    assert.equal(options.allowProfile,true);
    helper.profile=async()=>sameName;
    throw Object.assign(Error('已切换'),{code:'WECHAT_LITEAPP_PROFILE'});
   };
  }
  const result=await svc.readWechatView('one',{connect:true});
  assert.equal(result.wechatView.status,'candidate');
  assert.equal(result.wechatView.count,2);
  assert.deepEqual(result.wechatView.cards,[]);
 }
});
test('尝试连接时切到其他主页或其他账号必须停止',async()=>{
 for(const mode of ['owner','account']){
  const {svc,helper,engine,stored}=fixture();
  svc.connection.online=async()=>false;
  helper.profile=async()=>{
   if(mode==='owner')return {...raw,creatorId:'other@finder'};
   engine.accounts.active=()=>({id:'other'});
   return raw;
  };
  await assert.rejects(svc.readWechatView('one',{connect:true}),/不同|账号/);
  assert.equal(stored().wechatView.creatorId,id);
 }
});
test('主页唯一原分享已保存，另选两条逐条取链接，重新读取后仍可加入下载',async()=>{
 const {read,calls,stored}=fixture();
 const result=await read([1,2]);
 assert.deepEqual(calls,[1,2]);assert.deepEqual(result.wechatView.positions,[0,1,2]);
 assert.deepEqual(stored().wechatView.links.map(x=>x.url),[link(0),link(1),link(2)]);
});
test('未确认的同名主页、重复标题、无效序号和已有链接都不能触发复制',async()=>{
 for(const bad of [[-1],[0],[1,1],[20],['1'],[],Array(11).fill(1)]){
  const {read,calls}=fixture();await assert.rejects(read(bad));assert.deepEqual(calls,[]);
 }
 const {record,read,calls}=fixture();const v=record.wechatView;
 v.status='selected';assert.equal(collectibleIndexes(v).size,0);await assert.rejects(read([1]));
 v.status='matched';v.cards[1].title=v.cards[2].title;
 await assert.rejects(read([2]));assert.deepEqual(calls,[]);
});
test('原作品不在已加载清单时，只能明确确认当前主页后取链接，换主页失效',async()=>{
 const {svc,record,helper,read,calls}=fixture();
 record.wechatSeed={...item(0),title:'尚未加载的旧作品标题'};
 record.wechatView=profileView(raw,record.wechatSeed);
 assert.equal(record.wechatView.status,'candidate');
 await assert.rejects(read([1]));
 await assert.rejects(svc.readWechatView('one',{automatic:true,select:true}));
 const selected=await svc.readWechatView('one',{select:true});
 assert.equal(selected.wechatView.status,'selected');
 assert.equal(selected.wechatView.original,-1);
 assert.equal(selected.creator.supported,false);
 await svc.readWechatView('one',{automatic:true});
 assert.deepEqual((await read([1])).wechatView.positions,[1]);
 helper.profile=async()=>({...raw,creatorId:'other@finder'});
 await assert.rejects(read([2]));
 assert.deepEqual(calls,[1]);
});

test('错位、其他博主、异常 URL 和中断均保留首条成功记录',async()=>{
 for(const mode of ['wrong','owner','url','abort']){
  const {read,helper,stored,svc,engine}=fixture();
  const copy=helper.copyProfileLink;
  helper.copyProfileLink=async(...args)=>{
    const url=await copy(...args);
    if(url===link(1))return url;
    if(mode==='abort')svc.cancel();
    if(mode==='owner')engine.parse=async()=>({items:[{...item(2),author:'另一位'}]});
    return mode==='wrong'?link(0):mode==='url'?'https://other.invalid/2':url;
  };
  if(mode==='abort')await assert.rejects(read([1,2]));else await read([1,2]);
  assert.deepEqual(stored().wechatView.positions,[0,1]);
 }
});
test('主页被替换或更换账号不得冒用原记录',async()=>{
 const {read,helper,calls,engine}=fixture();
 helper.profile=async()=>({...raw,creatorId:'other@finder'});
 await assert.rejects(read([1]));
 engine.accounts.active=()=>({id:'other'});await assert.rejects(read([1]));
 assert.deepEqual(calls,[]);
});
