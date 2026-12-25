import { createHash } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

const repo = '123225073/AI_Video_Download';
const latestApi = 'https://api.github.com/repos/' + repo + '/releases/latest';
const releases = 'https://github.com/' + repo + '/releases';
const assetHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);
const versionPattern = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
const maxSize = 2 * 1024 ** 3;
const invalid = '更新信息不完整或不可信，请稍后重试';
const sizeError = '安装包大小不符，已停止更新';
const digestError = '安装包 SHA-256 校验失败，已停止更新';
class UpdateError extends Error {}
class Unavailable extends UpdateError {}

// Electron 40 net.fetch throws on manual redirects. net.request exposes the
// location before following, so each signed asset hop can be checked first.
export function createUpdateFetch(net) {
  return (url, { method, headers, signal }) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = net.request({
      url, method, headers, redirect: 'manual', credentials: 'omit', cache: 'no-store',
      referrerPolicy: 'no-referrer', bypassCustomProtocolHandlers: true
    });
    const abort = () => { request.abort(); reject(signal.reason); };
    const done = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    request.on('error', error => { done(); reject(error); });
    request.once('redirect', (status, _, location) => {
      done();
      // Do not call followRedirect(). Electron cancels this hop automatically.
      resolve({ status, headers: new Headers({ location }) });
    });
    request.once('response', response => {
      response.once('end', done);
      response.once('error', done);
      response.once('aborted', () => response.destroy(new Error('aborted')));
      resolve({ status: response.statusCode, headers: new Headers(response.headers), body: Readable.toWeb(response) });
    });
    request.end();
  });
}

function newer(tag, current) {
  const version = typeof tag === 'string' && tag.replace(/^v/, '');
  if (!version || !versionPattern.test(version)) throw new UpdateError(invalid);
  const next = version.split('.').map(Number);
  const local = current.split('.').map(Number);
  const change = next.findIndex((part, i) => part !== local[i]);
  return change !== -1 && next[change] > local[change] ? version : null;
}

const fileName = version => 'FengshaVideoDownloader-' + version + '-setup.exe';
const assetUrl = (tag, name) => releases + '/download/' + tag + '/' + name;
const validSize = size => Number.isSafeInteger(size) && size > 0 && size <= maxSize;
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const redirected = response => [301, 302, 303, 307, 308].includes(response.status);
const discard = response => { response.body?.cancel().catch(() => {}); };

async function timed({ fetch, signal: external }, timeout, work, downloading = false) {
  const controller = new AbortController();
  const signal = external ? AbortSignal.any([external, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), timeout);
  const limit = downloading && setTimeout(() => controller.abort(), 4 * 60 * 60 * 1000);
  try {
    signal.throwIfAborted();
    const value = await work({ fetch, signal, timer });
    signal.throwIfAborted();
    return value;
  } catch (error) {
    if (external?.aborted) throw new UpdateError('已取消更新');
    if (signal.aborted) throw new Unavailable('连接更新服务超时，请稍后重试');
    if (error instanceof UpdateError) throw error;
    if (error.code === 'ENOSPC') throw new UpdateError('磁盘空间不足，请清理后重试');
    if (['EACCES', 'EPERM', 'EEXIST', 'ENOENT'].includes(error.code)) throw new UpdateError('无法保存安装包，请稍后重试');
    throw new Unavailable('无法连接更新服务，请检查网络后重试');
  } finally {
    clearTimeout(timer);
    clearTimeout(limit);
  }
}

