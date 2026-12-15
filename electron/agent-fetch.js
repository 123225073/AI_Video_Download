import { checkVideoOptions } from '../cli/options.mjs';
import { classifyError, linksFromText, mediaKey, platformOf, validSource } from './core.js';
import { collectorSession, guestSession, sameVideoSession, videoSession } from './agent-session.js';
import { localDirectory, verifiedVideo } from './agent-file.js';
import { reusableMediaSize } from './queue.js';

const fail = (code, message, exitCode = 1) => Object.assign(Error(message), { code, exitCode });
const timeout = () => fail('TIMEOUT', '等待超时，请核对任务状态后再操作', 3);
const changed = () => fail('ACCOUNT_CHANGED', '当前账号或登录状态已变更，请重新运行 accounts 后再提交');
const login = () => fail('LOGIN_REQUIRED', '请先在下载器的账号管理中登录所选平台，并完成登录检测');

// Return actionable, bounded errors, never the site's raw response or a
// private playback URL. Only the desktop process handles session material.
function classified(category) {
  const errors = {
    'account-changed': changed(),
    'login-pending': fail('LOGIN_PENDING', '请完成或取消桌面端正在进行的登录'),
    'wechat-connect': fail('WECHAT_CONNECT_REQUIRED', '请先在桌面端连接电脑微信，再提交该视频号链接'),
    auth: login(), verification: fail('VERIFICATION_REQUIRED', '平台要求本人验证，请在官方页面处理后重试'),
    restricted: fail('RESTRICTED', '该内容受访问限制，无法下载'),
    'rate-limit': fail('RATE_LIMITED', '平台暂时限制了请求，请稍后再试'),
    unavailable: fail('UNAVAILABLE', '链接已失效或视频不可用'),
    network: fail('NETWORK_ERROR', '平台连接失败，请检查网络后再试'),
    merge: fail('FILE_INVALID', '文件校验未通过，请检查原文件或用 --force 重新下载'),
    disk: fail('DISK_FULL', '保存空间不足'), permission: fail('OUTPUT_DENIED', '无法写入目标目录'),
    binary: fail('COMPONENT_MISSING', '下载组件不可用，请检查安装或在设置中检测环境')
  };
  return Object.hasOwn(errors, category) ? errors[category] : fail('DOWNLOAD_FAILED', '未取得可用视频，请核对链接和平台登录状态');
}

function oneLink(text) {
  const urls = linksFromText(text);
  if (urls.length !== 1) throw fail('SINGLE_VIDEO_REQUIRED', '请只提供一条视频分享链接。批量或合集请先 inspect', 2);
  const url = urls[0];
  try {
    validSource(url);
    const u = new URL(url);
    if (platformOf(url) !== '测试媒体' && (u.port || u.protocol !== 'https:')) throw Error();
    if (platformOf(url) === '视频号') {
      const share = u.hostname === 'weixin.qq.com' && /^\/sph\/[\w-]{1,100}\/?$/.test(u.pathname);
      const preview = u.hostname === 'channels.weixin.qq.com' && u.pathname === '/finder-preview/pages/sph';
      const feed = u.hostname === 'channels.weixin.qq.com' && u.pathname === '/web/pages/feed' && u.searchParams.has('oid');
      if (!share && !preview && !feed) throw Error();
    }
  } catch { throw fail('INVALID_LINK', '请输入受支持平台的 HTTPS 视频分享链接', 2); }
  return url;
}

function checkBinding(options, platform, accountId) {
  if (options.platform && options.platform !== platform) throw fail('PLATFORM_MISMATCH', '链接或任务与指定平台不一致', 2);
  if (options.account && options.account !== accountId) throw fail('ACCOUNT_MISMATCH', '指定账号与当前账号或任务不一致，未自动切换账号', 2);
}

