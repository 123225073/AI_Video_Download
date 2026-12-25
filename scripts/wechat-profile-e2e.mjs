// Run after building the renderer: node scripts/wechat-profile-e2e.mjs
// Development only. Use the real creator IPC, renderer and queue, with a
// synthetic profile and a disabled queue pump. Never read the desktop client.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { Store } from '../electron/store.js';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const output = path.join(root, 'output');
fs.mkdirSync(output, { recursive: true });
const run = fs.mkdtempSync(path.join(output, 'wechat-profile-e2e-'));
const profile = path.join(run, 'profile');
const savePath = path.join(run, 'downloads');
const id = 'offline-wechat-profile';
const name = '离线合成样例作者';
const titles = ['不在首页的原始样例', '离线生成的第一条作品', '离线生成的第二条作品', '离线生成的第三条作品'];
const items = titles.map((title, i) => ({
  platform: '视频号', key: 'synthetic-' + i, url: 'https://weixin.qq.com/sph/OFFLINE_TEST_ONLY_' + i,
  title, author: name, duration: 61 + i, available: true, accountId: null,
}));
const db = await Store.open(profile, {});
try {
  db.put('settings', 'main', { savePath });
  db.put('meta', 'lastCreator', { id });
  db.put('creator', id, {
    id, source: items[0].url, items: [], scanned: 0, skipped: {}, status: 'wechat-preview',
    creator: { name, platform: '视频号', supported: false, needsCollector: false, accountId: null },
    wechatSeed: items[0], wechatView: { status: 'waiting', cards: [], links: [], original: -1 },
  });
  assert.equal(Object.hasOwn(db.get('creator', id).wechatView, 'positions'), false);
} finally { db.close(); }

const env = { ...process.env, FENGSHA_TEST_MODE: '1', FENGSHA_TEST_DATA: profile,
  FENGSHA_TEST_VISIBLE: '0', FENGSHA_TEST_WECHAT_WINDOW: '0', FENGSHA_TEST_EXTERNAL_BROWSER: '0',
  FENGSHA_TEST_NATIVE_ARTICLES: '0' };
