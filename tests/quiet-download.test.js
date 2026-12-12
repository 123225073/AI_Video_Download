import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import vm from 'node:vm';
import { platformOf } from '../electron/core.js';
import { Engine } from '../electron/engine.js';
import { externalBrowserWindow } from '../electron/external-browser-window.js';
import { douyinUrl, resolveDouyin, douyinResponse, douyinPayload } from '../electron/douyin.js';
import { douyinPageState } from '../electron/douyin-page.js';

// Replace only the Electron host and the platform response. Exercise the real
// external-tab adapter, creator response filter and engine's public result.
const source = fs.readFileSync(new URL('../electron/creator-browser.js', import.meta.url), 'utf8');
const videoUrl = 'https://www.douyin.com/video/123';
function fixture({ redirect, blocked, restricted } = {}) {
  const events = [];
  let now = 0;
  const CreatorBrowser = vm.runInNewContext(
    source.slice(source.indexOf('export class CreatorBrowser')).replace('export class', 'class') + ';CreatorBrowser',
    { URL, Buffer, AbortSignal, platformOf, externalBrowserWindow, douyinUrl, resolveDouyin, douyinResponse,
      douyinPayload, douyinPageState, Date: { now: () => now }, delay: async ms => { now += ms; } }
  );
  const manager = {
    async open(url, options) {
      events.push({ type: 'open', url, options });
      const tab = new EventEmitter();
      return Object.assign(tab, {
        url: 'about:blank',
        async show() { events.push({ type: 'show' }); },
        async close() { events.push({ type: 'close' }); tab.closed = true; },
        async navigate(target, { waitUntil }) {
          tab.url = redirect || target;
          events.push({ type: 'navigate', waitUntil });
          if (blocked) return;
          tab.emit('event', 'Network.responseReceived', {
            requestId: 'owned', response: { status: 200, url: 'https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=123' }
          });
          tab.emit('event', 'Network.loadingFinished', { requestId: 'owned', encodedDataLength: 512 });
        },
        async evaluate(expression) { return expression === 'navigator.userAgent' ? 'Fixture' : { kind: blocked }; },
        async send(method) {
          if (method === 'Network.enable') return {};
          assert.equal(method, 'Network.getResponseBody');
          const item = {
            aweme_id: '123', desc: '测试视频', author: { sec_uid: 'test-author' }, is_paid_video: restricted,
            video: { play_addr: { url_list: ['https://media.example/signed-fixture'] } }
          };
          return { body: JSON.stringify({ status_code: 0, aweme_detail: item }) };
        }
      });
    }
  };
  const accounts = { active() {}, markVerified() {}, usesExternal: () => true, externalBrowser: manager };
  const engine = new Engine('', accounts);
  engine.douyinBrowser = () => new CreatorBrowser(accounts, engine);
  return { engine, events };
}

test('抖音识别与下载重新取址都使用隐藏页面，不激活窗口且不向界面传递媒体地址', async () => {
  const { engine, events } = fixture();
  const parsed = await engine.parse(videoUrl);
  assert.equal(parsed.items[0].sourceId, '123');
  assert.ok(!JSON.stringify(parsed).includes('signed-fixture'));
  const media = await engine.douyinInfo(parsed.items[0].url, null, new AbortController().signal);
  assert.equal(media.http_headers['User-Agent'], 'Fixture');
  assert.deepEqual(events.map(e => e.type), ['open', 'navigate', 'close', 'open', 'navigate', 'close']);
  for (const event of events.filter(e => e.type === 'open')) {
    assert.equal(event.options.hidden, true);
    assert.equal(event.options.deferNavigation, true);
  }
  assert.equal(events[1].waitUntil, 'domcontentloaded');
});

test('实际登录要求、验证、服务不可用或没有媒体分别判断，禁止抓取跳转后的其他作品', async () => {
  for (const [options, error] of [
    [{ blocked: 'login' }, /Login required/],
    [{ blocked: 'verification' }, /DOUYIN_VERIFY_REQUIRED/],
    [{ blocked: 'unconfirmed' }, /DOUYIN_NO_MEDIA/],
    [{ blocked: 'service-error' }, /network/],
    [{ restricted: true }, /paid content/],
    [{ redirect: 'https://www.douyin.com/video/321' }, /其他作品/]
  ]) {
    const { engine, events } = fixture(options);
    await assert.rejects(engine.parse(videoUrl), error);
    assert.deepEqual(events.map(e => e.type), ['open', 'navigate', 'close']);
  }
});

test('已停止的下载不会再启动浏览器，主动打开博主页时仍可显示', async () => {
  const { engine, events } = fixture();
  await assert.rejects(engine.douyinInfo(videoUrl, null, AbortSignal.abort()));
  assert.equal(events.length, 0);
  const browser = engine.douyinBrowser();
  await browser.open('https://www.douyin.com/user/test-author', '抖音', null, new AbortController().signal);
  browser.close();
  assert.equal(events[0].options.hidden, false);
  assert.deepEqual(events.map(e => e.type), ['open', 'show', 'navigate', 'close']);
});