function requireSession(binding, options, link, engine) {
  checkBinding(options, binding.platform, binding.id);
  const wechat = binding.platform === '视频号';
  const collected = wechat && new URL(link).pathname === '/web/pages/feed';
  if (collected) {
    if (options.account) throw fail('ACCOUNT_MISMATCH', '该链接使用电脑微信连接，不能用网页账号 ID 指定微信身份', 2);
    return;
  }
  if (binding.state === 'pending') throw fail('LOGIN_PENDING', '请完成或取消桌面端正在进行的登录');
  if (binding.mode === 'web_only' && options.account) throw fail('WEB_LOGIN_ONLY', '该账号仅确认了网页登录，下载引擎不能使用它');
  if (binding.state !== 'saved' && (options.account || binding.platform === '抖音' || wechat)) {
    if (wechat && !options.account && !binding.synced && engine.wechat?.connection?.status?.().phase === 'connected') return;
    throw login();
  }
}

// Legacy desktop records without a download identity and a known hash are
// never handed to an agent as proof of this request.
export function matchesAgentMedia(media, binding, quality, accounts) {
  return !!media?.agentSession && media.agentSession.platform === binding.platform &&
    media.agentSession.mode === binding.mode && media.agentSession.id === binding.id &&
    (media.accountId || null) === binding.id && quality === media.quality &&
    /^[a-f0-9]{64}$/.test(media.sha256) && sameVideoSession(accounts, media.agentSession) &&
    reusableMediaSize(media) > 0;
}

async function finish(record, data, engine, options, deadline) {
  try {
    const file = await verifiedVideo(record, engine, options.output, deadline);
    return { ...data, state: 'completed', ready: true, ...file };
  } catch (error) {
    if (['FILE_CHANGED', 'FILE_INVALID', 'OUTPUT_CONFLICT', 'OUTPUT_INVALID'].includes(error.code)) throw error;
    if (['AbortError','TimeoutError'].includes(error.name) || Date.now() >= deadline) throw timeout();
    if (error.code === 'ENOENT') throw fail('FILE_MISSING', '文件已移走或丢失，请核对媒体库');
    if (['ENOTDIR','EISDIR','EROFS'].includes(error.code)) throw fail('OUTPUT_INVALID', '目标目录不可用');
    throw classified(classifyError(error.code || error.message).category);
  }
}

async function taskResult(task, engine, options, deadline, reused) {
  if (!task) throw fail('TASK_MISSING', '任务已移除或不存在，请核对任务 ID', 2);
  const accountId = task.item.acquisition === 'wechat-collector' ? null : task.item.accountId || null;
  checkBinding(options, task.item.platform, accountId);
  if (task.agentSession && task.agentSession.id !== accountId) throw changed();
  const data = { taskId: task.id, platform: task.item.platform, accountId,
    downloadMode: task.agentSession?.mode, state: task.status, ready: false, reused };
  if (task.status === 'completed') {
    if (!task.agentSession || !/^[a-f0-9]{64}$/.test(task.sha256)) {
      throw fail('TASK_UNVERIFIED', '该任务没有下载时的账号绑定或文件校验值，请使用原始链接重新提交', 4);
    }
    return finish(task, data, engine, options, deadline);
  }
  if (['queued','downloading','processing','retry-wait'].includes(task.status)) {
    if (!task.agentSession) throw fail('TASK_CONFLICT', '该任务未绑定下载身份，请先到任务中心核对');
    return data;
  }
  if (task.status === 'paused') throw fail('TASK_PAUSED', '任务已暂停，确认后再继续', 4);
  if (task.status === 'cancelled') throw fail('TASK_CANCELLED', '任务已取消', 4);
  throw Object.assign(classified(task.error?.category), { exitCode: 4 });
}

