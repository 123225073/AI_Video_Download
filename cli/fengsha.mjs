#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { parseArgs, usage } from './options.mjs';
import { operations, operationArgs } from './operations.mjs';
import { request } from './protocol.mjs';
import { readShare, fetchVideo } from './fetch.mjs';
import { storagePaths, prepareDataDirectory } from './storage-paths.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packaged = fs.existsSync(path.join(root, 'app.asar'));
const defaultDirectory = () => storagePaths({ packaged, executable: path.resolve(root, '..', 'FengshaVideoDownloader.exe'), sourceRoot: root }).dataDirectory;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let parsed, directory;
function remaining(deadline, limit) {
  const ms = deadline - Date.now();
  if (ms <= 0) throw Object.assign(Error('等待超时，尚未提交下载任务'), { code: 'TIMEOUT', exitCode: 3 });
  return Math.min(ms, limit);
}
async function connect(deadline = Infinity) {
  try { return await request(directory, { command: 'service' }, remaining(deadline, 10000)); }
  catch (error) {
    if (!['SERVICE_UNAVAILABLE', 'ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
  }
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  let executable, args;
  if (packaged) { executable = path.resolve(root, '..', 'FengshaVideoDownloader.exe'); args = []; }
  else { executable = createRequire(import.meta.url)('electron'); args = [root]; }
  remaining(deadline, 45000);
  const child = spawn(executable, [...args, '--agent-background', '--agent-data-dir', directory], { env, windowsHide: true, detached: true, stdio: 'ignore' });
  let spawnError; child.on('error', e => { spawnError = e; }); child.unref();
  const startupDeadline = Date.now() + 45000;
  while (Date.now() < startupDeadline) {
    if (spawnError) throw spawnError;
    await delay(remaining(deadline, 250));
    const budget = remaining(deadline, 2000);
    try { return await request(directory, { command: 'service' }, budget); }
    catch (e) { if (!['SERVICE_UNAVAILABLE', 'ENOENT', 'ECONNREFUSED', 'TIMEOUT'].includes(e.code)) throw e; }
  }
  throw Object.assign(new Error('后台启动失败或当前桌面版本不支持 CLI；请更新版本并在软件「帮助与使用说明」中查阅安装章节'), { code: 'STARTUP_FAILED' });
}
async function run() {
  try { parsed = parseArgs(process.argv.slice(2)); } catch (e) { e.exitCode = 2; e.code = 'INVALID_ARGUMENT'; throw e; }
  const manual = packaged ? path.join(root,'使用说明.md') : path.join(root,'docs','使用说明.md');
  if (parsed.command === 'help') return { ok: true, data: { ...usage(), manual } };
  if (parsed.command === 'version') {
    const metadata = packaged ? JSON.parse(fs.readFileSync(path.join(root, 'cli', 'version.json'), 'utf8')) : JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    return { ok: true, data: { name: 'fengsha-cli', version: metadata.version } };
  }
  if (parsed.command === 'capabilities') {
    const { commands, loginPolicy } = usage();
    if (['accounts','fetch'].includes(parsed.source)) return {ok:true,data:{name:parsed.source,usage:commands[parsed.source],loginPolicy,manual}};
    if (parsed.source && !Object.hasOwn(operations, parsed.source)) throw Object.assign(Error('未知操作'), {code:'INVALID_ARGUMENT',exitCode:2});
    return {ok:true,data:parsed.source ? {name:parsed.source,parameters:operations[parsed.source]} : {operations,commands,loginPolicy,manual}};
  }
  const timeout = (parsed.options.timeout || 3600) * 1000;
  const fetchDeadline = parsed.command === 'fetch' ? Date.now() + timeout : undefined;
  if (parsed.command === 'fetch' && parsed.options.input === '-') {
    const timer = setTimeout(() => process.stdin.destroy(Object.assign(Error('等待标准输入超时，未提交下载'), {code:'TIMEOUT',exitCode:3})), timeout);
    try { parsed.source = await readShare(process.stdin); delete parsed.options.input; }
    catch (error) { if (error.code === 'TIMEOUT') throw error; throw Object.assign(error,{code:'INVALID_ARGUMENT',exitCode:2}); }
    finally { clearTimeout(timer); }
  }
  if (parsed.command === 'call') {
    try {
      let input = {};
      if (parsed.options.input) {
        const bytes = fs.readFileSync(parsed.options.input === '-' ? 0 : parsed.options.input);
        if (bytes.length > 1000000) throw Error('参数文件过大，请分批提交');
        try { input = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); }
        catch { throw Error('参数必须为有效 UTF-8 JSON 对象'); }
      }
      operationArgs(parsed.source,input);
      for (const field of operations[parsed.source]) {
        if (!input[field.name]) continue;
        if (field.type === 'path') input[field.name] = path.resolve(input[field.name]);
        if (field.type === 'files') input[field.name] = input[field.name].map(file => path.resolve(file));
      }
      parsed.input = input;
    } catch (error) { throw Object.assign(error,{code:'INVALID_ARGUMENT',exitCode:2}); }
  }
  directory = path.resolve(parsed.options['data-dir'] || (process.env.FENGSHA_TEST_MODE === '1' && process.env.FENGSHA_TEST_DATA) || defaultDirectory());
  prepareDataDirectory(directory);
  if (parsed.options.output) parsed.options.output = path.resolve(parsed.options.output);
  if (parsed.options.file) parsed.options.file = path.resolve(parsed.options.file);
  if (parsed.options.list) {
    // A newly exported list may still be locked or temporarily unreadable.
    // Retry reads only, never a request that could have enqueued a task.
    let manifest;
    for (const wait of [0, 150, 450, 1000, 1500, 1500, 1800, 2100]) {
      if (wait) await delay(wait);
      try {
        const data = fs.readFileSync(path.resolve(parsed.options.list), 'utf8').replace(/^\uFEFF/, '');
        if (data.startsWith('%TSD-Header') || !data.trim()) continue;
        manifest = JSON.parse(data);
        break;
      } catch (error) {
        if (!['EACCES','EBUSY','EPERM'].includes(error.code)) break;
      }
    }
    if (!manifest || typeof manifest !== 'object') throw Object.assign(new Error('清单文件不可读或不是有效的 UTF-8 JSON 对象或数组'), { code: 'INVALID_MANIFEST', exitCode: 2 });
    parsed.items = Array.isArray(manifest) ? manifest : manifest.data?.items || manifest.items;
    if (!Array.isArray(parsed.items)) throw Object.assign(new Error('清单需为数组或包含 items；可直接保存 inspect / creator 的 JSON 输出'), { code: 'INVALID_MANIFEST', exitCode: 2 });
  }
  const ready = await connect(fetchDeadline); if (!ready.ok) return ready;
  if (parsed.command === 'fetch') return fetchVideo(parsed, remaining(fetchDeadline, timeout), (payload, ms) => request(directory, payload, ms));
  const deadline = Date.now() + timeout;
  if (parsed.command === 'download') parsed.deadline = deadline;
  let result = await request(directory, parsed, timeout);
  if (parsed.command !== 'download' || (!result.ok && !result.data?.partial) || parsed.options['no-wait'] || !result.data?.added?.length) return result;
  const ids = new Set(result.data.added), enqueue = result.data;
  while (Date.now() < deadline) {
    let reply;
    try { reply = await request(directory, { command: 'tasks' }, Math.max(1, Math.min(30000, deadline - Date.now()))); }
    catch (error) { if (error.code === 'TIMEOUT') break; throw error; }
    if (!reply.ok) return { ...reply, data: { ...enqueue } };
    const tasks = reply.data.tasks.filter(t => ids.has(t.id));
    if (tasks.length !== ids.size) return { ok: false, error: { code: 'TASK_MISSING', message: '部分任务记录缺失，请查询任务状态' }, data: { ...enqueue, tasks }, exitCode: 1 };
    if (tasks.every(t => ['completed', 'failed', 'cancelled', 'paused'].includes(t.status))) {
      const ok = result.ok && tasks.every(t => t.status === 'completed');
      const files = [...(enqueue.files || []), ...tasks.filter(t => t.status === 'completed').map(t => ({ taskId: t.id, filePath: t.filePath, size: t.size, duration: t.duration }))];
      return { ok, command: 'download', data: { ...enqueue, tasks, files }, ...(ok ? {} : { error: result.error || { code: 'DOWNLOAD_INCOMPLETE', message: '部分任务未完成，请根据任务状态处理后重试' }, exitCode: 4 }) };
    }
    await delay(Math.max(0, Math.min(500, deadline - Date.now())));
  }
  return { ok: false, command: 'download', error: { code: 'TIMEOUT', message: '等待超时；任务继续在后台执行，请查询 tasks，不要重复提交' }, data: enqueue, exitCode: 3 };
}
try {
  const result = await run(); process.stdout.write(JSON.stringify(result) + '\n'); process.exitCode = result.ok ? 0 : result.exitCode || 1;
} catch (e) {
  // No raw service response, token, cookie or command URL is printed on failures.
  const message = String(e.message).replace(/https?:\/\/\S+/g, '[链接已隐藏]').replace(/(cookie|authorization|token)[=: ].*/ig, '$1=[已隐藏]');
  const failedFetch = parsed?.command === 'fetch' ? { command: 'fetch', data: { ready:false, ...(parsed.options.id && {taskId:parsed.options.id}) } } : {};
  process.stdout.write(JSON.stringify({ ok: false, ...failedFetch, error: { code: e.code || 'CLI_FAILED', message }, exitCode: e.exitCode || 1 }) + '\n'); process.exitCode = e.exitCode || 1;
}
