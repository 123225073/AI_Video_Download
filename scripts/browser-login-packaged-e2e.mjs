import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {_electron as electron} from 'playwright';
import {Store} from '../electron/store.js';

const require=createRequire(import.meta.url);
const dev=process.argv[2]==='dev', native=process.argv.includes('--native');
const executablePath=dev?require('electron'):path.resolve(process.argv[2]);
const out=path.resolve('output','youtube-login-'+Date.now()), profile=path.join(out,'profile');
fs.mkdirSync(out,{recursive:true});
const store=await Store.open(profile,{});
store.put('account','fixture',{id:'fixture',platform:'YouTube',name:'视频工作室',status:'未登录',lastSync:null});
store.put('active-account','YouTube',{id:'fixture'});
store.close();
const env={...process.env};
delete env.ELECTRON_RUN_AS_NODE;
delete env.FENGSHA_TEST_MODE;
delete env.FENGSHA_TEST_DATA;
const result={out,native,cases:[],errors:[]};
let app;

// Only inspect process properties of this run's empty, isolated profile.
// Do not attach to the Google sign-in page, inspect credentials or send keys.
async function nativeWindow(kind,close=false){
  const script=[
    "$ErrorActionPreference='Stop'",
    "$name=if($env:TEST_KIND -eq 'edge'){'msedge.exe'}else{'chrome.exe'}",
    "$exe=@(Get-CimInstance Win32_Process -Filter (\"Name='\"+$name+\"'\") | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:TEST_PROFILE) -and $_.CommandLine.Contains('https://www.youtube.com/') -and $_.CommandLine -notmatch '--type=' })",
    "$exe=@($exe | Where-Object { $p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; $p -and $p.MainWindowHandle -and $p.MainWindowTitle -match '^YouTube - ' })",
    "if(!$exe.Count){'{}';exit}",
    "if($exe.Count -ne 1){throw 'Unexpected test browser count'}",
    "$item=Get-Process -Id $exe[0].ProcessId -ErrorAction SilentlyContinue",
    "if(!$item -or !$item.MainWindowHandle){'{}';exit}",
    "$ordinary=$exe[0].CommandLine -notmatch '--remote-debugging|--enable-automation|--headless|--no-sandbox|--disable-web-security|--ignore-certificate|--user-agent|--proxy-'",
    "$isHome=$item.MainWindowTitle -match '^YouTube - '",
    "$closed=if($env:TEST_CLOSE -eq 'yes' -and $isHome){$item.CloseMainWindow()}else{$false}",
    "[pscustomobject]@{ordinary=$ordinary;home=$isHome;closed=$closed} | ConvertTo-Json -Compress"
  ].join('\n');
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true,timeout:12000,env:{...env,TEST_PROFILE:path.join(profile,'youtube-browser')+path.sep,TEST_KIND:kind,TEST_CLOSE:close?'yes':'no'}
  });
  return JSON.parse(stdout.trim());
}

try {
  app=await electron.launch({executablePath,args:[...(dev?[path.resolve('.')]:[]),'--agent-data-dir',profile,...(native?[]:['--agent-background'])],env,timeout:45000});
  const page=await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror',e=>result.errors.push(e.message));
  await page.getByRole('heading',{name:'链接下载',exact:true}).waitFor();
  const snapshot=()=>page.evaluate(async()=>(await window.fengsha.snapshot()).value);
  assert.equal((await snapshot()).version,require('../package.json').version);
  assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1080,720));
  await page.locator('.sidebar').getByRole('button',{name:'账号管理',exact:true}).click();
  const row=page.locator('.account-row').filter({hasText:'视频工作室'});
  const button=name=>row.getByRole('button',{name,exact:true});
  await button('浏览器登录').waitFor();
  const r=await page.evaluate(()=>window.fengsha.externalBrowserStatus());
  assert.equal(r.ok,true);assert.equal(typeof r.value.available,'boolean');
  await page.locator('.account-tabs').getByRole('button',{name:/YouTube/}).click();
  await page.getByRole('region',{name:'YouTube 登录说明'}).waitFor();
  await page.locator('.youtube-login-notice summary').click();
  await page.locator('.youtube-login-notice details[open]').waitFor();
  assert.equal(await button('使用内置窗口登录（兼容）').count(),0);
  assert.equal((await snapshot()).accounts[0].lastSync,null);
  async function capture(name) {
    await wait(400);
    assert.ok(await page.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1));
    const image=await app.evaluate(async ({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).resize({width:1080}).toPNG().toString('base64'));
    fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(image,'base64'));
  }
  await capture('guide');
  result.cases.push('the dedicated guide and real account IPC leave the account unsigned');
  if(native){
    for(const kind of ['chrome','edge']){
      await button(kind==='chrome'?'浏览器登录':'换用 Edge').click();
      await button('检测登录').waitFor();
      assert.equal((await snapshot()).accounts[0].pendingYoutubeBrowser,kind);
      let status;
      for(let i=0;i<14;i++){
        status=await nativeWindow(kind);
        if(status.home)break;
        await wait(400);
      }
      assert.equal(status.home,true,kind+' homepage');
      assert.equal(status.ordinary,true);
      await button('检测登录').click();
      await row.getByRole('alert').filter({hasText:'关闭'}).waitFor({timeout:5500});
      assert.equal((await snapshot()).accounts[0].lastSync,null);
      await capture(kind+'-open');
      assert.equal((await nativeWindow(kind,true)).closed,true);
      // Edge may show its own shutdown dialog briefly after the first run.
      const loginRoot=path.join(profile,'youtube-browser');
      const locked=()=>fs.readdirSync(loginRoot).some(name=>fs.existsSync(path.join(loginRoot,name,kind,'lockfile')));
      for(let i=0;i<100&&locked();i++)await wait(250);
      assert.equal(locked(),false,kind+' window released its profile');
      await button('检测登录').click();
      await page.waitForFunction(()=>!document.querySelector('.youtube-login-actions .button')?.disabled,null,{timeout:45000});
      assert.match(await row.getByRole('alert').innerText(),/尚未在 YouTube 首页看到登录头像/);
      assert.equal((await snapshot()).accounts[0].lastSync,null);
      await capture(kind+'-guest');
      result.cases.push(kind+' native profile, no debugger, no access during login, signed-out visitor correctly rejected');
      await button('重开登录页').click();
      await page.waitForFunction(()=>!document.querySelector('.youtube-login-actions .button')?.disabled);
      for(let i=0;i<12;i++){
        status=await nativeWindow(kind);
        if(status.home)break;
        await wait(400);
      }
      assert.equal(status.home,true,kind+' reopen');
      assert.equal(status.ordinary,true);
      assert.equal((await nativeWindow(kind,true)).closed,true);
      await button('取消').click();
      await button('浏览器登录').waitFor();
      assert.equal((await snapshot()).accounts[0].pendingYoutubeBrowser,undefined);
      result.cases.push(kind+' login reopened as a normal browser after verification, then cancelled');
    }
  }
  assert.deepEqual(result.errors,[]);
  result.ok=true;
} catch(e) {
  result.error=e.stack;
  process.exitCode=1;
} finally {
  if(native&&!result.ok)console.warn('Stopped native test. Any remaining browser window was left untouched.');
  await app?.close();
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
}
