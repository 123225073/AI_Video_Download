import test from 'node:test';
import assert from 'node:assert/strict';
import {createWechatChecks,diagnoseProfile} from '../electron/wechat-compatibility.js';
import {WeChatWindowHelper,copyFailure} from '../electron/wechat-window-helper.js';
const name='公开案例';
const card='封面 00:11 推荐 33 一条可核对的公开作品';
const record={id:'a',creator:{name,platform:'视频号'},wechatSeed:{author:name,title:'一条可核对的公开作品',platform:'视频号',key:'1'},wechatView:{cards:[],creatorId:'a@finder'}};
const raw={ok:true,matched:1,status:'profile',action:'profile',name,creatorId:'a@finder',cards:[card],pageKind:'profile',clientVersion:'4.2.1.23',secret:'PRIVATE'};
function fixture(profile,limit){
 const writes=[],store={get:(kind,id)=>kind==='meta'?writes.at(-1):id==='a'?record:id==='b'?{...record,id:'b'}:null,
 put:(k,i,v)=>{assert.equal(k,'meta');assert.equal(i,'wechat-client-version');writes.push(v);}};
 const checks=createWechatChecks(store,()=>({profile}),{limit});
 return {checks,writes};
}
test('只读检测只报告兼容性，跨版本复查，不输出主页内容或身份',async()=>{
 let v=raw.clientVersion,calls=0;
 const {checks,writes}=fixture(async()=>{calls++;return {...raw,clientVersion:v};});
 const [a,b]=await Promise.all([checks.check('a'),checks.check('a')]);
 assert.equal(calls,1);assert.deepEqual(a,b);assert.equal(a.count,1);assert.equal(a.status,'profile');
 assert.equal(a.updated,false);assert.doesNotMatch(JSON.stringify(a),/PRIVATE|@finder|公开案例|可核对的公开作品/);
 v='4.3.0.1';assert.equal((await checks.check('a')).updated,true);
 await checks.check('a');assert.equal(writes.length,2);
 v='bad';assert.equal((await checks.check('a')).version,undefined);assert.equal(writes.length,2);
 assert.throws(()=>checks.check('no-record'));
});
test('切换博主、退出和超时不会让迟到结果写回或占住页面',async()=>{
 let calls=0;
 const {checks,writes}=fixture(async()=>++calls===2?raw:new Promise(()=>{}),25);
 const old=checks.check('a'),fresh=checks.check('b');
 assert.equal((await fresh).status,'profile');assert.equal((await old).status,'timeout');
 assert.equal((await checks.check('a')).status,'timeout');
 const last=checks.check('a');checks.close();await last;
 assert.equal(writes.length,1);assert.throws(()=>checks.check('a'));
});
test('常用入口独立诊断，同名异账号不返回可用数量',()=>{
 for(const [status,pageKind,expected] of [['feed','player','feed'],['feed','preview','preview'],['liteapp','home','home'],['minimized',null,'minimized'],['unsupported-document-owner',null,'unsupported-document-owner'],['timeout',null,'timeout']]){
   const d=diagnoseProfile({ok:true,matched:0,status,pageKind},record);
   assert.equal(d.status,expected);assert.ok(d.message);assert.equal(d.count,undefined);
 }
 assert.equal(diagnoseProfile({...raw,creatorId:'second@finder'},record).status,'mismatch');
});
test('原生版本和页面类型限于白名单，复制失败只公开对应的修复动作',async()=>{
 let value=raw;
 const h=new WeChatWindowHelper('offline',{platform:'win32',exists:()=>true,execute:(_,a,o,done)=>done(null,JSON.stringify(value))});
 assert.equal((await h.profile(name)).clientVersion,'4.2.1.23');
 value={...raw,clientVersion:'4.2.3.4 PRIVATE',pageKind:'PRIVATE'};
 const out=await h.profile(name);assert.doesNotMatch(JSON.stringify(out),/PRIVATE/);
 for(const [stage,part] of [['card','更新清单'],['new-tab','标签'],['verify-title','标题'],['menu','补充'],['no-link','剪贴板']])assert.match(copyFailure({stage}),new RegExp(part));
 assert.doesNotMatch(copyFailure({stage:'PRIVATE'}),/PRIVATE/);
});
