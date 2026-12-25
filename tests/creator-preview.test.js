import test from 'node:test';
import assert from 'node:assert/strict';
import { profileView } from '../electron/wechat-profile.js';
import { Creators } from '../electron/creators.js';
import { profileMedia } from '../src/wechatProfileMedia.js';

const author = '示例', creatorId = 'test@finder';
const raw = {ok:true, name:author, creatorId, cards:[], matched:1, status:'profile'};
test('未就绪、未匹配和待确认的微信主页都可以直接显示', () => {
  for (const input of [null, {status:'ambiguous'}, raw, {...raw,name:'其他'}, {...raw,cards:['封面 00:12 示例']}]) {
    const view = profileView(input,{author});
    assert.deepEqual([view.cards,view.links,view.positions],[[],[],[]],view.status);
  }
});
test('恢复旧版等待记录不会改写原始清单，也不会错误匹配链接', () => {
  const record = {id:'c',creator:{platform:'视频号'},items:[],status:'wechat-preview',
    wechatView:{status:'waiting',cards:[],links:[],original:-1}};
  const store = {get:(type,key)=>type==='meta'?{id:'c'}:key==='c'?record:null};
  const c = new Creators(store,{});
  assert.deepEqual(c.last().wechatView.positions,[]);
  assert.equal('positions' in record.wechatView,false);
  const link={key:'a',url:'https://weixin.qq.com/sph/test'};
  const view={creatorId,status:'matched',name:author,cards:[{title:'作品',duration:12}],links:[link]};
  record.wechatView=view;
  assert.equal(profileMedia(view,'account').size,0);
  assert.deepEqual(c.last().wechatView.links,[]);
  view.links=[link,link,link,link];
  view.positions=[-1,0,0,1];
  assert.deepEqual(c.last().wechatView.positions,[0]);
  assert.deepEqual(c.last().wechatView.links,[link]);
});
