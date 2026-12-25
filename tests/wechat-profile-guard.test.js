import test from 'node:test';
import assert from 'node:assert/strict';
import {Creators} from '../electron/creators.js';
import {diagnoseProfile} from '../electron/wechat-compatibility.js';
import {profileView} from '../electron/wechat-profile.js';
import {enqueueInChunks} from '../src/batch.js';

function fixture(accountId='active') {
  const name='合成案例',creatorId='synthetic@finder';
  const link=i=>({platform:'视频号',key:'synthetic-'+i,url:'https://weixin.qq.com/sph/TEST_'+i,
    title:'合成示例作品第'+i+'集',author:name,duration:12,accountId});
  const page=ids=>({ok:true,matched:1,status:'profile',name,creatorId,
    cards:ids.map(i=>'封面 00:12 推荐 3 '+link(i).title)});
  const seed=link(1),view=profileView(page([1,2]),seed);
  view.positions.push(1);view.links.push(link(2));
  const record={id:'synthetic',creator:{name,platform:'视频号',accountId,supported:false},wechatSeed:seed,wechatView:view};
  const account={id:accountId};
  const svc=new Creators({get:(_,id)=>id===record.id?record:null},{accounts:{active:()=>account.id?account:null}});
  return {page,link,svc,record,account,selection:{id:record.id,creatorId}};
}

test('兼容检测单独报告当前加载数和可合并数，短页不误报历史数量',()=>{
  const {record,page}=fixture();
  const short=diagnoseProfile(page([2]),record);
  assert.equal(short.count,1);
  assert.equal(short.mergedCount,2);
  assert.match(short.message,/已加载 1 条/);
  const changed=diagnoseProfile(page([3]),record);
  assert.equal(changed.count,1);
  assert.equal(changed.mergedCount,3);
  const other=diagnoseProfile({...page([3]),creatorId:'other@finder'},record);
  assert.equal(other.status,'mismatch');
  assert.equal(other.mergedCount,undefined);
});

test('加入下载只用已保存链接，跨账号、跨主页和失效记录整批拒绝',()=>{
  const {selection,svc,link,record,account}=fixture();
  const submit=(items,choice=selection)=>svc.wechatDownloads(choice,items);
  assert.deepEqual(submit([{...link(2),title:'被替换的标题'},link(1)]),[link(2),link(1)]);
  assert.throws(()=>submit([link(1)],{...selection,id:'removed'}),/清单/);
  assert.throws(()=>submit([link(1)],{...selection,creatorId:'other@finder'}),/清单/);
  assert.throws(()=>submit([link(1),{...link(2),url:link(1).url}]),/所选链接/);
  account.id='other';
  assert.throws(()=>submit([link(1)]),/账号发生变化/);
  account.id='active';
  record.wechatView.links[1].accountId='other';
  assert.throws(()=>submit([link(1),link(2)]),/所选链接/);
  record.wechatView.links[1]=link(2);
  record.wechatView.positions.reverse();
  assert.throws(()=>submit([link(1)]),/所选链接/);
});

test('分享未在首屏时，明确确认微信主页后允许已验证的无账号样例链接入队',()=>{
  const {selection,svc,link,record,page}=fixture(null);
  const candidate=profileView(page([2,3]),record.wechatSeed);
  record.wechatView=candidate;
  assert.throws(()=>svc.wechatDownloads(selection,[link(2)]),/清单/);
  record.wechatView=profileView(page([2,3]),record.wechatSeed,candidate,true);
  record.wechatView.links=[link(2),link(3)];
  record.wechatView.positions=[0,1];
  assert.deepEqual(svc.wechatDownloads(selection,[link(2),link(3)]),[link(2),link(3)]);
});

test('每一批重新核对当前账号，切换后停止后续提交',async()=>{
  const {selection,svc,link,account}=fixture();
  const batches=[];
  const result=await enqueueInChunks(async(method,items,options)=>{
    assert.equal(method,'enqueue');
    const saved=svc.wechatDownloads(options.wechatProfile,items);
    batches.push(saved.length);
    account.id='other';
    return {added:saved.map(i=>i.key),skipped:[]};
  },Array.from({length:201},()=>link(1)),{wechatProfile:selection});
  assert.deepEqual(batches,[200]);
  assert.match(result.error,/账号发生变化/);
});
