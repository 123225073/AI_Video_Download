import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { checkRelease, downloadRelease } from './update-source.js';

export async function verifyInstaller(file, release, signal) {
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.size !== release.size) throw Error('安装包大小不符，已停止更新');
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
  if (hash.digest('hex') !== release.sha256) throw Error('安装包 SHA-256 校验失败，已停止更新');
}

function reason(error) {
  if (error?.code === 'ENOSPC') return '磁盘空间不足，请释放空间后重试。';
  // Never forward local paths, proxy diagnostics or signed asset URLs to the UI.
  return /^[\u4e00-\u9fff][\u4e00-\u9fff ，。、：SHA256-]{1,100}$/u.test(error?.message)
    ? error.message : '更新未完成，请检查网络、磁盘空间和安装权限后重试。';
}

// Each instance belongs to the desktop main process. No URL, path or version from IPC.
export function createUpdater({ currentVersion, directory, fetch, notify, blocked, install,
  check = checkRelease, download = downloadRelease }) {
  let state = { currentVersion, phase: 'idle' };
  let release, controller, folder, file, started, disposed;
  function publish(phase, extra = {}) {
    state = { currentVersion, phase, ...(release && { version:release.version, size:release.size,
      notes:release.notes }), checkedAt:state.checkedAt, ...extra };
    if (!disposed) notify(state);
    return state;
  }
  function cleanup() {
    if (!folder) return;
    for (const name of [file, file + '.part']) {
      try { fs.unlinkSync(name); } catch { /* missing or in use */ }
    }
    try { fs.rmdirSync(folder); } catch { /* leave unrelated files intact */ }
    folder = file = undefined;
  }
  async function checkNow() {
    if (disposed || controller || ['installing','ready'].includes(state.phase)) return state;
    release = null;
    controller = new AbortController();
    publish('checking');
    try {
      release = await check(currentVersion, { fetch, signal:controller.signal });
      return publish(release ? 'available' : 'current', {checkedAt:Date.now()});
    } catch (error) {
      return publish('error', {message:reason(error)});
    } finally { controller = null; }
  }
  async function start() {
    if (disposed || !release || controller || !['available','ready','error'].includes(state.phase)) return state;
    controller = new AbortController();
    const {signal} = controller;
    try {
      if (!file) {
        publish('downloading', {received:0});
        await fs.promises.mkdir(directory, {recursive:true});
        folder = await fs.promises.mkdtemp(path.join(directory, 'setup-'));
        file = path.join(folder, release.name);
        let last = 0;
        await download(release, file + '.part', {fetch, signal, onProgress(received) {
          if (Date.now() - last < 160 && received < release.size) return;
          last = Date.now();
          publish('downloading', {received});
        }});
        signal.throwIfAborted();
        await fs.promises.rename(file + '.part', file);
      }
      publish('verifying');
      await verifyInstaller(file, release, signal);
      signal.throwIfAborted();
      const message = blocked();
      if (message) return publish('ready', {message});
      publish('installing');
      const deferred = await install(file, release);
      if (deferred) return publish('ready', {message:deferred});
      return state;
    } catch (error) {
      cleanup();
      return signal.aborted ? publish('available', {message:'下载已取消。'}) :
        publish('error', {message:reason(error), canInstall:true});
    } finally { controller = null; }
  }
  return {
    status: () => state, check: checkNow, install: start,
    cancel() {
      if (state.phase === 'downloading') controller.abort();
      return state;
    },
    onVisible(delay = 1800) {
      if (started || disposed) return;
      started = setTimeout(() => { if (state.phase === 'idle') void checkNow(); }, delay);
    },
    close() {
      disposed = true;
      clearTimeout(started);
      if (state.phase === 'installing') return;
      if (controller) controller.abort();
      else cleanup();
    }
  };
}