export async function fetchForAgent({ source, options = {}, deadline }, { accounts, engine, parse, store, queue, busy }) {
  try { checkVideoOptions('fetch', source, options); }
  catch { throw fail('INVALID_ARGUMENT', 'fetch 参数无效，请查看 help', 2); }
  if (options.input) throw fail('INVALID_ARGUMENT', '请通过 CLI 读取标准输入', 2);
  deadline = Number.isSafeInteger(deadline) ? Math.min(deadline, Date.now() + 86400000) : Date.now() + 3600000;
  if (Date.now() >= deadline) throw timeout();
  let taskId = options.id;
  try {
    if (options.output) options.output = localDirectory(options.output);
    if (taskId) return await taskResult(store.get('task', taskId), engine, options, deadline, false);
    const link = oneLink(source), platform = platformOf(link);
    let binding = options.guest ? guestSession(platform) : videoSession(accounts, platform, link);
    requireSession(binding, options, link, engine);
    if (platform === '视频号' && options.quality && options.quality !== 'best') {
      throw fail('QUALITY_UNSUPPORTED', '视频号只提供原始画质，请去掉 --quality 或选择 best', 2);
    }
    const quality = options.quality || (platform === '视频号' ? 'best' : store.settings().quality);
    const savePath = localDirectory(options.output || store.settings().savePath);
    if (busy?.('parse')) throw fail('BUSY', '下载器正在识别其他内容，请稍后重试');
    let groups;
    try { groups = await parse(link, 2, true, false, deadline, binding); }
    catch (error) {
      if (Date.now() >= deadline) throw timeout();
      if (/正在搜索、识别/.test(error.message)) throw fail('BUSY', '下载器正在识别其他内容，请稍后重试');
      throw classified(classifyError(error.message).category);
    }
    if (Date.now() >= deadline || groups?.stopped) throw timeout();
    const group = groups?.[0];
    if (group?.error) throw classified(group.category);
    if (!sameVideoSession(accounts, binding)) throw changed();
    const item = group?.items?.[0];
    if (groups?.length !== 1 || !group.complete || group.total > 1 || group.items?.length !== 1 || !item || item.collection) {
      throw fail('SINGLE_VIDEO_REQUIRED', '无法确认是单条视频，请用 inspect 核对清单', 2);
    }
    if (item.available === false) throw classified('restricted');
    if (item.platform !== platform || platformOf(item.url) !== platform || !item.sourceId) throw fail('SOURCE_MISMATCH', '作品与原链接的平台或标识不符');
    if (item.acquisition === 'wechat-collector') {
      if (platform !== '视频号') throw fail('SOURCE_MISMATCH', '作品来源与原平台不符');
      binding = collectorSession();
      checkBinding(options, platform, null);
    } else if (binding.mode === 'collector') throw fail('SOURCE_MISMATCH', '未能确认电脑微信作品来源');
    if (item.accountId && item.accountId !== binding.id) throw changed();
    const key = mediaKey(item);
    const pending = queue.tasks().find(t => t.item.key === key && !['completed','cancelled','failed'].includes(t.status));
    if (pending) {
      if (options.force || !pending.agentSession || pending.agentSession.mode !== binding.mode ||
          (pending.item.accountId || null) !== binding.id || pending.options.quality !== quality ||
          !sameVideoSession(accounts, pending.agentSession)) throw fail('TASK_CONFLICT', '同一作品有不能复用的在途任务，未重复提交');
      taskId = pending.id;
      return await taskResult(pending, engine, options, deadline, true);
    }
    const media = store.get('media', key);
    if (!options.force && matchesAgentMedia(media, binding, quality, accounts)) {
      return await finish(media, { taskId: null, platform, accountId: binding.id, downloadMode: binding.mode, reused: true }, engine, options, deadline);
    }
    if (Date.now() >= deadline) throw timeout();
    // Deduplication already happened against a known record above. Always
    // write new transfers to their own path, even after a library deletion.
    const result = queue.enqueue([item], { savePath, archive: 'flat', quality, force: true }, binding);
    taskId = result.added[0];
    if (!taskId) throw fail('TASK_CONFLICT', '未创建下载任务，请查询任务中心');
    return await taskResult(store.get('task', taskId), engine, options, deadline, false);
  } catch (error) {
    if (!error.exitCode && !['FILE_CHANGED','FILE_INVALID','OUTPUT_CONFLICT','OUTPUT_INVALID'].includes(error.code)) {
      error = classified(classifyError(error.message).category);
    }
    if (taskId) error.details = { taskId };
    throw error;
  }
}
