import test from 'node:test';
import assert from 'node:assert/strict';
import { profileMedia } from '../src/wechatProfileMedia.js';

const card={title:'这里有一条测试作品',duration:49};
const view={name:'博主甲',status:'matched',creatorId:'author@finder',cards:[card],positions:[],links:[]};
const video={...card,platform:'视频号',exists:true,author:'博主甲',accountId:'A',id:'one',key:'one',
  url:'https://weixin.qq.com/sph/ABC',duration:49.97,filePath:'PRIVATE',agentSession:{private:true}};

test('同一账号本地已下载作品只返回定位所需标识和公开地址，不复制路径和会话',()=>{
 const m=profileMedia(view,'A',[video]);
 assert.deepEqual([...m],[[0,{id:video.id,url:video.url}]]);
 assert.equal(profileMedia({...view,status:'verified'},'A',[{...video,creatorId:view.creatorId}]).size,1);
});
test('已明确确认的主页只用该行链接或同一作者 ID 匹配本地作品',()=>{
 const selected={...view,status:'selected',selected:true,confirmedProfileId:view.creatorId};
 assert.equal(profileMedia(selected,'A',[video]).size,0);
 assert.equal(profileMedia(selected,'A',[{...video,creatorId:view.creatorId}]).size,1);
 assert.equal(profileMedia({...selected,positions:[0],links:[{key:video.key,url:video.url}]},'A',[video]).size,1);
 assert.equal(profileMedia({...selected,confirmedProfileId:'other@finder'},'A',[video]).size,0);
});
test('不把账号切换、失效文件、重复、其他平台、同名未确认、时长不符和非分享地址标为本地作品',()=>{
 for(const patch of [{exists:false},{accountId:'B'},{id:'another'},{platform:'抖音'},{author:'其他作者'},
    {creatorId:'different@finder'},{duration:52},{duration:null},{duration:NaN},{title:'不相关'},
    {url:'https://weixin.qq.com.evil/sph/abc'},{url:'https://weixin.qq.com/sph/a?token=test'}]){
   assert.equal(profileMedia(view,'A',[{...video,...patch}]).size,0);
 }
 for(const status of ['candidate','selected','unavailable'])assert.equal(profileMedia({...view,status},'A',[video]).size,0);
 assert.equal(profileMedia({...view,cards:[card,card]},'A',[video]).size,0);
 assert.equal(profileMedia(view,'A',[video,{...video,key:'two',id:'two'}]).size,0);
 assert.equal(profileMedia(view,null,[{...video,accountId:null}]).size,0);
 const withLink={...view,positions:[0],links:[{key:'original',url:'https://weixin.qq.com/sph/Original'}]};
 assert.equal(profileMedia(withLink,'A',[video]).size,0);
 assert.equal(profileMedia(withLink,'A',[{...video,url:withLink.links[0].url}]).size,1);
});
