import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Engine, videoFormat } from '../electron/engine.js';

const bin = path.resolve('bin');
const ffmpeg = path.join(bin, 'ffmpeg/ffmpeg.exe');
const ffprobe = path.join(bin, 'ffmpeg/ffprobe.exe');
const worker = path.join(bin, 'wechat/download-link.cjs');
const hasTools = process.platform === 'win32' && [ffmpeg, ffprobe].every(file => fs.existsSync(file));
const render = (...args) => execFileSync(ffmpeg, ['-v', 'error', ...args], { windowsHide: true, timeout: 15000 });

test('1080p 选取横竖屏的短边，缺少宽高时只选择能确认符合上限的格式', {
  skip: !hasTools || !fs.existsSync(path.join(bin, 'yt-dlp.exe'))
}, () => {
  const cases = [
    [[1080, 1920], [480, 864]], [[1920, 1080], [854, 480]],
    [[1440, 2560], [1080, 1920]], [[2560, 1440], [1920, 1080]],
    [[undefined, 960]], [[960, undefined]], [[undefined, undefined], [640, 360]],
    [[0, 1920], [640, 360]], [[undefined, 1920], [640, 360]]
  ];
  const records = cases.map((pairs, i) => ({
    id: String(i), title: '示例', extractor: 'Generic',
    formats: pairs.map(([width, height], j) => ({
      width, height, format_id: `c${i}-f${j}`, ext: 'mp4', url: `http://127.0.0.1:1/${i}/${j}.mp4`
    }))
  }));
  const result = execFileSync(path.join(bin, 'yt-dlp.exe'), [
    '--ignore-config', '--no-warnings', '--simulate', '--no-check-formats', '--format', videoFormat('1080'),
    '--print', 'format_id', '--load-info-json', '-'
  ], { windowsHide: true, timeout: 30000, encoding: 'utf8', input: JSON.stringify(records) });
  assert.deepEqual(result.trim().split(/\s+/), ['c0-f0', 'c1-f0', 'c2-f1', 'c3-f1', 'c4-f0', 'c5-f0', 'c6-f1', 'c7-f1', 'c8-f1']);
  assert.equal(videoFormat('best'), 'bv*+ba/b');
});

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsha-integrity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

function tailFixture(t, frames) {
  const file = path.join(workspace(t), '下载.mp4');
  fs.writeFileSync(file, 'test');
  const engine = new Engine(bin);
  const calls = [];
  const responses = [];
  engine.probe = async (source, signal, fields, args) => {
    if (!args) return {
      format: { format_name: 'mov,mp4', duration: '3' },
      streams: [{ index: 1, codec_type: 'video', width: 160, height: 96, duration: '3', nb_frames: frames }]
    };
    assert.deepEqual(args.slice(0, 3), ['-select_streams', '1', '-count_packets']);
    calls.push(args);
    const next = responses.shift();
    if (typeof next === 'function') return next();
    return { streams: [{ nb_read_packets: next }] };
  };
  return { engine, file, calls, responses };
}

test('MP4 尾部定位偶发空读时，按实际完整包数复核小文件', async t => {
  const { engine, file, calls, responses } = tailFixture(t, '75');
  responses.push(undefined, '75');
  assert.equal((await engine.verify(file)).duration, 3);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].slice(3), ['-read_intervals', '2.000000%']);
  assert.equal(calls[1].includes('-read_intervals'), false);
});

test('尾部空读后全片只读到部分视频包时仍然失败，不信任文件头', async t => {
  const { engine, file, calls, responses } = tailFixture(t, '75');
  responses.push('0', '28', '75');
  await assert.rejects(engine.verify(file), /INVALID_MEDIA 视频数据包数量/);
  assert.equal(calls.length, 2);
});

test('帧数未知时仅定位尾部，持续空读有次数上限', async t => {
  const { engine, file, calls, responses } = tailFixture(t);
  responses.push(null, 'N/A', '0', '75');
  await assert.rejects(engine.verify(file), /INVALID_MEDIA 缺少视频尾部数据/);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(args => args.includes('-read_intervals')));
});

