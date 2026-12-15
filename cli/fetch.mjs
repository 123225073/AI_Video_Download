import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

// Keep untrusted share text out of the Windows command interpreter, process
// arguments and logs. Treat the entire stream as data, never as CLI options.
export async function readShare(stream) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > 65536) throw Error('分享文案超过 64 KiB');
    chunks.push(chunk);
  }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)).trim(); }
  catch { throw Error('请用 UTF-8 提供分享文案'); }
  if (!text || text.includes('\0')) throw Error('没有收到有效的分享文案');
  return text;
}

// Send a link exactly once. Subsequent requests only read the identified
// task. Keep its ID even if a caller disconnects during the final file check.
export async function fetchVideo(parsed, timeout, send) {
  const deadline = Date.now() + timeout;
  const { id, account, output, platform } = parsed.options;
  let taskId = id, reused = false, identity;
  const unavailable = (code, message, exitCode) => ({
    ok: false, command: 'fetch', error: { code, message }, exitCode,
    data: { ready: false, ...(taskId && { taskId }) }
  });
  while (Date.now() < deadline) {
    const request = taskId ? { command: 'fetch', options: { id: taskId, account, output, platform } } : parsed;
    let reply;
    try { reply = await send({ ...request, deadline }, Math.max(1, deadline - Date.now())); }
    catch (error) {
      if (error.code === 'TIMEOUT') break;
      return unavailable('SERVICE_UNAVAILABLE', '与下载器的连接中断，请先核对任务，勿重复提交', 1);
    }
    if (!reply || typeof reply.ok !== 'boolean') return unavailable('INVALID_RESPONSE', '下载器回执格式无效', 1);
    if (!reply.ok) {
      taskId ||= reply.error?.details?.taskId;
      return { ...reply, command: 'fetch', data: { ready: false, ...(taskId && { taskId }) } };
    }
    const data = reply.data;
    if (!data || typeof data.ready !== 'boolean' || (taskId && data.taskId !== taskId)) {
      return unavailable('INVALID_RESPONSE', '任务回执不匹配，请检查桌面端版本', 1);
    }
    if ((platform && data.platform !== platform) || (account && data.accountId !== account) ||
        (identity && (data.platform !== identity.platform || data.accountId !== identity.accountId))) {
      return unavailable('ACCOUNT_CHANGED', '任务来源或账号变化，已停止交接', 1);
    }
    identity ||= { platform:data.platform, accountId:data.accountId };
    if (data.ready && (data.state !== 'completed' || !Number.isSafeInteger(data.size) || data.size <= 0 ||
        !/^[a-f0-9]{64}$/.test(data.sha256) || typeof data.filePath !== 'string' || !path.isAbsolute(data.filePath))) {
      return unavailable('INVALID_RESPONSE', '回执缺少视频路径或文件校验结果', 1);
    }
    if (!data.ready && (!data.taskId || !['queued','downloading','processing','retry-wait'].includes(data.state))) {
      return unavailable('TASK_MISSING', '后台未返回有效任务', 1);
    }
    if (data.ready || parsed.options['no-wait']) {
      if (reused) data.reused = true;
      return reply;
    }
    taskId = data.taskId;
    reused ||= data.reused;
    await delay(Math.max(0, Math.min(500, deadline - Date.now())));
  }
  return unavailable('TIMEOUT', taskId ? '任务可能仍在执行，请用 fetch --id 查询，勿重新提交' : '等待超时，请先查询任务中心，勿重复提交', 3);
}
