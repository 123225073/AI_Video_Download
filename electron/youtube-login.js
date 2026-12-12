import path from 'node:path';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {ManagedBrowser} from './managed-browser.js';
import {ExternalBrowser} from './external-browser.js';
import {externalLoginState} from './external-login.js';

const home = 'https://www.youtube.com/';
const families = ['chrome', 'edge'];
const closeFirst = '登录窗口仍在使用。请关闭该窗口，等待几秒再检测。无需关闭日常浏览器。';

// Edge can hand off the visible window to another process. Its launcher
// exiting is not evidence that the profile is free. Only check the presence
// of Chromium's profile lock. Never open, edit or remove the lock.
async function profileBusy(profile) {
  try {
    await fs.stat(path.join(profile,'lockfile'));
    return true;
  } catch (error) {
    if (error.code==='ENOENT') return false;
    if (['EBUSY','EPERM','EACCES'].includes(error.code)) return true;
    throw error;
  }
}

// Each account has a separate browser profile. Google sign-in is exclusively
// manual. No debugger, page hooks, credentials or user-provided launch flags.
export function youtubeLoginArgs(profile) {
  return ['--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', home];
}

export function youtubeHome(value) {
  try {
    const u = new URL(value);
    return u.origin === 'https://www.youtube.com' && !u.username && !u.password && u.pathname === '/';
  } catch { return false; }
}

function browserForProfile(directory, family, headless=false) {
  return new ExternalBrowser({managed:new ManagedBrowser({directory, family, headless})});
}

export class YouTubeLogin {
  constructor({directory, createBrowser = browserForProfile, launch = spawn, wait = delay}) {
    if (!path.isAbsolute(directory)) throw Error('YouTube 浏览器目录无效');
    Object.assign(this, {directory, createBrowser, launch, wait});
    this.profiles = new Map();
    this.busy = new Set();
  }
  profile(id, kind) {
    if (!id || typeof id !== 'string' || !families.includes(kind)) throw Error('请选择 Chrome 或 Edge');
    const key = createHash('sha256').update(id).digest('hex').slice(0, 32);
    const name = key + '/' + kind;
    if (!this.profiles.has(name)) {
      const folder = path.join(this.directory, key);
      const browser = this.createBrowser(folder, kind);
      this.profiles.set(name, {browser, folder, child:null});
    }
    return this.profiles.get(name);
  }
  browser(id, kind) {
    const entry = this.profile(id, kind);
    if (this.busy.has(id) || entry.child) throw Error(closeFirst);
    return entry.browser;
  }
  async exclusive(id, job) {
    if (this.busy.has(id)) throw Error('正在处理该账号，请稍候。');
    this.busy.add(id);
    try { return await job(); } finally { this.busy.delete(id); }
  }
  async requireClosed(entry,selected) {
    if (!entry.child) await this.releaseIdle(entry.browser,selected);
    for(let i=0;i<16;i++){
      if(!entry.child && !await profileBusy(selected.profile)) return;
      await this.wait(125);
    }
    throw Error(closeFirst);
  }
  // Only release an idle background worker belonging to this exact profile.
  // Never close a login window, a browsing tab or a personal Chrome instance.
  async releaseIdle(browser, selected) {
    const busy = '请先完成该账号的网页操作，关闭该账号的 YouTube 工作窗口后再登录。';
    if (browser.tabs.size || browser.connecting) throw Error(busy);
    const existing = await browser.managed.inspect(selected);
    if (!existing) return;
    if (!browser.connection?.connected) await browser.connect();
    const connection = browser.connection;
    if (connection?.socket?.url !== existing.socketURL) throw Error(busy);
    const {targetInfos} = await connection.send('Target.getTargets');
    if (!Array.isArray(targetInfos) || targetInfos.some(t => ['page','webview','app','tab'].includes(t.type)) || browser.tabs.size) throw Error(busy);
    await connection.send('Browser.close').catch(() => {});
    for (let i=0; i<50; i++) {
      if (!connection.connected && !await browser.managed.inspect(selected)) {
        await this.wait(300);
        return;
      }
      await this.wait(100);
    }
    throw Error(busy);
  }
  async open(id, requested) {
    return this.exclusive(id, async () => {
      if (requested != null && !families.includes(requested)) throw Error('请选择 Chrome 或 Edge');
      for (const kind of requested ? [requested] : families) {
        const entry = this.profile(id, kind);
        const selected = await entry.browser.managed.selection();
        if (!selected) continue;
        if (entry.child) throw Error('登录窗口已打开。' + closeFirst);
        await this.requireClosed(entry, selected);
        await fs.mkdir(selected.profile, {recursive:true});
        const child = this.launch(selected.executable, youtubeLoginArgs(selected.profile), {stdio:'ignore', detached:true, windowsHide:false});
        entry.child = child;
        const clear = () => { if (entry.child === child) entry.child = null; };
        child.once('exit', clear);
        await new Promise((resolve, reject) => {
          child.once('error', () => { clear(); reject(Error(selected.name + ' 未能启动，请检查浏览器安装或换用另一浏览器。')); });
          child.once('spawn', resolve);
        });
        child.unref?.();
        return {kind, name:selected.name};
      }
      throw Error(requested ? '未找到所选浏览器，请换用已安装的 Chrome 或 Edge。' : '未找到 Chrome 或 Edge，请安装官方浏览器后重试。');
    });
  }
  async verify(id, kind) {
    return this.exclusive(id, async () => {
      const entry = this.profile(id, kind);
      const selected = await entry.browser.managed.selection();
      if (!selected) throw Error('未找到该账号使用的浏览器，请换用已安装的 Chrome 或 Edge 登录。');
      await this.requireClosed(entry, selected);
      const browser = entry.checker = this.createBrowser(entry.folder,kind,true);
      let tab;
      try {
        tab = await browser.open(home, {platform:'YouTube', hidden:true, allowURL:youtubeHome, inspectOnly:true, timeoutMs:15000});
        const expression = '(' + externalLoginState.toString() + ')("YouTube")';
        for (let i=0; i<20; i++) {
          if (!youtubeHome(await tab.currentURL())) return false;
          const state = await tab.evaluate(expression);
          if (state?.authenticated === true) return true;
          if (state?.guest === true && i >= 3) return false;
          await this.wait(350);
        }
        return false;
      } catch {
        throw Error('暂时无法检测 YouTube 首页。请确认登录窗口已关闭且能访问 YouTube，再点「检测登录」。');
      } finally {
        if (tab && !tab.closed) await tab.close().catch(() => {});
        if (browser.connection?.connected) await this.releaseIdle(browser,selected).catch(() => {});
        await browser.close();
        entry.checker = null;
      }
    });
  }
  async close() {
    await Promise.allSettled([...this.profiles.values()].map(async ({browser,child,checker})=>{
      if (checker) await checker.close();
      try {
        if (!child && browser.connection?.connected) {
          await Promise.allSettled([...browser.tabs.values()].map(t=>t.close()));
          const selected = await browser.managed.selection();
          if (selected) await this.releaseIdle(browser,selected);
        }
      } finally {
        await browser.close();
      }
    }));
  }
}