test('尾部空读复核可立即取消，校验中被改写的文件不会标为完成', async t => {
  const { engine, file, calls, responses } = tailFixture(t);
  const controller = new AbortController();
  responses.push(() => { setTimeout(() => controller.abort(), 10); return { streams: [] }; });
  await assert.rejects(engine.verify(file, controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, 1);
  responses.push(() => { fs.appendFileSync(file, 'x'); return { streams: [{ nb_read_packets: 5 }] }; });
  await assert.rejects(engine.verify(file), /INVALID_MEDIA 校验期间/);
  assert.equal(calls.length, 2);
});

test('真实 MP4 人为模拟首次尾部空读，顺序复核通过完整文件并拒绝半截文件', { skip: !hasTools }, async t => {
  const file = path.join(workspace(t), '完整性.mp4');
  render('-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=25', '-t', '3', '-c:v', 'mpeg4', '-movflags', '+faststart', file);
  const engine = new Engine(bin), probe = engine.probe.bind(engine);
  let counts = 0;
  engine.probe = (...args) => {
    if (args[3]?.includes('-read_intervals')) return { streams: [{}] };
    if (args[3]?.includes('-count_packets')) counts++;
    return probe(...args);
  };
  assert.equal((await engine.verify(file)).height, 96);
  assert.equal(counts, 1);
  fs.truncateSync(file, Math.floor(fs.statSync(file).size / 2));
  await assert.rejects(engine.verify(file), /INVALID_MEDIA/);
});

// No WeChat client, account, proxy or remote service is used by these tests.
async function transfer(dir, sample) {
  const script = 'global.fetch = async () => new Response(require("node:fs").readFileSync(process.argv[1])); require(process.argv[2]);';
  const child = spawn(process.execPath, ['-e', script, sample, worker], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true, timeout: 20000
  });
  let result, stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1500); });
  child.on('message', message => { if (message.completed || message.error) result = message; });
  child.send({
    url: 'https://finder.video.qq.com/fixture', ffmpeg,
    temporary: path.join(dir, 'task.part'), destination: path.join(dir, 'result.mp4')
  });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);
  return result;
}

test('视频号临时文件撞名时不会删除其他文件', async t => {
  const dir = workspace(t);
  const sample = path.join(dir, 'task.part');
  fs.writeFileSync(sample, '已有文件');
  assert.equal((await transfer(dir, sample)).error, 'EEXIST');
  assert.equal(fs.readFileSync(sample, 'utf8'), '已有文件');
  assert.equal(fs.existsSync(path.join(dir, 'result.mp4')), false);
});

test('真实微信下载组件只清理自己的临时文件，校验已有文件失败时保留原文件', { skip: !hasTools }, async t => {
  const dir = workspace(t);
  const sample = path.join(dir, 'sample.mp4'), dest = path.join(dir, 'result.mp4');
  render('-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10', '-t', '4', '-c:v', 'mpeg4', '-g', '10', '-movflags', '+faststart', sample);
  const engine = new Engine(bin);
  assert.equal((await transfer(dir, sample)).completed, true);
  assert.deepEqual(fs.readFileSync(dest), fs.readFileSync(sample));
  assert.equal(fs.existsSync(path.join(dir, 'task.part')), false);
  assert.equal((await engine.verify(dest)).height, 96);
  await assert.rejects(engine.verify(dest, undefined, true), /INVALID_MEDIA/);
  // Truncating this MP4 leaves a readable header claiming four seconds.
  fs.truncateSync(dest, Math.floor(fs.statSync(dest).size / 2));
  await assert.rejects(engine.verify(dest), /INVALID_MEDIA/);
  fs.writeFileSync(dest, '损坏的已有视频');
  await assert.rejects(engine.verify(dest), /INVALID_MEDIA/);
  assert.equal((await transfer(dir, sample)).error, 'WECHAT_INVALID_MEDIA');
  assert.equal(fs.readFileSync(dest, 'utf8'), '损坏的已有视频');
});

test('抖音模拟元数据经真实下载引擎合并本地音视频，保留中文、百分号与重试文件标识', {
  skip: !hasTools || !fs.existsSync(path.join(bin, 'yt-dlp.exe')), timeout: 60000
}, async t => {
  const dir = workspace(t);
  const video = path.join(dir, 'video.mp4'), audio = path.join(dir, 'audio.m4a');
  render('-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10', '-t', '1', '-c:v', 'mpeg4', video);
  render('-f', 'lavfi', '-i', 'sine=frequency=400', '-t', '1', '-c:a', 'aac', audio);
  const server = http.createServer((req, res) => {
    const file = req.url === '/video.mp4' ? video : audio;
    res.writeHead(200, { 'Content-Length': fs.statSync(file).size, 'Content-Type': file === video ? 'video/mp4' : 'audio/mp4' });
    fs.createReadStream(file).pipe(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const engine = new Engine(bin);
  const data = {
    id: '123', title: '100% 测试 %(title)s', channel_id: 'test', webpage_url: 'https://www.douyin.com/video/123',
    formats: [
      { url: base + '/video.mp4', format_id: 'video', ext: 'mp4', width: 160, height: 96, vcodec: 'mp4v', acodec: 'none' },
      { url: base + '/audio.m4a', format_id: 'audio', ext: 'm4a', vcodec: 'none', acodec: 'aac' }
    ]
  };
  engine.douyinBrowser = () => ({ videoInfo: async () => data, close() {} });
  const task = { id: 'original', fileId: 'new-file', options: { quality: 'best', force: true }, item: engine.item(data, data.webpage_url, '抖音') };
  const output = await engine.download(task, path.join(dir, '下载100%'), AbortSignal.timeout(45000), () => {});
  assert.ok(path.basename(output.filePath).includes('new-file-best-' + data.title));
  assert.equal((await engine.verify(output.filePath, undefined, true)).height, 96);
});
