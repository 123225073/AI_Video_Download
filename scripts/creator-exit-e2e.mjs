// Build the renderer first. Run: node scripts/creator-exit-e2e.mjs
// Development-only. Keep a real identify IPC pending, stub all network and
// native dialogs, and assert that the Electron child itself exits normally.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const output = path.join(root, 'output');
fs.mkdirSync(output, { recursive: true });
const profile = path.join(fs.mkdtempSync(path.join(output, 'creator-exit-e2e-')), 'profile');
const env = { ...process.env, FENGSHA_TEST_MODE: '1', FENGSHA_TEST_DATA: profile,
  FENGSHA_TEST_VISIBLE: '0', FENGSHA_TEST_EXTERNAL_BROWSER: '0',
  FENGSHA_TEST_NATIVE_ARTICLES: '0', FENGSHA_TEST_WECHAT_WINDOW: '0' };
delete env.ELECTRON_RUN_AS_NODE;
const source = 'https://weixin.qq.com/sph/OFFLINE_TEST_EXIT';
const app = await electron.launch({
  // Agent-background intentionally suppresses change events. Test mode hides
  // the window independently while preserving the desktop IPC flow.
  args: [root, '--agent-data-dir', profile, '--disable-background-networking'],
  env, timeout: 45000,
});
const child = app.process();
const exited = once(child, 'exit');
const errors = [], steps = [];
let diagnostics = '', ok = false;
child.stderr.on('data', chunk => { diagnostics += chunk.toString(); });
async function deadline(promise, timeout, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('等待超时，' + label)), timeout);
    })]);
  } finally { clearTimeout(timer); }
}
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  page.on('pageerror', e => errors.push(e.message));
  const info = await app.evaluate(({ app, BrowserWindow, session }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.setBackgroundThrottling(false);
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => {
      console.error('EXIT_FIXTURE_FORBIDDEN_NETWORK');
      done({ cancel: true });
    });
    return { packaged: app.isPackaged, profile: app.getPath('userData'), visible: win.isVisible() };
  });
  assert.deepEqual(info, { packaged: false, profile, visible: false });
  await page.getByRole('heading', { name: '链接下载', exact: true }).waitFor();
  await app.evaluate(({ dialog, app }, source) => {
    const { win, engine, collectorConnection, creators } = globalThis.fengshaTest;
    const fx = globalThis.exitFixture = { requests: 0, aborts: 0, responses: [], showWait: false };
    // A failed assertion must never leave a pending operation or a native prompt.
    fx.cleanup = () => {
      fx.cleaning = true;
      creators.cancel();
      app.quit();
    };
    setTimeout(fx.cleanup, 70000).unref();
    dialog.showMessageBox = async (parent, opts) => {
      if (fx.cleaning) return { response: 1 };
      if (parent !== win || opts.buttons?.[fx.choice] !== fx.label) {
        console.error('EXIT_FIXTURE_BAD_PROMPT');
        return { response: 0 };
      }
      fx.responses.push(fx.choice);
      console.error('EXIT_FIXTURE_CHOICE_' + fx.choice);
      return { response: fx.choice };
    };
    collectorConnection.withConnection = async () => {
      console.error('EXIT_FIXTURE_FORBIDDEN_LEASE');
      throw Error('测试禁止访问采集服务');
    };
    engine.parse = async (url, { signal }) => {
      if (url !== source || !signal) throw Error('无效的识别请求');
      const index = ++fx.requests;
      if (fx.showWait) collectorConnection.update('waiting', '隔离测试正在等待', {
        needsPage: true, waitingUntil: Date.now() + 60000, pageDetection: 'not-found',
      });
      return new Promise((_, reject) => {
        const abort = () => {
          clearTimeout(timeout);
          fx.aborts++;
          console.error('EXIT_FIXTURE_ABORT_' + index);
          collectorConnection.update('idle', '测试已停止');
          reject(Error('CANCELLED'));
        };
        const timeout = setTimeout(() => {
          console.error('EXIT_FIXTURE_TIMED_OUT');
          creators.cancel();
        }, 25000);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      });
    };
  }, source);

  await button(page.locator('.sidebar nav'), '博主批量下载').click();
  const field = page.getByRole('textbox', { name: '博主链接', exact: true });
  const prompt = page.getByRole('dialog');
  const ready = () => page.waitForFunction(() => !!document.querySelector('input[aria-label="博主链接"]:enabled'));
  const begin = async showWait => {
    await app.evaluate((_, value) => { globalThis.exitFixture.showWait = value; }, showWait);
    await field.fill(source);
    await button(page, '识别博主').click();
    if (showWait) await prompt.getByText('隔离测试正在等待', { exact: true }).waitFor();
    else await button(page, '停止识别').waitFor();
  };
  const choose = async (choice, label) => {
    await app.evaluate((_, params) => { Object.assign(globalThis.exitFixture, params); }, { choice, label });
  };
  const state = () => app.evaluate(() => {
    const { win, creators } = globalThis.fengshaTest;
    const { requests, aborts, responses } = globalThis.exitFixture;
    return { requests, aborts, responses, active: !!creators.progress(), visible: win.isVisible() };
  });
  await begin(true);
  await button(prompt, '停止并保留已有结果').click();
  await prompt.waitFor({ state: 'hidden' });
  await ready();
  assert.deepEqual(await state(), { requests: 1, aborts: 1, responses: [], active: false, visible: false });
  steps.push('取消等待后回到博主页');

  await begin(false);
  await choose(0, '继续处理');
  await button(page, '关闭应用').click();
  for (let n = 0; n < 40 && !(await state()).responses.length; n++) await delay(75);
  assert.deepEqual(await state(), { requests: 2, aborts: 1, responses: [0], active: true, visible: false });
  steps.push('关闭时选择继续，识别仍在进行');
  await choose(2, '仅取消博主任务');
  await button(page, '关闭应用').click();
  await ready();
  assert.deepEqual(await state(), { requests: 2, aborts: 2, responses: [0, 2], active: false, visible: false });
  steps.push('仅停止博主任务，主窗口仍可操作');

  await begin(true);
  await choose(1, '停止任务并退出');
  await button(prompt, '退出程序').click().catch(error => {
    if (!/Target page, context or browser has been closed|Target closed/.test(error.message)) throw error;
  });
  const [code, signal] = await deadline(exited, 20000, 'Electron 进程退出');
  assert.equal(code, 0);
  assert.equal(signal, null);
  assert.equal(child.exitCode, 0);
  assert.match(diagnostics, /EXIT_FIXTURE_CHOICE_1/);
  assert.match(diagnostics, /EXIT_FIXTURE_ABORT_3/);
  assert.doesNotMatch(diagnostics, /EXIT_FIXTURE_(?:FORBIDDEN|BAD|TIMED_OUT)/);
  assert.deepEqual(errors, []);
  steps.push('从等待弹窗退出，终止识别，进程正常结束');
  ok = true;
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    await deadline(app.evaluate(({ app }) => {
      if (globalThis.exitFixture) globalThis.exitFixture.cleanup();
      else app.quit();
    }), 5000, '隔离实例清退').catch(() => {});
    await deadline(exited, 25000, '隔离实例正常退出');
  }
  console.log(JSON.stringify({ ok, steps, errors, exitCode: child.exitCode }));
}
