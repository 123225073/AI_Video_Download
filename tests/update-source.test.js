import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkRelease, createUpdateFetch, downloadRelease } from '../electron/update-source.js';

const api = 'https://api.github.com/repos/123225073/AI_Video_Download/releases/latest';
const base = 'https://github.com/123225073/AI_Video_Download/releases';
const pathAtTag = base + '/download/v1.3.0/';
const signed = 'https://release-assets.githubusercontent.com/private?signature=example';
const name = 'FengshaVideoDownloader-1.3.0-setup.exe';
const bytes = Buffer.from('offline installer fixture');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const file = { name, size: bytes.length, digest: 'sha256:' + sha256, state: 'uploaded', browser_download_url: pathAtTag + name };
const info = { tag_name: 'v1.3.0', draft: false, prerelease: false, assets: [file], body: ' 升级说明 ' };
const release = { version: '1.3.0', name, tag: 'v1.3.0', notes: '升级说明', size: bytes.length, sha256 };
const redirect = location => new Response(null, { status: 302, headers: { location } });
const response = data => ({ fetch: async () => Response.json(data) });

function destination(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsha-update-source-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return path.join(dir, 'isolated.part');
}

test('按数字比较正式版本，内部构建不会退回同号公开版', async () => {
  const requests = [];
  const got = await checkRelease('1.2.0-local.5', {
    fetch: async (url, opts) => { requests.push([url, opts]); return Response.json(info); }
  });
  assert.deepEqual(got, release);
  assert.equal(requests.length, 1);
  const [[url, opts]] = requests;
  assert.equal(url, api);
  assert.equal(opts.credentials, 'omit');
  assert.equal(opts.redirect, 'manual');
  assert.equal(opts.cache, 'no-store');
  assert.equal(opts.method, 'GET');
  assert.equal(new Headers(opts.headers).has('authorization'), false);
  assert.equal(await checkRelease('1.2.0-local.5', response({ ...info, tag_name: 'v1.2.0' })), null);
  for (const current of ['1.3.0', '1.3.1', '1.10.0', '2.0.0']) assert.equal(await checkRelease(current, response(info)), null);
  for (const flag of ['draft', 'prerelease']) assert.equal(await checkRelease('1.2.0', response({ ...info, [flag]: true })), null);
});

test('拒绝伪造标签、仓库、文件名、重复附件、异常大小与校验值，不回退绕过', async () => {
  const cases = [{ tag_name: 'v1.3.0-rc.1' }, { tag_name: 'v1.03.0' }, { tag_name: 'v1.3.0/../' },
    { prerelease: null }, { assets: [file, file] }, ...[
      { name: name + '.zip' }, { browser_download_url: 'https://github.com/other/' + name },
      { size: 0 }, { size: 0.5 }, { size: 2 ** 32 }, { digest: 'sha256:missing' }, { state: 'new' }
    ].map(change => ({ assets: [{ ...file, ...change }] }))];
  for (const change of cases) {
    let calls = 0;
    await assert.rejects(checkRelease('1.2.0', {
      fetch: async () => { calls++; return Response.json({ ...info, ...change }); }
    }), /更新信息/);
    assert.equal(calls, 1);
  }
});

test('API 缺少摘要时只接收同标签下唯一匹配的 SHA256SUMS.txt 条目', async () => {
  for (const line of [sha256.toUpperCase() + '  ' + name, sha256 + ' *' + name, sha256 + '  wrong.exe', [1, 2].map(() => sha256 + '  ' + name).join('\n')]) {
    const calls = [];
    const check = checkRelease('1.2.0', {
      fetch: async url => {
        calls.push(url);
        return url === api ? Response.json({ ...info, assets: [{ ...file, digest: null }] }) : new Response(line + '\r\n');
      }
    });
    if (line.includes('\n') || line.includes('wrong')) await assert.rejects(check, /更新信息/);
    else assert.deepEqual(await check, release);
    assert.deepEqual(calls, [api, pathAtTag + 'SHA256SUMS.txt']);
  }
});

test('API 限流时以官方 latest 跳转锁定正式标签，并复核摘要和大小', async () => {
  const requests = [];
  const results = [new Response(null, { status: 403 }), redirect(base + '/tag/v1.3.0'),
    redirect(signed), new Response(sha256 + '  ' + name), redirect(signed),
    new Response(null, { headers: { 'Content-Length': bytes.length } })];
  const got = await checkRelease('1.2.0', {
    fetch: async (url, opts) => { requests.push([opts.method, url]); return results.shift(); }
  });
  assert.deepEqual(got, { ...release, notes: '' });
  assert.deepEqual(requests, [['GET', api], ['GET', base + '/latest'], ['GET', pathAtTag + 'SHA256SUMS.txt'],
    ['GET', signed], ['HEAD', pathAtTag + name], ['HEAD', signed]]);
  for (const tag of [base + '/tag/v1.3.0-alpha', 'https://github.com/other/releases/tag/v1.3.0']) {
    await assert.rejects(checkRelease('1.2.0', {
      fetch: async url => url === api ? new Response(null, { status: 503 }) : redirect(tag)
    }), /更新信息/);
  }
});