delete env.ELECTRON_RUN_AS_NODE;
const result = { ok: false, steps: [], errors: [] };
const app = await electron.launch({
  // Test mode already hides the UI. A CLI background session would quit after 30 s of idle IPC.
  args: [root, '--agent-data-dir', profile, '--disable-background-networking'],
  env, timeout: 45000,
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => result.errors.push(error.message));
  const info = await app.evaluate(({ app, BrowserWindow, session }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.setBackgroundThrottling(false);
    globalThis.offlineNetworkAttempts = 0;
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => {
      globalThis.offlineNetworkAttempts++;
      done({ cancel: true });
    });
    return { packaged: app.isPackaged, profile: app.getPath('userData'), visible: win.isVisible() };
  });
  assert.deepEqual(info, { packaged: false, profile, visible: false });
  await page.getByRole('heading', { name: '链接下载', exact: true }).waitFor();
  await app.evaluate((_, { id, name, items }) => {
    const { creators, engine, queue, wechatCreators } = globalThis.fengshaTest;
    const fixture = globalThis.profileFixture = { open: false, fail: true, calls: [], forbidden: [] };
    const deny = method => () => {
      fixture.forbidden.push(method);
      throw Error('禁止真实连接 ' + method);
    };
    queue.pump = () => {};
    engine.download = deny('download');
    wechatCreators.config = () => ({ enabled: true, automatic: true });
    const creatorId = 'fixture@finder';
    const cards = items.slice(1).map((item, n) => '封面 01:0' + (n + 2) + ' 推荐 11 ' + item.title);
    creators.connection = {
      online: async () => false,
      withConnection: deny('collector'),
      windowHelper: {
        inspect: async () => ({ ok: true, status: 'liteapp', matched: 0 }),
        profile: async author => {
          if (author !== name) throw Error('作者不一致');
          return fixture.open ? { ok: true, status: 'profile', name, creatorId, cards, matched: 1 }
            : { ok: true, status: 'liteapp', matched: 0 };
        },
        copyProfileLink: async (author, owner, card) => {
          const i = cards.indexOf(card) + 1;
          if (author !== name || owner !== creatorId || !i) throw Error('卡片不一致');
          fixture.calls.push(i);
          if (fixture.fail) throw Object.assign(Error('模拟取链接失败，请重试'), { code: 'WECHAT_COPY_UNAVAILABLE' });
          return items[i].url;
        },
      },
    };
    engine.parse = async (url, options) => {
      const item = items.find(i => i.url === url);
      if (!item || options.allowCollector !== false) throw Error('识别参数错误');
      return { items: [item] };
    };
    fixture.saveNewWaiting = () => {
      const { store, win } = globalThis.fengshaTest;
      const saved = store.get('creator', id);
      if (saved.wechatView.status !== 'waiting') throw Error('应处于等待中');
      store.put('creator', id, { ...saved, wechatView: { ...saved.wechatView, positions: [] } });
      store.flush();
      win.webContents.send('fengsha:creator-changed', creators.last());
    };
  }, { id, name, items });

  const button = (scope, label) => scope.getByRole('button', { name: label, exact: true });
  const panel = page.getByRole('region', { name: '微信主页作品' });
  const nav = page.locator('.sidebar nav');
  const openCreator = async () => {
    await button(nav, '博主批量下载').click();
    await page.getByRole('heading', { name, exact: true }).waitFor();
    await panel.waitFor();
    assert.equal(await page.getByText('当前页面加载失败', { exact: true }).count(), 0);
  };
  await openCreator();
  await button(panel, '读取微信主页').click();
  await panel.getByRole('alert').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  result.steps.push('旧版无 positions 等待记录及读不到主页的提示');

  await button(nav, '链接下载').click();
  await app.evaluate(() => globalThis.profileFixture.saveNewWaiting());
  await openCreator();
  await button(panel, '读取微信主页').waitFor();
  await app.evaluate(() => { globalThis.profileFixture.open = true; });
  await button(panel, '读取微信主页').click();
  const confirm = button(panel, '确认此主页，读取 3 条作品');
  await confirm.waitFor();
  assert.equal(await panel.getByRole('checkbox').count(), 0);
  result.steps.push('新版等待记录与同名主页确认');
  await confirm.click();
  await panel.getByText('已读取 3 条', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('checkbox').count(), 3);
  const select = panel.getByRole('combobox', { name: '待取链接数量' });
  await select.selectOption('2');
  await button(panel, '勾选前 2 条').click();
  const getLinks = button(panel, '从微信获取链接（2）');
  await getLinks.click();
  await panel.getByRole('alert').filter({ hasText: '模拟取链接失败' }).waitFor();
  assert.equal(await panel.getByRole('checkbox', { checked: true }).count(), 2);
  assert.equal(await button(panel, '加入下载（0）').isDisabled(), true);
  result.steps.push('取链接失败，保留勾选，未入队');

  await app.evaluate(() => { globalThis.profileFixture.fail = false; });
  await getLinks.click();
  const submit = button(panel, '加入下载（2）');
  await submit.waitFor();
  assert.equal(await panel.getByRole('checkbox', { checked: true }).count(), 2);
  await submit.click();
  await page.getByRole('heading', { name: '任务中心', exact: true }).waitFor();
  const state = await app.evaluate(() => {
    const { store, creators, win } = globalThis.fengshaTest;
    const view = creators.last().wechatView;
    const { calls, forbidden } = globalThis.profileFixture;
    return {
      visible: win.isVisible(), network: globalThis.offlineNetworkAttempts, calls, forbidden,
      selected: view.selected, confirmed: view.confirmedProfileId === view.creatorId,
      positions: view.positions, tasks: store.list('task').map(t => [t.item.title, t.status, t.options.savePath]).sort(),
    };
  });
  assert.deepEqual(state, {
    visible: false, network: 0, calls: [1, 1, 2], forbidden: [], selected: true, confirmed: true,
    positions: [0, 1], tasks: titles.slice(1, 3).map(t => [t, 'queued', savePath]).sort(),
  });
  await openCreator();
  await panel.getByText('已有链接', { exact: true }).first().waitFor();
  assert.equal(await panel.getByText('已有链接', { exact: true }).count(), 2);
  result.steps.push('重试取两条，真实队列入队，切回后链接保留');
  const another = { ...items[1], author: '离线合成第二位作者', key: 'second-author',
    url: 'https://weixin.qq.com/sph/OFFLINE_TEST_SECOND' };
  await app.evaluate((_, item) => {
    const { creators, engine } = globalThis.fengshaTest;
    engine.parse = async (url, options) => {
      if (url !== item.url || options.allowCollector !== false) throw Error('第二条链接不一致');
      return { items: [item] };
    };
    creators.connection.windowHelper.profile = async author => {
      if (author !== item.author) throw Error('作者不一致');
      return { ok: true, status: 'profile', name: author, creatorId: 'other@finder', matched: 1,
        cards: ['封面 01:02 推荐 11 ' + item.title, '封面 01:25 推荐 51 第二位作者的新作品'] };
    };
  }, another);
  await panel.getByRole('checkbox').first().check();
  const source = page.getByRole('textbox', { name: '博主链接', exact: true });
  await source.fill(another.url);
  await button(page, '识别新博主').click();
  await page.getByRole('heading', { name: another.author, exact: true }).waitFor();
  await panel.getByText('已读取 2 条', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('checkbox').count(), 2);
  assert.equal(await panel.getByRole('checkbox', { checked: true }).count(), 0);
  assert.equal(await panel.getByText('已有链接', { exact: true }).count(), 0);
  assert.deepEqual(await app.evaluate(() => [
    globalThis.offlineNetworkAttempts, globalThis.profileFixture.forbidden,
    globalThis.fengshaTest.creators.last().source, globalThis.fengshaTest.store.list('task').length
  ]), [0, [], another.url, 2]);
  result.steps.push('通过另一条分享链接切换博主，同标题不沿用勾选和链接，原队列保留');
  assert.deepEqual(result.errors, []);
  result.ok = true;
} finally {
  await app.close();
  console.log(JSON.stringify(result));
}
