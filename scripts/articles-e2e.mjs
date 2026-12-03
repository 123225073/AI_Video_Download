import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {_electron as electron} from 'playwright';
import {reloadTestRenderer} from './test-renderer.mjs';

const output=path.resolve('output/articles-e2e-'+Date.now());fs.mkdirSync(output,{recursive:true});
const webpFile=path.join(output,'fixture.webp');execFileSync(path.resolve('bin/ffmpeg/ffmpeg.exe'),['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=16x16','-frames:v','1',webpFile]);
const videoFile=path.join(output,'fixture.mp4');
execFileSync(path.resolve('bin/ffmpeg/ffmpeg.exe'),['-hide_banner','-loglevel','error','-f','lavfi','-i','color=blue:s=64x64:d=1','-c:v','libx264','-pix_fmt','yuv420p',videoFile]);
const video=fs.readFileSync(videoFile).toString('base64');
const webp=fs.readFileSync(webpFile).toString('base64'),gif='R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const env={...process.env,FENGSHA_TEST_MODE:'1',FENGSHA_TEST_DATA:path.join(output,'profile')};delete env.ELECTRON_RUN_AS_NODE;
const errors=[],result={kind:'isolated HTTPS fixtures, not live platform acceptance',output};let app;
try{
  app=await electron.launch({executablePath:createRequire(import.meta.url)('electron'),args:[path.resolve('.')],env,timeout:45000});await reloadTestRenderer(app);const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
  await app.evaluate(({session,nativeImage},{webp,gif,video})=>{
    const png=nativeImage.createFromBitmap(Buffer.alloc(16,255),{width:2,height:2}).toPNG();session.defaultSession.protocol.handle('https',()=>new Response(png,{headers:{'content-type':'image/png'}}));
    const imageId='abcdefabcdefabcdefabcdef',videoId='111111111111111111111111';
    const card=id=>`<section class="note-item"><a href="/explore/${id}?xsec_token=fixture"><span class="title">${id===imageId?'图文笔记':'视频笔记'}</span></a>${id===videoId?'<i class="video-icon"></i>':''}</section>`;
    for(const name of ['persist:fengsha-articles','fengsha-content-小红书','fengsha-creator-guest-小红书'])session.fromPartition(name).protocol.handle('https',request=>{
      const u=new URL(request.url);if(u.pathname==='/fixture.mp4')return new Response(Buffer.from(video,'base64'),{headers:{'content-type':'video/mp4'}});if(u.pathname==='/fixture.gif'||u.pathname==='/fixture.webp')return new Response(Buffer.from(u.pathname.endsWith('gif')?gif:webp,'base64'));
      if(u.hostname==='mmbiz.qpic.cn'||u.hostname==='sns-webpic.xhscdn.com')return new Response(png,{headers:{'content-type':'image/png'}});
      if(u.hostname==='mp.weixin.qq.com'&&u.pathname==='/')return new Response('',{status:302,headers:{location:'https://mp.weixin.qq.com/cgi-bin/home?token=123456'}});
      if(u.pathname==='/cgi-bin/searchbiz')return new Response(JSON.stringify({base_resp:{ret:0},list:[{nickname:'测试公众号',fakeid:'fixturebiz'}]}),{headers:{'content-type':'application/json'}});
      if(u.pathname==='/cgi-bin/appmsgpublish')return new Response(JSON.stringify({base_resp:{ret:0},app_msg_cnt:1,app_msg_list:[{title:'公众号样本',link:'https://mp.weixin.qq.com/s/fixture-one'}]}),{headers:{'content-type':'application/json'}});
      let body;
      if(u.hostname==='weixin.sogou.com')body='<ul class="news-list"><li><h3><a href="https://mp.weixin.qq.com/s/fixture-one">公众号样本</a></h3><span class="all-time-y2">测试公众号</span><span class="s2">2026-10-24</span></li><li><h3><a href="https://mp.weixin.qq.com/s/fixture-two">另一篇文章</a></h3><span class="all-time-y2">其他公众号</span></li></ul>';
      else if(u.pathname==='/s/unavailable')body='<h1>文章已删除</h1>';
      else if(u.pathname==='/mp/appmsgalbum')body='<li data-link="http://mp.weixin.qq.com/s/fixture-one" data-title="合集文章">1.  合集文章 2026年10月24日</li><p>没有更多了</p>';
      else if(u.hostname==='mp.weixin.qq.com')body='<script>window.biz="fixturebiz";window.mid="1";window.idx="1";</script><h1 id="activity-name">公众号样本 &lt;安全&gt;</h1><span id="js_name">测试公众号</span><span id="publish_time">2026-10-24</span><div id="js_content"><p>第一段 <b>保留文字</b></p><section style="width:24px;background-color:#00bfff;background-image:url(https://mmbiz.qpic.cn/fixture.png)"><img style="width:100%" data-src="https://mmbiz.qpic.cn/fixture.png"></section><video src="https://mpvideo.qpic.cn/fixture.mp4" poster="https://mmbiz.qpic.cn/fixture.png"></video><p>第二段 <a href="https://mp.weixin.qq.com/s/fixture-two">资料名录</a> &lt;script&gt;不执行&lt;/script&gt;</p><script>window.articleFixture=1</script></div>';
      else if(u.pathname.includes('search_result'))body=`<div class="feeds-container">${card(imageId)}${card(videoId)}<p class="no-more">没有更多了</p></div>`;
      else if(u.pathname.includes('/user/profile/'))body=`<div class="user-page"><span class="user-name">图文作者</span><div class="feeds-container">${card(imageId)}${card(videoId)}<p>没有更多了</p></div></div>`;
      else body='<div class="note-container"><h1 id="detail-title">图文笔记</h1><div id="detail-desc">完整图文正文。</div><div class="swiper-slide"><img src="https://sns-webpic.xhscdn.com/fixture.png"></div></div>';
      return new Response('<meta charset="utf-8">'+body,{headers:{'content-type':'text/html; charset=utf-8'}});
    });
    const t=globalThis.fengshaTest;t.store.put('task','unchanged-video',{id:'unchanged-video',title:'原视频任务',status:'completed',progress:{}});t.store.put('media','unchanged-media',{id:'unchanged-media',title:'原视频资料',filePath:'G:/fixture-video.mp4'});t.store.flush();
  },{webp,gif,video});
  result.gifWebpValidation=await app.evaluate(async()=>{const r=globalThis.fengshaTest.articles.reader,signal=new AbortController().signal;const gif=await r.image('https://mmbiz.qpic.cn/fixture.gif',signal),webp=await r.image('https://mmbiz.qpic.cn/fixture.webp',signal);return gif.ext==='gif'&&webp.ext==='webp';});assert.equal(result.gifWebpValidation,true);
  result.articleBrowserIsolated=await app.evaluate(async()=>{const t=globalThis.fengshaTest,original=t.accounts.externalBrowser;let closed=0;const owned={close:async()=>closed++},reader=new t.articles.reader.constructor(t.accounts,{externalBrowser:owned});const isolated=reader.accounts!==t.accounts&&reader.detail.accounts.externalBrowser===owned&&t.accounts.externalBrowser===original;await reader.shutdown();return isolated&&closed===1;});assert.equal(result.articleBrowserIsolated,true);
  const baseline=await app.evaluate(()=>JSON.stringify({tasks:globalThis.fengshaTest.store.list('task'),media:globalThis.fengshaTest.store.list('media'),accounts:globalThis.fengshaTest.store.list('account')}));
  await page.getByRole('button',{name:'文章中心',exact:true}).click();await page.getByLabel('文章采集输入').fill('https://mp.weixin.qq.com/s/fixture-one');assert.equal(await page.getByRole('button',{name:'粘贴',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'采集并保存文章',exact:true}).count(),0);await page.getByRole('button',{name:'识别文章链接',exact:true}).click();await page.getByRole('button',{name:'保存所选 (1)',exact:true}).waitFor();assert.equal(await app.evaluate(()=>globalThis.fengshaTest.articles.view().library.length),0);const meta=await app.evaluate(()=>globalThis.fengshaTest.articles.view().discovery.items[0]);assert.match(meta.title,/公众号样本/);assert.equal(meta.author,'测试公众号');assert.equal(meta.publishedAt,'2026-10-24');assert.ok(meta.thumbnail);await page.waitForFunction(()=>document.querySelector('img[alt="文章封面"]')?.naturalWidth>0);assert.equal(meta.blocks,undefined);assert.equal(meta.text,undefined);await page.getByRole('button',{name:'保存所选 (1)',exact:true}).click();await page.getByText('已保存',{exact:true}).waitFor({timeout:30000});
  let library=await app.evaluate(()=>globalThis.fengshaTest.articles.view().library);assert.equal(library.length,1);assert.equal(library[0].savedImages,1);const html=fs.readFileSync(path.join(library[0].directory,'article.html'),'utf8');assert.doesNotMatch(html,/<script>/);assert.ok(html.indexOf('第一段')<html.indexOf('<img'));assert.ok(html.indexOf('<img')<html.indexOf('第二段'));result.wechatLinkAndOrderedExport=true;result.metadataBeforeSave=true;await page.getByRole('button',{name:'识别文章链接',exact:true}).click();await page.getByRole('button',{name:'保存所选 (1)',exact:true}).waitFor();result.identifyAutoSelects=true;
  await page.getByRole('button',{name:'作者批量',exact:true}).click();assert.equal(await page.getByRole('heading',{name:/本次文章清单/}).count(),0);result.oldListHiddenOnModeChange=true;
  await page.getByRole('button',{name:/文章库 \(1\)/}).click();await page.getByLabel('搜索本地文章').fill('公众号');await page.getByRole('button',{name:'查看正文',exact:true}).click();const reader=app.windows().find(w=>w.url().endsWith('article.html'))||await app.waitForEvent('window',{predicate:w=>w!==page});
  await reader.waitForURL('**/article.html');
  assert.match(await reader.locator('article').innerText(),/第一段 保留文字/);
  await reader.waitForFunction(()=>document.querySelector('article img')?.naturalWidth>0 && document.querySelector('video')?.readyState>=1);
  assert.equal(await reader.locator('article img').evaluate(el=>Math.round(el.getBoundingClientRect().width)),24);
  assert.match(await reader.locator('[data-local-bg]').evaluate(el=>getComputedStyle(el).backgroundImage),/images\/001.png/);
  assert.equal(await reader.getByRole('link',{name:'资料名录'}).getAttribute('href'),'https://mp.weixin.qq.com/s/fixture-two');
  assert.equal(await reader.locator('video').evaluate(el=>el.duration),1);
  await reader.locator('video').evaluate(async el=>{el.muted=true;await el.play();el.currentTime=.5;});
  assert.equal(await reader.locator('video').evaluate(el=>el.currentSrc.startsWith('file:')),true);
  await reader.close();result.libraryPreview=true;
  const cases=[{mode:'search',platform:'公众号',input:'测试公众号'},{mode:'author',platform:'公众号',input:'测试公众号'},{mode:'author',platform:'公众号',input:'https://mp.weixin.qq.com/s/fixture-one'},{mode:'author',platform:'公众号',input:'https://mp.weixin.qq.com/mp/appmsgalbum?__biz=test&album_id=1'},{mode:'search',platform:'小红书',input:'图文'},{mode:'author',platform:'小红书',input:'https://www.xiaohongshu.com/user/profile/222222222222222222222222'}];
  for(const request of cases){const state=await app.evaluate(async(_e,request)=>globalThis.fengshaTest.articles.start({...request,limit:10}),request);assert.equal(state.discovery.status,'ready',JSON.stringify(state.discovery));assert.equal(state.discovery.items.length,request.platform==='公众号'&&request.mode==='search'?2:1,JSON.stringify(state.discovery));assert.doesNotMatch(state.discovery.items[0].title,/视频笔记/);}
  result.allDiscoveryModes=true;
  await app.evaluate(async()=>{const a=globalThis.fengshaTest.articles;await a.collect(a.view().discovery.items.map(x=>x.id));});library=await app.evaluate(()=>globalThis.fengshaTest.articles.view().library);assert.equal(library.length,2);assert.equal(library[0].savedImages,1);result.xhsTextAndImage=true;
  result.paginationPreservesRemainder=await app.evaluate(async()=>{const a=globalThis.fengshaTest.articles;await a.start({mode:'search',platform:'公众号',input:'测试',limit:1});const first=a.view().discovery.items.length;await a.more();return first===1&&a.view().discovery.items.length===2&&a.view().discovery.complete;});assert.equal(result.paginationPreservesRemainder,true);
  await app.evaluate(async()=>{const a=globalThis.fengshaTest.articles;await a.start({mode:'links',input:'https://mp.weixin.qq.com/s/unavailable'});await a.collect(a.view().discovery.items.map(i=>i.id));});assert.equal(await app.evaluate(()=>globalThis.fengshaTest.articles.view().discovery.items[0].status),'failed');assert.equal(await app.evaluate(()=>globalThis.fengshaTest.articles.view().library.length),2);result.deletedPageNotArchived=true;
  assert.equal(await app.evaluate(()=>JSON.stringify({tasks:globalThis.fengshaTest.store.list('task'),media:globalThis.fengshaTest.store.list('media'),accounts:globalThis.fengshaTest.store.list('account')})),baseline);result.videoRecordsUnchanged=true;
  await app.evaluate(()=>globalThis.fengshaTest.win.setSize(1180,820));await page.getByRole('button',{name:/文章库 \(2\)/}).click();await page.getByLabel('搜索本地文章').fill('');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[]);result.noRendererErrors=true;
  await app.evaluate(async()=>{const t=globalThis.fengshaTest;await t.articles.close();const restored=new t.articles.constructor({store:t.articleStore,reader:t.articles.reader,directory:t.articles.directory});if(restored.view().library.length!==2)throw Error('Article library not restored');await restored.close();});result.restartRecords=true;
  await app.close();app=null;const damaged=path.join(output,'damaged-profile');fs.mkdirSync(path.join(damaged,'文章中心'),{recursive:true});fs.writeFileSync(path.join(damaged,'文章中心','library.sqlite'),'deliberately invalid article fixture');
  app=await electron.launch({executablePath:createRequire(import.meta.url)('electron'),args:[path.resolve('.')],env:{...env,FENGSHA_TEST_DATA:damaged},timeout:45000});await reloadTestRenderer(app);const healthyPage=await app.firstWindow();await healthyPage.getByRole('heading',{name:'链接下载',exact:true}).waitFor();assert.match(await app.evaluate(()=>globalThis.fengshaTest.snapshot().articles.unavailable),/文章资料库未能打开/);result.articleFailureDoesNotBlockVideoStartup=true;result.ok=true;
}finally{if(app)await app.close();result.errors=errors;fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));}
