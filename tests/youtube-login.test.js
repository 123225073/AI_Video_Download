import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import {EventEmitter} from 'node:events';
import {chromium} from 'playwright';
import {existsSync} from 'node:fs';
import {externalLoginState} from '../electron/external-login.js';
import {YouTubeLogin, youtubeHome} from '../electron/youtube-login.js';
import {classifyError} from '../electron/core.js';
import {ManagedBrowser} from '../electron/managed-browser.js';

async function fixture(t) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'fengsha-youtube-test-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const log=[],children=[],browsers=[];
  const service=new YouTubeLogin({
    directory,wait:async()=>{},
    launch(exe,args,options){
      log.push({exe,args,options});
      const child=new EventEmitter();
      children.push(child);
      queueMicrotask(()=>child.emit('spawn'));
      return child;
    },
    createBrowser(folder,kind,headless){
      if(headless)return browsers.at(-1);
      const selected={executable:kind+'.exe',profile:path.join(folder,kind),kind,name:kind};
      const browser={
        tabs:new Map(),managed:{selection:async()=>selected,inspect:async()=>null},
        open:async(url,options)=>{
          log.push({url,options});
          return {
            currentURL:async()=>browser.current||url,
            evaluate:async expression=>{
              log.push('evaluated');
              assert.doesNotMatch(expression,/document\.cookie|Storage|password|fetch\(/);
              return {authenticated:browser.loggedIn,guest:!browser.loggedIn};
            },
            close:async()=>log.push('closed')
          };
        },
        close:async()=>{}
      };
      browsers.push(browser);
      return browser;
    }
  });
  return {service,log,children,browsers,directory};
}

test('独立原生登录不携带调试、证书、代理或自动化选项，关闭前不会探测页面',async t=>{
  const {service,log,children,directory,browsers}=await fixture(t);
  await service.open('../account','edge');
  assert.equal(log.length,1);
  const {exe,args,options}=log[0];
  assert.equal(exe,'edge.exe');
  assert.equal(args.at(-1),'https://www.youtube.com/');
  assert.equal(options.windowsHide,false);
  assert.doesNotMatch(args.join(' '),/debug|automation|password|proxy|certificat|web-security|sandbox|user-agent|headless|cookie/i);
  assert.ok(args[0].startsWith('--user-data-dir='+directory+path.sep));
  assert.equal(args[0].includes('..'),false);
  await assert.rejects(service.verify('../account','edge'),/关闭/);
  await assert.rejects(service.open('../account','edge'),/已打开/);
  assert.equal(log.length,1);
  children[0].emit('exit',0);
  assert.equal(await service.verify('../account','edge'),false);
  assert.equal(log[1].options.hidden,true);assert.equal(log[1].options.inspectOnly,true);
  assert.equal(log.at(-1),'closed');
  browsers[0].loggedIn=true;
  assert.equal(await service.verify('../account','edge'),true);
  assert.notEqual(service.browser('../account','edge'),service.browser('second','edge'));
  assert.notEqual(service.browser('../account','edge'),service.browser('../account','chrome'));
  await assert.rejects(service.open('third','arbitrary.exe'),/请选择/);
});

test('认证页、外站和伪造的域名都不能执行页面检测',async t=>{
  const {service,log,browsers}=await fixture(t);
  for(const url of ['https://accounts.google.com/v3/signin/rejected','https://www.youtube.com/signin','https://evil@www.youtube.com/','https://www.youtube.com.test','http://www.youtube.com/','invalid']){
    assert.equal(youtubeHome(url),false);
  }
  assert.equal(youtubeHome('https://www.youtube.com/?hl=zh'),true);
  service.browser('yt','chrome');
  browsers[0].current='https://accounts.google.com/v3/signin/rejected';
  assert.equal(await service.verify('yt','chrome'),false);
  assert.equal(log.includes('evaluated'),false);
  assert.equal(log.at(-1),'closed');
});

test('Edge 切换进程或软件重启后，浏览器仍占用资料时禁止检测和重复打开',async t=>{
  const {service,children,log}=await fixture(t);
  await service.open('yt','edge');
  const selected=await service.profile('yt','edge').browser.managed.selection();
  const lock=path.join(selected.profile,'lockfile');
  await fs.writeFile(lock,'synthetic fixture');
  children[0].emit('exit',0);
  await assert.rejects(service.verify('yt','edge'),/仍在使用/);
  await assert.rejects(service.open('yt','edge'),/仍在使用/);
  assert.equal(await fs.readFile(lock,'utf8'),'synthetic fixture');
  assert.equal(log.length,1);
});

test('账号有未关页面或浏览器身份不匹配时不退出也不启动新实例',async t=>{
  const {service,log}=await fixture(t);
  const browser=service.browser('yt','chrome');
  browser.tabs.set(1,{});
  await assert.rejects(service.open('yt','chrome'),/完成该账号/);
  browser.tabs.clear();
  browser.managed.inspect=async()=>({socketURL:'ws://127.0.0.1:1/test'});
  browser.connection={connected:true,socket:{url:'ws://127.0.0.1:1/other'},send:async method=>{log.push(method);return {targetInfos:[{type:'page'}]};}};
  await assert.rejects(service.open('yt','chrome'),/完成该账号/);assert.deepEqual(log,[]);
  browser.connection.socket.url='ws://127.0.0.1:1/test';
  await assert.rejects(service.open('yt','chrome'),/完成该账号/);
  assert.deepEqual(log,['Target.getTargets']);
});

test('选择浏览器后即使另一浏览器已有资料，也只允许所选浏览器，安装缺失时不替换身份',async()=>{
  const directory=path.resolve('synthetic');
  const candidates=['chrome','edge'].map(kind=>({kind,executable:path.resolve(kind+'.exe')}));
  const options={directory,candidates,family:'edge',exists:async()=>true};
  assert.equal((await new ManagedBrowser(options).selection()).kind,'edge');
  assert.equal(await new ManagedBrowser({...options,candidates:candidates.slice(0,1)}).selection(),null);
});

test('YouTube 下载人机验证单独提示且不自动重试',()=>{
  const e=classifyError('ERROR: [youtube] abcdef: Sign in to confirm you’re not a bot.');
  assert.equal(e.category,'verification');assert.equal(e.retryable,false);
  assert.match(e.message,/单独验证/);
  assert.equal(classifyError('ERROR: [youtube] abcdef: Private video').category,'restricted');
});

test('离线页面仅确认 YouTube 首页可见的账号头像，登录按钮优先于占位头像',async t=>{
  const browser=await chromium.launch({headless:true,...(existsSync(chromium.executablePath())?{}:{channel:'chrome'})});
  t.after(()=>browser.close());
  const context=await browser.newContext({offline:true,serviceWorkers:'block'});
  await context.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div id="end"><button id="avatar-btn" hidden>Fixture</button></div>'}));
  const page=await context.newPage();
  await page.goto('https://www.youtube.com/');
  const check=()=>page.evaluate(externalLoginState,'YouTube');
  assert.equal((await check()).authenticated,false);
  await page.evaluate(()=>document.querySelector('button').hidden=false);
  assert.equal((await check()).authenticated,true);
  await page.evaluate(()=>document.querySelector('#end').insertAdjacentHTML('beforeend','<a href="/signin">Sign in</a>'));
  assert.equal((await check()).authenticated,false);
  await page.goto('https://accounts.google.com/v3/signin/rejected');
  await page.evaluate(()=>document.querySelector('button').hidden=false);
  assert.equal((await check()).authenticated,false);
});