async function request({ fetch, signal }, url, method = 'GET') {
  signal.throwIfAborted();
  let cancel;
  const interrupted = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    const response = await Promise.race([interrupted, fetch(url, {
      method, signal, redirect: 'manual', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { Accept: url === latestApi ? 'application/vnd.github+json' : '*/*', 'User-Agent': 'FengshaVideoDownloader' }
    })]);
    if (response.redirected) { discard(response); throw new UpdateError(invalid); }
    if (response.status === 200) return response;
    discard(response);
    if (redirected(response)) return response;
    if (response.status === 404) throw new Unavailable('未找到正式版或对应安装包，请稍后重试');
    if ([403, 429].includes(response.status)) throw new Unavailable('更新服务暂时限流，请稍后重试');
    throw new Unavailable('更新服务暂不可用，请稍后重试');
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

async function asset(ctx, tag, name, method) {
  let url = assetUrl(tag, name);
  for (let hop = 0; hop <= 3; hop++) {
    const response = await request(ctx, url, method);
    if (!redirected(response)) return response;
    const location = response.headers.get('location');
    if (!URL.canParse(location)) throw new UpdateError(invalid);
    const target = new URL(location);
    if (target.protocol !== 'https:' || target.port || target.username || target.password || target.hash ||
        !assetHosts.has(target.hostname)) throw new UpdateError('安装包下载地址不可信，已停止更新');
    url = target.href;
  }
  throw new UpdateError('安装包下载跳转过多，请稍后重试');
}

async function consume({ signal }, response, maxBytes, write) {
  if (!response.body) throw new Unavailable('更新服务未返回内容，请稍后重试');
  const reader = response.body.getReader();
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let total = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) return total;
      total += value.byteLength;
      if (total > maxBytes) throw new UpdateError(sizeError);
      if (value.byteLength) await write(value, total);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

async function text(ctx, response, maxBytes) {
  const chunks = [];
  await consume(ctx, response, maxBytes, bytes => chunks.push(bytes));
  return Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
}

async function checksum(ctx, tag, name) {
  const sums = await text(ctx, await asset(ctx, tag, 'SHA256SUMS.txt'), 64 * 1024);
  const matches = sums.split(/\r?\n/).map(line => /^([a-f\d]{64}) [ *](.+)$/i.exec(line)).filter(m => m?.[2] === name);
  if (matches.length !== 1) throw new UpdateError(invalid);
  return matches[0][1].toLowerCase();
}

async function viaApi(ctx, current) {
  const response = await request(ctx, latestApi);
  if (redirected(response)) throw new UpdateError(invalid);
  const info = JSON.parse(await text(ctx, response, 2 * 1024 ** 2));
  if (info?.draft === true || info?.prerelease === true) return null;
  if (info?.draft !== false || info?.prerelease !== false) throw new UpdateError(invalid);
  const tag = info.tag_name;
  const version = newer(tag, current);
  if (!version) return null;
  const name = fileName(version);
  const files = Array.isArray(info.assets) && info.assets.filter(a => a?.name === name);
  if (files.length !== 1) throw new UpdateError(invalid);
  const file = files[0];
  if (!validSize(file.size) || file.browser_download_url !== assetUrl(tag, name) ||
      (file.state != null && file.state !== 'uploaded')) throw new UpdateError(invalid);
  const sha256 = file.digest == null ? await checksum(ctx, tag, name) : /^sha256:([a-f\d]{64})$/i.exec(file.digest)?.[1];
  if (!isDigest(sha256)) throw new UpdateError(invalid);
  const notes = typeof info.body === 'string' ? info.body.trim().slice(0, 2000) : '';
  return { version, name, size: file.size, sha256: sha256.toLowerCase(), notes, tag };
}

// GitHub's public /latest points at the latest stable release. Pin both
// subsequent requests to that tag, never to a moving "latest/download" URL.
async function viaWebsite(ctx, current) {
  const response = await request(ctx, releases + '/latest');
  const location = response.headers.get('location');
  const prefix = releases + '/tag/';
  if (!redirected(response) || !location?.startsWith(prefix)) { discard(response); throw new UpdateError(invalid); }
  const tag = location.slice(prefix.length);
  const version = newer(tag, current);
  if (!version) return null;
  const name = fileName(version);
  const sha256 = await checksum(ctx, tag, name);
  const head = await asset(ctx, tag, name, 'HEAD');
  const size = Number(head.headers.get('content-length'));
  discard(head);
  if (!validSize(size)) throw new UpdateError(invalid);
  return { version, name, size, sha256, notes: '', tag };
}

export async function checkRelease(currentVersion, options) {
  // Local builds include changes made after the public version of that number.
  const current = typeof currentVersion === 'string' && currentVersion.replace(/-local\.\d+$/, '');
  if (!versionPattern.test(current)) throw new UpdateError('当前版本号无效，无法检查更新');
  try {
    return await timed(options, 10000, ctx => viaApi(ctx, current));
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error;
    return timed(options, 20000, ctx => viaWebsite(ctx, current));
  }
}

export async function downloadRelease(release, destination, options) {
  const { version, tag, name, size, sha256 } = release ?? {};
  if (typeof destination !== 'string' || !path.isAbsolute(destination) || typeof version !== 'string' ||
      !versionPattern.test(version) || ![version, 'v' + version].includes(tag) || name !== fileName(version) ||
      !validSize(size) || !isDigest(sha256)) throw new UpdateError(invalid);
  let created = false;
  try {
    await timed(options, 60000, async ctx => {
      const file = await open(destination, 'wx', 0o600);
      created = true;
      try {
        const response = await asset(ctx, tag, name);
        const length = response.headers.get('content-length');
        if (length !== null && Number(length) !== size) { discard(response); throw new UpdateError(sizeError); }
        const hash = createHash('sha256');
        const received = await consume(ctx, response, size, async (chunk, count) => {
          ctx.timer.refresh();
          await file.writeFile(chunk);
          hash.update(chunk);
          options.onProgress?.(count);
        });
        if (received !== size || (await file.stat()).size !== size) throw new UpdateError(sizeError);
        if (hash.digest('hex') !== sha256.toLowerCase()) throw new UpdateError(digestError);
      } finally {
        await file.close();
      }
    }, true);
  } catch (error) {
    if (created) await unlink(destination).catch(() => {});
    throw error;
  }
}
