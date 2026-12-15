import fs from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { strict as assert } from 'node:assert';
import { _electron as electron } from 'playwright';

const program = process.argv[2] && path.resolve(process.argv[2]);
const executablePath = program ? path.join(program, 'FengshaVideoDownloader.exe') : undefined;
const output = fs.mkdtempSync(path.resolve('output','manual-'));
const profile = path.join(output, '隔离资料库');
const env = { ...process.env, FENGSHA_TEST_MODE: '1', FENGSHA_TEST_VISIBLE: '0', FENGSHA_TEST_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
const args = [...(program ? [] : ['.']), '--agent-data-dir', profile, '--agent-background'];
console.log(output);
const app = await electron.launch({executablePath, args, env, timeout:45000});
// The hidden CLI host normally stops after 30 seconds without requests.
const ping=setInterval(()=>execFile(program ? path.join(program,'resources/bin/node/node.exe') : process.execPath,
  [program ? path.join(program,'resources/cli/fengsha.mjs') : path.resolve('cli/fengsha.mjs'),'service','--data-dir',profile],
  {env, windowsHide:true, timeout:8000},()=>{}),10000);
try {
  const page = await app.firstWindow();
  // Exercise the UI at foreground frame rates without showing the isolated window.
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false));
  page.setDefaultTimeout(12000);
  const capture = async name=>{
    // Wait for the compositor as well as React before capturing a hidden window.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const frame=await app.evaluate(async ({BrowserWindow})=>{
      const win=BrowserWindow.getAllWindows()[0];
      const shot=await win.webContents.capturePage(undefined,{stayHidden:true});
      return shot.resize({width:win.getSize()[0]}).toPNG().toString('base64');
    });
    assert.ok(frame.length>1024);
    fs.writeFileSync(path.join(output,name+'.png'),Buffer.from(frame,'base64'));
  };
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.getByRole('heading',{name:'链接下载',exact:true}).waitFor();
  const resize = async size => {
    await app.evaluate(({BrowserWindow},[w,h])=>BrowserWindow.getAllWindows()[0].setSize(w,h),size);
    await page.waitForFunction(w=>Math.abs(window.outerWidth-w)<30,size[0]);
  };
  // Intercept writes only in this isolated test window. Leave the Windows clipboard untouched.
  await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{
    value:async value=>{window.copiedText=value;}
  }));
  await resize([1080,720]);
  const editor=page.locator('textarea:visible').first();
  await editor.fill('保留未提交文案');
  const button=page.getByRole('button',{name:'帮助与使用说明'});
  await button.click();
  const dialog=page.getByRole('dialog',{name:'使用说明'});
  const search=dialog.getByRole('textbox',{name:'搜索使用说明'});
  const article=dialog.locator('article');
  const chapters=dialog.locator('nav button');
  await article.waitFor();
  assert.equal(app.windows().length,1);
  await article.locator('img').first().evaluate(el=>el.decode());
  await capture('home');
  await chapters.filter({hasText:'CLI 与 Agent'}).click();
  await dialog.getByRole('button',{name:'复制给 Agent'}).click();
  const prompt=await page.evaluate(()=>window.copiedText);
  assert.ok(prompt.includes('CliPath') && prompt.includes('fengsha-cli.cmd'));
  assert.ok(!/[a-z]:[\\/]/i.test(prompt) && !prompt.includes(process.cwd()));
  if (program) assert.ok(!prompt.includes(program));
  assert.ok(!prompt.includes('{{CLI_PATH}}') && prompt.includes('fetch'));
  await page.keyboard.press('Control+f');
  await search.fill('--guest');
  await article.locator('mark').first().waitFor();
  await capture('command');
  await search.fill('no_such_chapter_z9876');
  await dialog.getByText('没有匹配的章节').waitFor();
  await dialog.getByRole('button',{name:'返回全部章节'}).click();
  const count=await chapters.count();
  assert.ok(count>8);
  let photos=0, zoomed=false;
  for (let i=0;i<count;i++) {
    const chapter=chapters.nth(i);
    await chapter.evaluate(el=>el.click());
    assert.equal(await chapter.getAttribute('aria-current'),'page');
    const title=await article.locator('h2').first().innerText();
    assert.ok((await chapter.innerText()).includes(title));
    for (const image of await article.locator('img').all()) {
      await image.evaluate(el=>{el.scrollIntoView({block:'center'});el.loading='eager';});
      assert.ok(await image.evaluate(async el=>{
        if(!el.complete)await new Promise(resolve=>{el.onload=el.onerror=resolve;});
        return el.naturalWidth>0 && el.naturalHeight>0;
      }),await image.getAttribute('src'));
      photos++;
      if (!zoomed) {
        await image.click();
        await capture('zoom');
        await dialog.getByRole('button',{name:'收起图片'}).waitFor();
        await page.keyboard.press('Escape');
        await dialog.getByRole('button',{name:'收起图片'}).waitFor({state:'hidden'});
        zoomed=true;
      }
    }
    assert.ok(await article.evaluate(el=>el.scrollWidth<=el.clientWidth+1),title);
  }
  assert.ok(zoomed);
  await resize([1480,940]);
  await chapters.first().click();
  await article.getByRole('button',{name:'下一章'}).click();
  assert.equal(await chapters.nth(1).getAttribute('aria-current'),'page');
  assert.equal(await article.locator('h2').first().innerText(),'CLI 与 Agent');
  await capture('wide');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await editor.inputValue(),'保留未提交文案');
  assert.equal(app.windows().length,1);
  assert.deepEqual(errors,[]);
  console.log({ok:true,chapters:count,photos,packaged:!!program});
} finally { clearInterval(ping);await app.close(); }
