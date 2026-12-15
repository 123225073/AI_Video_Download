import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import vm from 'node:vm';
import { platformOf } from '../electron/core.js';
import { externalBrowserWindow } from '../electron/external-browser-window.js';
import { douyinUrl, resolveDouyin } from '../electron/douyin.js';

const source = fs.readFileSync(new URL('../electron/creator-browser.js', import.meta.url), 'utf8');
const share = 'https://v.douyin.com/fixture/';
const video = 'https://www.douyin.com/video/123';

// Run the real short-link resolver and tab adapter against an offline Electron host.
function fixture(target = 'https://www.iesdouyin.com/share/video/123/') {
  const session = {}, requests = [], opens = [], navigations = [], reads = [];
  const net = { request(options) {
    requests.push(options);
    const req = new EventEmitter();
    req.abort = () => {};
    req.end = () => req.emit('redirect', 302, 'GET', options.url === share ? '/next/' : target);
    return req;
  } };
  function BrowserWindow({ show, webPreferences }) {
    opens.push({ external: false, show });
    let current;
    this.webContents = Object.assign(new EventEmitter(), {
      session: webPreferences.session, setAudioMuted() {}, setWindowOpenHandler() {},
      getURL: () => current, getUserAgent: () => 'embedded'
    });
    this.setMenu = this.close = () => {};
    this.isDestroyed = () => false;
    this.loadURL = async url => { current = url; navigations.push(url); };
  }
  const accounts = {
    getSession(id) { reads.push(id); return session; },
    usesExternal: () => true,
    externalBrowser: { async open(url, options) {
      opens.push({ external: true, show: !options.hidden });
      assert.equal(options.deferNavigation, true);
      return Object.assign(new EventEmitter(), {
        async navigate(value) { this.url = value; navigations.push(value); },
        async evaluate() { return 'external'; },
        async show() { assert.equal(options.hidden, false); },
        async close() { this.closed = true; }
      });
    } }
  };
  const CreatorBrowser = vm.runInNewContext(
    source.slice(source.indexOf('function shortLinkResponse')).replaceAll('export ', '') + ';CreatorBrowser',
    { URL, Headers, AbortSignal, net, BrowserWindow, platformOf, externalBrowserWindow, douyinUrl, resolveDouyin }
  );
  const browser = new CreatorBrowser(accounts);
  browser.capture = () => { browser.videos = new Map([['123', { id: '123', formats: [{}] }]]); };
  const signal = new AbortController().signal;
  return { browser, signal, requests, opens, navigations, reads, session,
    info: (embedded = false) => browser.videoInfo(share, 'selected', signal, embedded) };
}

test('抖音外部登录的每一跳只解析公开短链，详情使用隐藏浏览器且不打开旧内置会话', async () => {
  const f = fixture();
  const info = await f.info();
  assert.equal(info.http_headers['User-Agent'], 'external');
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.opens, [{ external: true, show: false }]);
  assert.deepEqual(f.navigations, [video]);
  assert.equal(f.requests.length, 2);
  for (const request of f.requests) {
    assert.equal(request.redirect, 'manual');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.session, undefined);
    assert.ok(!request.useSessionCookies);
  }
});

test('同一账号改用保存的内置登录后，重新以该会话解析短链并静默加载原视频', async () => {
  const f = fixture();
  await f.info();
  const info = await f.info(true);
  assert.equal(info.http_headers['User-Agent'], 'embedded');
  assert.deepEqual(f.reads, ['selected']);
  assert.deepEqual(f.opens, [{ external: true, show: false }, { external: false, show: false }]);
  assert.deepEqual(f.navigations, [video, video]);
  assert.equal(f.requests.length, 4);
  for (const request of f.requests.slice(2)) {
    assert.equal(request.session, f.session);
    assert.equal(request.useSessionCookies, true);
  }
});

test('外部登录的短链跳出抖音时停止，桌面主动打开主页仍可见', async () => {
  const f = fixture('https://example.invalid/video/123');
  await assert.rejects(f.info());
  assert.deepEqual(f.navigations, []);
  assert.equal(f.browser.window, null);
  const profile = 'https://www.douyin.com/user/test-author';
  await f.browser.open(profile, '抖音', 'selected', f.signal);
  assert.deepEqual(f.opens.at(-1), { external: true, show: true });
  assert.deepEqual(f.navigations, [profile]);
});
