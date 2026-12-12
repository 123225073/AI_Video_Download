import {_electron as electron} from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const exe=process.argv[2], out=path.resolve('output',process.argv[3]||'check-'+Date.now());
fs.mkdirSync(out,{recursive:true});
const env={...process.env,FENGSHA_TEST_MODE:'1',FENGSHA_TEST_DATA:path.join(out,'profile')};
delete env.ELECTRON_RUN_AS_NODE;
for(let i=0;i<3;i++){
 const start=performance.now();
 const app=await electron.launch({executablePath:exe==='dev'?createRequire(import.meta.url)('electron'):exe,args:[...(exe==='dev'?[path.resolve('.')]:[]),'--agent-data-dir',env.FENGSHA_TEST_DATA,'--agent-background'],env});
 try {
 const page=await app.firstWindow(), errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.getByLabel('视频链接',{exact:true}).waitFor({timeout:30000});
 console.log('ready ms',Math.round(performance.now()-start));
 if(i!==2)continue;
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1080,720));
 for (const [index,name] of ['链接下载','博主批量下载','作品搜索与二创','评论与私信','任务中心','媒体库','文章中心','转录与翻译','账号管理','设置'].entries()){
 await page.locator('.sidebar').getByRole('button',{name,exact:true}).click({timeout:4000});
 await page.locator('.page-loading').waitFor({state:'hidden',timeout:10000});
 await page.waitForFunction(() => !document.querySelector('.page-loading') && document.querySelector('main').innerText.trim().length > 5);
 await page.waitForTimeout(600);
 assert.equal(await page.getByText('当前页面加载失败').count(),0);
 const info=await page.locator('main').evaluate(m=>[m.clientWidth,m.scrollWidth,m.clientHeight,m.scrollHeight,m.innerText.slice(0,14)]);
 console.log(name,...info);
 const png=await app.evaluate(async ({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).resize({width:1080}).toPNG().toString('base64'));
 fs.writeFileSync(path.join(out,index+'.png'),Buffer.from(png,'base64'));
 assert.ok(info[1]<=info[0]+1,name);
 }
 assert.deepEqual(errors,[]);
 } finally {await app.close()}
}
