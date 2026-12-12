import test from 'node:test';
import assert from 'node:assert/strict';
import { command } from '../electron/process-output.js';

test('媒体信息用标准输入完整传递中文和长文本，不放在可见命令参数里', async () => {
  const input = JSON.stringify({ title: '风沙', value: '私有测试值'.repeat(50000) });
  const script = `
    const data = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    process.stdout.write(JSON.stringify([data.title, data.value.length, process.argv.length]));
  `;
  const output = await command(process.execPath, ['-e', script], { input });
  assert.deepEqual(JSON.parse(output), ['风沙', 250000, 1]);
});

test('下载组件提前退出、被取消或超时都不会因断管导致主进程退出', async () => {
  const input = 'x'.repeat(8 * 1024 * 1024);
  await assert.rejects(command(process.execPath, ['-e', 'process.exit(7)'], { input }), /退出：7/);
  const hang = ['-e', 'setTimeout(()=>{}, 15000)'];
  const controller = new AbortController();
  const pending = command(process.execPath, hang, { input, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /CANCELLED/);
  await assert.rejects(command(process.execPath, hang, { input, timeout: 150 }), /timed out/);
});

test('下载工具分段写入中文路径和多行进度时按完整行读取', async () => {
  const lines = [];
  const script = `
    const bytes = Buffer.from('媒体.mp4');
    process.stdout.write(bytes.subarray(0, 1));
    process.stderr.write('进度 1\\n进');
    setTimeout(() => {
      process.stdout.write(bytes.subarray(1));
      process.stderr.write('度 2\\n进度 3');
    }, 100);
  `;
  const output = await command(process.execPath, ['-e', script], { onLine: line => lines.push(line) });
  assert.equal(output, '媒体.mp4');
  assert.deepEqual(lines.sort(), ['媒体.mp4', '进度 1', '进度 2', '进度 3'].sort());
});

test('长下载只流式处理进度，不占用解析清单的输出限额', async () => {
  let lines = 0;
  const script = "process.stdout.end(('x'.repeat(32767) + '\\n').repeat(800))";
  const output = await command(process.execPath, ['-e', script], { collectOutput: false, onLine: () => { lines++; } });
  assert.equal(lines, 800);
  assert.equal(output, '');
});
