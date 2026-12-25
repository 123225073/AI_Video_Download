import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProfileCard, matchShare, profileView } from '../electron/wechat-profile.js';
import { Creators } from '../electron/creators.js';

const name='作者甲', id='wx_abc@finder', source='https://weixin.qq.com/sph/abc', title='家里的那把旧雨伞在哪里？#短剧';
const seeded={url:source,title,author:name,key:'seed',available:true,platform:'视频号',duration:null,accountId:'A'};
const native={ok:true,matched:1,status:'profile',name,creatorId:id,cards:['封面 05:21 推荐 9.3万 置顶 前面还有一个视频','封面 00:49 推荐 56 '+title]};
function setup(value=native,overrides={}){
 const data=new Map(),store={get:(k,i)=>data.get(k+i),put:(k,i,v)=>data.set(k+i,v),flush(){}};
 const counts={leases:0,read:0,parse:0},active={id:'A'};
 const engine={accounts:{active:()=>active},parse:async url=>{counts.parse++;return {items:[{...seeded,url,...overrides}]};}};
 const svc={config:()=>({enabled:true,automatic:true}),identify:async()=>({name,id,platform:'视频号',supported:true,adapter:'wechat-collector'})};
 const c=new Creators(store,engine,null,()=>{},svc);
 c.connection={online:async()=>false,windowHelper:{profile:async author=>{counts.read++;assert.equal(author,name);return value;},inspect:async()=>({ok:true,status:'liteapp'})},withConnection:async(_,op)=>{counts.leases++;return op();}};
 return {c,counts,active,data};
}
test('主页卡片区分推荐数字、置顶和标题，非法时长或无正文不造数据',()=>{
 assert.deepEqual(parseProfileCard(native.cards[0]),{duration:321,pinned:true,title:'前面还有一个视频'});
 assert.deepEqual(parseProfileCard('封面 01:02:03 推荐 8 1'),{duration:3723,pinned:false,title:'1'});
 assert.equal(parseProfileCard('封面 00:00 推荐 1 不能用'),null);
 assert.equal(parseProfileCard('封面 05:60 推荐 8 标题'),null);
 assert.deepEqual(parseProfileCard('封面 00:26 推荐 6'),{duration:26,pinned:false,title:''});
 assert.equal(parseProfileCard('头像 01:00 其他节点'),null);
});
test('仅有昵称、短标题、重名作品、不同稳定 ID 或明显时长差不关联分享',()=>{
 const view=profileView(native,seeded);assert.equal(view.status,'matched');assert.equal(view.cards.length,2);
 assert.equal(view.original,1);assert.equal(matchShare(view,seeded),1);
 for(const item of [{author:'作者乙'},{title:'1'},{title:'无关内容'},{duration:195},{creatorId:'another@finder'},{available:false}])assert.equal(matchShare(view,{...seeded,...item}),-1);
 assert.equal(profileView(native,{...seeded,creatorId:'other@finder'}).status,'mismatch');
 assert.equal(profileView({...native,cards:[native.cards[1],native.cards[1]]},seeded).status,'candidate');
 assert.equal(profileView({...native,cards:[],creatorId:'bad'},seeded).status,'unavailable');
});
test('新版微信在原链接匹配后直接列出公开清单，原视频可选，其余不生成下载地址',async()=>{
 const {c,counts}=setup();const r=await c.identify(source,{desktop:true});
 assert.equal(counts.leases,0);assert.equal(r.wechatView.cards.length,2);assert.equal(r.wechatView.original,1);
 assert.equal(r.wechatView.creatorId,id);assert.equal(r.creator.supported,false);
 assert.equal(r.creator.identityStatus,'pending');assert.equal(r.items.length,0);
 assert.ok(r.wechatView.cards.every(i=>!i.url&&!i.sourceId));assert.equal(r.wechatView.links[0].url,source);
 assert.equal(JSON.stringify(r).includes('NEVER_EXPORT'),false);
 await assert.rejects(c.page(r.id,{}));
});
test('同名候选不自动关联，明确选择后才显示。切错主页、切账号及已保存结果均受保护',async()=>{
 const view={...native,cards:[native.cards[0]]};const {c,counts,active}=setup(view);
 const r=await c.identify(source,{desktop:true});assert.equal(counts.leases,0);assert.equal(r.wechatView.status,'candidate');assert.equal(r.wechatView.cards.length,0);
 const selected=await c.readWechatView(r.id,{select:true});assert.equal(selected.wechatView.cards.length,1);assert.equal(selected.wechatView.links.length,0);
 view.cards=[...native.cards];const updated=await c.readWechatView(r.id);assert.equal(updated.wechatView.cards.length,2);assert.equal(updated.wechatView.links.length,1);
 view.creatorId='other@finder';await assert.rejects(c.readWechatView(r.id),/不同|变化/);
 assert.equal(c.last().wechatView.cards.length,2);
 active.id='B';await assert.rejects(c.readWechatView(r.id),/账号/);
});
test('已有完整连接、经典微信和无桌面模式的 API 沿用原有采集器',async()=>{
 for(const mode of ['online','classic','cli','force']){
   const {c,counts}=setup({ok:true,status:'not-found'});
   c.connection.online=async()=>mode==='online';c.connection.windowHelper.inspect=async()=>({ok:true,status:mode==='classic'?'found':'liteapp'});
   const r=await c.identify(source,{desktop:!['cli','force'].includes(mode)});
   assert.equal(counts.leases,1);assert.equal(r.creator.id,id);assert.equal(r.creator.supported,true);assert.equal(r.wechatView,undefined);
 }
});
test('连接显示在线但博主接口已失效，优先读取新版主页，不把旧状态当成就绪',async()=>{
 const {c,counts}=setup();
 c.connection.online=async()=>true;
 c.connection.adapterReady=async(signal,timeout,required)=>{
   assert.ok(timeout<=2500);
   assert.deepEqual(required,['detail','creatorFeeds']);
   return false;
 };
 const result=await c.identify(source,{desktop:true});
 assert.equal(counts.leases,0);
 assert.equal(result.wechatView.status,'matched');
});
test('先识别旧页面，途中发现新版微信后自动转到作者主页，保留原分享且不再连接',async()=>{
 const {c,counts}=setup({ok:true,status:'not-found'});
 c.connection.windowHelper.inspect=async()=>({ok:true,status:'found'});
 c.connection.withConnection=async(signal,op,required,options)=>{
   counts.leases++;
   assert.equal(options?.allowProfile,true);
   c.connection.windowHelper.profile=async()=>native;
   throw Object.assign(Error('新版微信主页'),{code:'WECHAT_LITEAPP_PROFILE'});
 };
 const r=await c.identify(source,{desktop:true});
 assert.equal(counts.leases,1);
 assert.equal(r.wechatView?.status,'matched');
 assert.equal(r.wechatView.links[0].url,source);
 assert.equal(r.creator.supported,false);
});
test('只打开新版首页时立即提示进入指定作者主页，打开后原记录可刷新，少页不抹掉旧结果',async()=>{
 const {c,counts}=setup({ok:true,status:'not-found'});const r=await c.identify(source,{desktop:true});
 assert.equal(counts.leases,0);assert.equal(r.wechatView.status,'waiting');assert.match(r.creator.reason,/微信/);
 c.connection.windowHelper.profile=async()=>native;
 const next=await c.readWechatView(r.id);assert.equal(next.wechatView.cards.length,2);
 c.connection.windowHelper.profile=async()=>({...native,cards:[native.cards[1]]});
 const shorter=await c.readWechatView(r.id);assert.equal(shorter.wechatView.cards.length,2);assert.equal(shorter.wechatView.original,1);
});
test('翻页只滚动已核实主页，先保留新一页，遇到其他作者立即停止',async()=>{
 const {c}=setup();const record=await c.identify(source,{desktop:true});
 let pages=0;
 c.connection.windowHelper.nextProfile=async(n,i)=>{assert.equal(n,name);assert.equal(i,id);pages++;return {ok:true,status:'scrolled'};};
 c.connection.windowHelper.profile=async()=>({...native,creatorId:pages===1?id:'other@finder',cards:['封面 02:12 推荐 19 新作品',...native.cards]});
 await assert.rejects(c.readWechatView(record.id,{automatic:true,more:true}),/核对/);
 const result=await c.readWechatView(record.id,{more:true});
 assert.equal(pages,2);assert.equal(result.wechatView.cards.length,3);assert.equal(result.wechatView.creatorId,id);
 assert.equal(result.wechatView.original,2);assert.equal(result.wechatView.positions[0],2);
 assert.match(result.viewNote,/不同/);assert.equal(c.last().wechatView.cards.length,3);
});
test('取消翻页不读取新作者，不会抹掉上次主页',async()=>{
 const {c}=setup();const r=await c.identify(source,{desktop:true});
 c.connection.windowHelper.nextProfile=async()=>{c.cancel();return {ok:true,status:'scrolled'};};
 c.connection.windowHelper.profile=async()=>assert.fail('取消后不得继续读取窗口');
 await assert.rejects(c.readWechatView(r.id,{more:true}));assert.equal(c.last().wechatView.cards.length,2);
});
test('微信重开后首屏更短，同一条分享保留历史并支持滚过已保存页，换账号或主页不借用',async()=>{
 const raw={...native,cards:[...native.cards,'封面 01:02 推荐 5 上次保存的作品']};
 const {c,active}=setup(raw);
 const first=await c.identify(source,{desktop:true});
 raw.cards=[native.cards[0]];
 const again=await c.identify(source,{desktop:true});
 assert.equal(again.wechatView.cards.length,3);
 assert.match(again.creator.reason,/上次/);
 let n=0;
 c.connection.windowHelper.nextProfile=async()=>{
   n++;
   if(n<=3)raw.cards.push([native.cards[1],'封面 01:02 推荐 5 上次保存的作品','封面 10:20 推荐 11 新增一条作品'][n-1]);
   return n<=3?{ok:true,status:'scrolled'}:{ok:false,status:'changed'};
 };
 const updated=await c.readWechatView(again.id,{more:true});
 assert.equal(updated.wechatView.cards.length,4);assert.equal(updated.wechatView.original,1);
 assert.equal(updated.wechatView.links.length,1);assert.equal(first.wechatView.cards.length,3);
 raw.cards=[native.cards[0]];raw.creatorId='other@finder';
 assert.equal((await c.identify(source,{desktop:true})).wechatView.status,'candidate');
 raw.creatorId=id;active.id='B';
 assert.equal((await c.identify(source,{desktop:true})).wechatView.cards.length,0);
});
test('停止再次翻页保留第一张新页面和链接，释放操作锁',async()=>{
 const {c}=setup();const r=await c.identify(source,{desktop:true});let n=0;
 c.connection.windowHelper.nextProfile=async()=>{if(++n===2)c.cancel();return {ok:true,status:'scrolled'};};
 c.connection.windowHelper.profile=async()=>({...native,cards:[...native.cards,'封面 04:52 推荐 2 最新一条文章配套作品']});
 await assert.rejects(c.readWechatView(r.id,{more:true}));
 assert.equal(c.last().wechatView.cards.length,3);
 assert.equal(c.last().wechatView.original,1);assert.equal(c.progress(),null);
});
test('补充链接只保留真正匹配的条目，不接受不同账号、伪造域名和替换过的源',async()=>{
 const {c}=setup();const r=await c.identify(source,{desktop:true});
 const share=n=>'https://weixin.qq.com/sph/other'+n;
 const bad=['https://weixin.qq.com.evil/sph/bar','https://weixin.qq.com/sph/../private','https://example.org','https://user@weixin.qq.com/sph/x','http://weixin.qq.com/sph/test',Array.from({length:31},(_,i)=>share(i)).join(' ')];
 for(const shares of bad)await assert.rejects(c.readWechatView(r.id,{shares}),/分享链接/);
 c.engine.parse=async(url,options)=>{
   assert.equal(options.allowCollector,false);
   if(url===share(3))throw Error('模拟失效');
   return {items:[{...seeded,title:'前面还有一个视频',key:'second',url:url===share(2)?share(1):url,creatorId:url===share(0)?'other@finder':id}]};
 };
 const view=(await c.readWechatView(r.id,{shares:[share(0),share(2),share(3),share(1),source].join('\n')})).wechatView;
 assert.deepEqual(view.links.map(i=>i.url),[source,share(1)]);assert.deepEqual(view.positions,[1,0]);
 assert.equal((await c.readWechatView(r.id)).wechatView.links.length,2);
});
test('完整连接失败或返回其他作者后保留原有作品。仅核对通过后才进入原采集流程',async()=>{
 const {c}=setup();const r=await c.identify(source,{desktop:true});
 // 经典采集接口已经就绪时，仍能主动切换完整连接。
 c.connection.online=async()=>true;
 c.connection.adapterReady=async()=>true;
 c.wechatCreators.identifyProfile=async()=>{throw Error('暂未连接')};
 await assert.rejects(c.readWechatView(r.id,{connect:true}),/暂未连接/);
 c.wechatCreators.identifyProfile=async()=>({id:'other@finder',platform:'视频号',supported:true});
 await assert.rejects(c.readWechatView(r.id,{connect:true}),/不同/);
 assert.equal(c.last().wechatView.cards.length,2);
 c.wechatCreators.identifyProfile=async profile=>({...profile,name,identityStatus:'confirmed',supported:true,adapter:'wechat-collector'});
 const full=await c.readWechatView(r.id,{connect:true});assert.equal(full.creator.id,id);assert.equal(full.creator.supported,true);
 await assert.rejects(c.readWechatView(r.id,{more:true}),/请重新/);
 const restored=await c.readWechatView(r.id,{restore:true});
 assert.equal(restored.wechatView.cards.length,2);assert.deepEqual(restored.creator,r.creator);
 assert.equal(restored.status,'wechat-preview');assert.equal(restored.creator.identityStatus,'pending');
 c.store.put('creator',r.id,{...full,items:[{key:'downloadable'}]});
 await assert.rejects(c.readWechatView(r.id,{restore:true}),/保留|重新/);
 assert.equal(c.last().items.length,1);
});