test('Electron 适配器只处理手动跳转，逐块写入并上报累计进度', async t => {
  const target = destination(t);
  const requests = [];
  const net = { request(params) {
    requests.push(params);
    const req = new EventEmitter();
    req.end = () => {
      if (requests.length === 1) {
        req.emit('redirect', 302, 'GET', signed);
        req.emit('error', Error('Redirect was cancelled'));
      } else {
        const stream = Readable.from([bytes.subarray(0, 4), bytes.subarray(4)]);
        req.emit('response', Object.assign(stream, { statusCode: 200, headers: { 'content-length': bytes.length } }));
      }
    };
    return req;
  } };
  const progress = [];
  await downloadRelease(release, target, { fetch: createUpdateFetch(net), onProgress: n => progress.push(n) });
  assert.deepEqual(requests.map(r => r.url), [pathAtTag + name, signed]);
  assert.ok(requests.every(r => r.redirect === 'manual' && r.credentials === 'omit' && r.cache === 'no-store'));
  assert.deepEqual(progress, [4, bytes.length]);
  assert.deepEqual(fs.readFileSync(target), bytes);
});

test('不接受任意主机、非 HTTPS、认证信息或过多跳转', async t => {
  const target = destination(t);
  for (const location of ['https://evil.test/file', 'https://release-assets.githubusercontent.com.evil.test/file',
    'http://objects.githubusercontent.com/file', 'https://token@objects.githubusercontent.com/file',
    'https://objects.githubusercontent.com:8443/file', 'file:///arbitrary', signed]) {
    let count = 0;
    await assert.rejects(downloadRelease(release, target, { fetch: async () => { count++; return redirect(location); } }), /不可信|跳转过多/);
    assert.equal(count, location === signed ? 4 : 1);
    assert.equal(fs.existsSync(target), false);
  }
});

test('截断、超长、错误的响应头、摘要不一致或 404 均清除未完成文件', async t => {
  const target = destination(t);
  for (const [result, expected] of [
    [new Response(bytes.subarray(1)), /大小/], [new Response(Buffer.concat([bytes, bytes])), /大小/],
    [new Response(bytes, { headers: { 'Content-Length': 1 } }), /大小/],
    [new Response(Buffer.alloc(bytes.length)), /SHA-256/], [new Response(null, { status: 404 }), /未找到/],
    [new Response(null), /未返回/], [new Response(bytes, { status: 206 }), /暂不可用/]
  ]) {
    await assert.rejects(downloadRelease(release, target, { fetch: async () => result }), expected);
    assert.equal(fs.existsSync(target), false);
  }
});

test('禁止覆盖目标文件，禁止相对路径及被替换的发布标签', async t => {
  const target = destination(t);
  fs.writeFileSync(target, 'original');
  let calls = 0;
  const options = { fetch: async () => { calls++; return new Response(bytes); } };
  await assert.rejects(downloadRelease(release, target, options), /无法保存/);
  await assert.rejects(downloadRelease(release, 'relative.exe', options), /更新信息/);
  await assert.rejects(downloadRelease({ ...release, tag: '../bad' }, target, options), /更新信息/);
  assert.equal(calls, 0);
  assert.equal(fs.readFileSync(target, 'utf8'), 'original');
});

test('主动取消中断无响应的请求和读到一半的流，错误不携带底层地址', async t => {
  const target = destination(t);
  const ctl = new AbortController();
  const hanging = checkRelease('1.2.0', { fetch: async () => new Promise(() => {}), signal: ctl.signal });
  ctl.abort(Error(signed));
  await assert.rejects(hanging, { message: '已取消更新' });
  const mid = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({ start(c) { c.enqueue(bytes.subarray(0, 2)); }, cancel() { cancelled = true; } });
  await assert.rejects(downloadRelease(release, target, {
    fetch: async () => new Response(body), signal: mid.signal, onProgress: () => setImmediate(() => mid.abort())
  }), /已取消/);
  assert.equal(cancelled, true);
  assert.equal(fs.existsSync(target), false);
  await assert.rejects(downloadRelease(release, target, {
    fetch: async () => { throw Error(signed); }
  }), { message: '无法连接更新服务，请检查网络后重试' });
  assert.equal(fs.existsSync(target), false);
});

test('超时后结束两种查询途径，避免启动时长时间等待网络', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const check = checkRelease('1.2.0', { fetch: async () => { calls++; return new Promise(() => {}); } });
  t.mock.timers.tick(10000);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(20000);
  await assert.rejects(check, /超时/);
  assert.equal(calls, 2);
});
