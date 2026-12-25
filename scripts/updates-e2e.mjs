import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { Store } from '../electron/store.js';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const installed = Boolean(process.argv[2]);
const executablePath = installed ? path.resolve(process.argv[2], 'FengshaVideoDownloader.exe') : undefined;
if (installed) assert.ok(fs.statSync(executablePath).isFile());
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const output = path.join(root, 'output');
fs.mkdirSync(output, { recursive: true });
const run = fs.mkdtempSync(path.join(output, 'updates-e2e-'));
const profile = path.join(run, 'profile');
const env = { ...process.env, FENGSHA_TEST_MODE: '1', FENGSHA_TEST_DATA: profile,
  FENGSHA_TEST_VISIBLE: '0', FENGSHA_TEST_WECHAT_WINDOW: '0', FENGSHA_TEST_EXTERNAL_BROWSER: '0' };
delete env.ELECTRON_RUN_AS_NODE;

// One synthetic legacy record for both launches. In particular, never add wechatView.positions.
const db = await Store.open(profile, {});
const id = 'legacy-waiting';
const creatorName = '旧版等待记录测试';
try {
  db.put('settings', 'main', { savePath: path.join(run, 'downloads') });
  db.put('meta', 'lastCreator', { id });
  db.put('creator', id, {
    id, source: 'https://weixin.qq.com/sph/test',
    creator: { name: creatorName, platform: '视频号', supported: false, needsCollector: true },
    status: 'wechat-preview', items: [], scanned: 0, skipped: {}, wechatSeed: {},
    wechatView: { status: 'waiting', cards: [], links: [], original: -1 },
  });
  assert.equal(Object.hasOwn(db.get('creator', id).wechatView, 'positions'), false);
} finally { db.close(); }

const result = { ok: false, installed, version, creatorViews: [], backgroundIdle: [], errors: [] };
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const heading = (scope, name) => scope.getByRole('heading', { name, exact: true }).waitFor();
async function creator(page, stage) {
  await button(page.locator('.sidebar nav'), '博主批量下载').click();
  const main = page.locator('main');
  await main.getByText('当前页面加载失败', { exact: true }).or(main.getByRole('heading', { name: creatorName })).first().waitFor();
  assert.equal(await main.getByText('当前页面加载失败', { exact: true }).count(), 0, stage);
  await heading(main, '博主批量下载');
  await heading(main, creatorName);
  const panel = main.getByRole('region', { name: '微信主页作品' });
  await button(panel, '读取微信主页').waitFor();
  const legacy = panel.getByText('旧版微信连接选项', { exact: true });
  const detect = panel.locator('details button').filter({ hasText: '检测旧版连接' });
  await legacy.waitFor();
  assert.equal(await detect.isVisible(), false, stage);
  await legacy.click();
  await detect.waitFor();
  await legacy.click();
  await detect.waitFor({ state: 'hidden' });
  result.creatorViews.push(stage);
}

async function settings(page) {
  await button(page.locator('.sidebar-bottom'), '设置').click();
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: /^应用与组件/ }).click();
  await heading(page, '应用与组件');
  const panel = page.locator('.app-update-panel');
  await heading(panel, '应用更新');
  await panel.getByText('当前版本 · ' + version, { exact: true }).waitFor();
  await button(panel, '立即检查').waitFor();
  return panel;
}

async function checkFixture(app, page, panel) {
  // Development only. Exercise both the main-process check and the renderer IPC with an offline source.
  const calls = await app.evaluate(async () => {
    const { updater, updateTest } = globalThis.fengshaTest;
    let count = 0;
    updateTest.check = async () => { count++; return null; };
    await updater.check();
    return count;
  });
  assert.equal(calls, 1);
  await panel.getByText('已是最新版本', { exact: true }).waitFor();
  await app.evaluate(() => {
    globalThis.fengshaTest.updateTest.check = async () => ({
      version: '9.0.0', tag: 'v9.0.0', size: 1234567, name: 'test.exe', notes: '测试', sha256: 'a'.repeat(64),
    });
  });
  await button(panel, '立即检查').click();
  await panel.getByText(/发现新版本 v9\.0\.0/).waitFor();
  await button(panel, '下载并安装').waitFor();
  await panel.locator('summary').click();
  await panel.getByText('测试', { exact: true }).waitFor();
  await button(page.locator('.sidebar nav'), '链接下载').click();
  const notice = page.locator('.app-update-notice');
  await notice.getByText(/发现新版本 v9\.0\.0/).waitFor();
  await button(notice, '下载并安装').waitFor();
  await button(notice, '稍后').click();
  await notice.waitFor({ state: 'hidden' });
  assert.equal((await page.evaluate(() => window.fengsha.updateStatus())).value.phase, 'available');
  result.mockCheck = true;
}

async function launch(index) {
  const app = await electron.launch({
    executablePath, args: [...(installed ? [] : [root]), '--agent-background', '--agent-data-dir', profile],
    env, timeout: 45000,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => result.errors.push(error.message));
    const info = await app.evaluate(({ app, BrowserWindow, session }, index) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.webContents.setBackgroundThrottling(false);
      win.setSize(...(index === 1 ? [1480, 940] : [1080, 720]));
      globalThis.updateNetworkAttempts = 0;
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => {
        globalThis.updateNetworkAttempts++;
        done({ cancel: true });
      });
      return { version: app.getVersion(), installed: app.isPackaged, profile: app.getPath('userData'), visible: win.isVisible() };
    }, index);
    assert.deepEqual(info, { version, installed, profile, visible: false });
    await heading(page, '链接下载');
    const start = Date.now();
    await creator(page, index === 1 ? '首次打开' : '退出再开');
    if (index === 1) {
      await button(page.locator('.sidebar nav'), '链接下载').click();
      await heading(page, '链接下载');
      await creator(page, '切换后再次打开');
    }
    const panel = await settings(page);
    // Observe beyond the 1.8 second visible-window startup timer. A hidden CLI must stay idle.
    await new Promise(resolve => setTimeout(resolve, Math.max(0, start + 2300 - Date.now())));
    const state = await page.evaluate(() => window.fengsha.updateStatus());
    assert.equal(state.ok, true);
    assert.equal(state.value.phase, 'idle');
    assert.equal(state.value.currentVersion, version);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false);
    result.backgroundIdle.push(index);
    if (!installed && index === 1) await checkFixture(app, page, panel);
    assert.equal(await app.evaluate(() => globalThis.updateNetworkAttempts), 0);
    assert.deepEqual(result.errors, []);
  } finally { await app.close(); }
}

try {
  await launch(1);
  await launch(2);
  result.ok = true;
} catch (error) {
  result.error = error.message;
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(run, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ run: path.basename(run), ...result }, null, 2));
}
