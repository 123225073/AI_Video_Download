import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const launchEnv = { ...process.env, FENGSHA_TEST_VISIBLE: '1' }; delete launchEnv.ELECTRON_RUN_AS_NODE;
const root = path.resolve('.'); const output = path.join(root, 'output', `e2e-${Date.now()}`); fs.mkdirSync(output, { recursive: true });
const fixture = path.join(output, '风沙测试视频.mp4');
execFileSync(path.join(root, 'bin', 'ffmpeg', 'ffmpeg.exe'), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '4', '-c:v', 'mpeg4', '-c:a', 'aac', fixture], { windowsHide: true });
const server = http.createServer((request, response) => { const size = fs.statSync(fixture).size; const range = request.headers.range?.match(/bytes=(\d+)-(\d*)/); const start = range ? Number(range[1]) : 0; const end = range?.[2] ? Number(range[2]) : size - 1; response.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) }); fs.createReadStream(fixture, { start, end }).pipe(response); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/fengsha-test.mp4`;
let application;
const errors = []; const result = { output, fixtureDownload: false, mediaVerified: false, duplicateSkipped: false, accountsPersisted: false, settingsPersisted: false, sessionsPersisted: false, sessionsIsolated: false, expiredSessionBlocked: false, uiPages: [] };
try {
  application = await electron.launch({ executablePath: require('electron'), args: [root], env: { ...launchEnv, FENGSHA_TEST_MODE: '1', FENGSHA_TEST_DATA: path.join(output, 'profile') }, timeout: 45000 });
  const page = await application.firstWindow(); page.on('pageerror', e => errors.push(e.message));
  await page.getByRole('heading', { name: '链接下载', exact: true }).waitFor();
  await application.evaluate(async ({ app }, directory) => { const t = globalThis.fengshaTest; t.store.put('settings', 'main', { ...t.store.settings(), savePath: directory, concurrency: 1 }); t.store.flush(); t.accounts.add('B站', '验收测试账号（未登录）'); }, path.join(output, 'downloads'));
  await page.waitForFunction(dir => document.querySelector('.defaults-inline-item .path')?.textContent === dir, path.join(output, 'downloads'), {timeout:5000});
  await page.getByLabel('视频链接').fill(url); await page.getByRole('button', { name: '识别视频 / 合集', exact: true }).click();
  await page.getByRole('button', { name: '查看内容', exact: true }).waitFor({ timeout: 90000 });
  await page.screenshot({ path: path.join(output, '01-新建下载.png') }); result.uiPages.push('新建下载');
  await page.getByRole('button', { name: '查看内容', exact: true }).click();
  await page.getByRole('heading', { name: '内容选择', exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, '02-内容选择.png') }); result.uiPages.push('内容选择');
  await page.getByRole('button', { name: /加入下载队列/ }).click();
  await page.getByRole('heading', { name: '任务中心', exact: true }).waitFor();
  await page.waitForFunction(() => document.body.innerText.includes('已保存并通过媒体校验'), null, { timeout: 90000 });
  const data = await application.evaluate(() => globalThis.fengshaTest.snapshot());
  assert.equal(data.tasks[0].status, 'completed'); assert.equal(data.media.length, 1); assert.equal(data.media[0].exists, true);
  result.fixtureDownload = true; result.mediaVerified = true;
  execFileSync(path.join(root, 'bin', 'ffmpeg', 'ffmpeg.exe'), ['-v', 'error', '-xerror', '-i', data.media[0].filePath, '-f', 'null', '-'], { windowsHide: true });
  const duplicate = await application.evaluate(() => globalThis.fengshaTest.queue.enqueue([globalThis.fengshaTest.snapshot().media[0]])); assert.equal(duplicate.skipped.length, 1); result.duplicateSkipped = true;
  await page.screenshot({ path: path.join(output, '03-任务中心.png') }); result.uiPages.push('任务中心');
  await page.locator('nav').getByRole('button', { name: '媒体库', exact: true }).click(); await page.getByRole('heading', { name: '媒体库', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '播放', exact: true }).count(), 1);
  await page.getByLabel('编辑标签').click(); await page.getByPlaceholder('旅行, 素材, 待整理').fill('测试, 本地验收'); await page.getByRole('button', { name: '保存标签', exact: true }).click();
  await page.getByLabel('搜索媒体').fill('本地验收'); await page.getByText('找到 1 个视频', { exact: true }).waitFor(); await page.screenshot({ path: path.join(output, '04-媒体库.png') }); result.uiPages.push('媒体库');
  await page.locator('nav').getByRole('button', { name: '账号管理', exact: true }).click(); await page.getByRole('heading', { name: '账号管理', exact: true }).waitFor(); await page.getByText('验收测试账号（未登录）').waitFor();
  await page.screenshot({ path: path.join(output, '06-账号管理.png') }); result.uiPages.push('账号管理');
  await page.locator('.sidebar-bottom').getByRole('button', { name: '设置', exact: true }).click(); await page.getByRole('heading', { name: '设置', exact: true }).waitFor(); await page.getByRole('button', { name: '保存设置', exact: true }).click(); await page.getByText('设置已保存，新任务将使用新的下载偏好').waitFor();
  await page.screenshot({ path: path.join(output, '05-设置.png') }); result.uiPages.push('设置');
  const before = await application.evaluate(() => globalThis.fengshaTest.snapshot());
  const sessionIds = await application.evaluate(async () => {
    const a = globalThis.fengshaTest.accounts;
    const first = a.add('B站', '测试会话A（非真实登录）'); const second = a.add('B站', '测试会话B（非真实登录）');
    await a.getSession(first.id).cookies.set({ url: 'https://www.bilibili.com/', name: 'FENGSHA_TEST_ONLY', value: 'synthetic-A', expirationDate: Date.now() / 1000 + 3600 });
    await a.getSession(first.id).cookies.set({ url: 'https://www.bilibili.com/', name: 'FENGSHA_SESSION_ONLY', value: 'synthetic-session', secure: true, httpOnly: true });
    await a.getSession(second.id).cookies.set({ url: 'https://www.bilibili.com/', name: 'FENGSHA_TEST_ONLY', value: 'synthetic-B', expirationDate: Date.now() / 1000 + 3600 });
    for (const id of [first.id,second.id]) await a.getSession(id).cookies.set({url:'https://www.bilibili.com/',domain:'.bilibili.com',path:'/',name:'SESSDATA',value:'SYNTHETIC-ACCOUNT-E2E',expirationDate:Date.now()/1000+3600});
    await a.complete(first.id); await a.complete(second.id);
    return [first.id, second.id];
  });
  await application.close();
  application = await electron.launch({ executablePath: require('electron'), args: [root], env: { ...launchEnv, FENGSHA_TEST_MODE: '1', FENGSHA_TEST_DATA: path.join(output, 'profile') }, timeout: 45000 });
  await (await application.firstWindow()).getByRole('heading', { name: '链接下载', exact: true }).waitFor();
  const reloaded = await application.evaluate(() => globalThis.fengshaTest.snapshot()); assert.equal(reloaded.media.length, 1); assert.ok(reloaded.accounts.some(a => a.name === '验收测试账号（未登录）')); assert.equal(reloaded.settings.savePath, before.settings.savePath); result.accountsPersisted = true; result.settingsPersisted = true;
  const sessions = await application.evaluate(async ({ app }, ids) => {
    const a = globalThis.fengshaTest.accounts;
    const first = await a.getSession(ids[0]).cookies.get({ name: 'FENGSHA_TEST_ONLY' }); const second = await a.getSession(ids[1]).cookies.get({ name: 'FENGSHA_TEST_ONLY' });
    const sessionOnly = await a.getSession(ids[0]).cookies.get({ name: 'FENGSHA_SESSION_ONLY' });
    const persisted = first[0]?.value === 'synthetic-A' && second[0]?.value === 'synthetic-B' && sessionOnly[0]?.value === 'synthetic-session';
    a.markExpired('B站', ids[0]); const expiredBlocked = await a.cookieFile('B站', ids[0]) === null;
    await a.logout(ids[0]);
    const isolated = !(await a.getSession(ids[0]).cookies.get({})).length && (await a.getSession(ids[1]).cookies.get({ name: 'FENGSHA_TEST_ONLY' })).length === 1;
    return { persisted, isolated, expiredBlocked };
  }, sessionIds);
  assert.ok(sessions.persisted); assert.ok(sessions.isolated); assert.ok(sessions.expiredBlocked); result.sessionsPersisted = true; result.sessionsIsolated = true; result.expiredSessionBlocked = true;
  // A user can cancel even a stalled parse. Partial results must never
  // trigger direct download, and the next parse must remain usable.
  const home = await application.firstWindow();
  const input = home.getByLabel('视频链接', {exact:true});
  const direct = home.getByRole('button',{name:'直接下载',exact:true});
  const opened = [];
  application.on('window', () => opened.push('window'));
  await application.evaluate(() => {
    const engine = globalThis.fengshaTest.engine, original = engine.parse.bind(engine);
    engine.parse = async (url, options) => {
      if (!url.endsWith('stall.mp4')) return original(url,options);
      return new Promise((_,reject) => options.signal.addEventListener('abort',()=>reject(Error('CANCELLED')),{once:true}));
    };
  });
  await input.fill(url.replace('fengsha-test','stall'));
  await direct.click();
  await home.getByRole('button',{name:'停止识别'}).click();
  await home.getByText(/已停止识别/).waitFor({timeout:8000});
  assert.equal((await application.evaluate(()=>globalThis.fengshaTest.snapshot())).tasks.length,1);
  await input.fill(url.replace('fengsha-test','direct-test'));
  await direct.click();
  await home.locator('.result-row').getByText('定位文件',{exact:true}).waitFor({timeout:60000});
  const saved = await application.evaluate(()=>globalThis.fengshaTest.snapshot());
  assert.equal(saved.tasks.length,2);
  assert.equal(saved.media.length,2);
  assert.ok(saved.media.every(m=>m.exists && m.filePath.startsWith(path.join(output,'downloads'))));
  assert.deepEqual(fs.readFileSync(saved.media[0].filePath),fs.readFileSync(fixture));
  assert.equal(await home.locator('.sidebar [aria-current=page]').getAttribute('aria-label'),'链接下载');
  await home.getByRole('button',{name:'批量链接'}).click();
  await input.fill(url.replace('fengsha-test','batch-a')+'\n'+url.replace('fengsha-test','batch-b'));
  await home.getByRole('button',{name:'批量下载',exact:true}).click();
  await home.waitForFunction(()=>document.querySelectorAll('.result-row').length===2 &&
    [...document.querySelectorAll('.result-row')].every(row=>row.textContent.includes('定位文件')),null,{timeout:90000});
  const batch = await application.evaluate(()=>globalThis.fengshaTest.snapshot());
  assert.equal(batch.media.length,4);
  assert.equal(batch.tasks.length,4);
  assert.deepEqual(opened,[]);
  for(const m of batch.media) assert.deepEqual(fs.readFileSync(m.filePath),fs.readFileSync(fixture));
  result.directDownload = result.batchDownload = result.cancelParse = result.noExtraWindows = true;
  assert.deepEqual(errors, []); result.rendererErrors = errors; result.ok = true;
} catch (e) {
  const current = await application?.firstWindow().catch(()=>null);
  result.lastScreen = await current?.locator('main').innerText({timeout:2000}).catch(()=>null);
  result.rendererErrors = errors;
  result.ok = false; result.error = String(e.stack || e); process.exitCode = 1; }
finally { if (application) await application.close().catch(() => {}); server.close(); fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2)); }
