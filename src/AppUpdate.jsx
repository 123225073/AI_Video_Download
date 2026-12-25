import React, { useSyncExternalStore } from 'react';
import { AlertCircle, CheckCircle2, CircleArrowUp, Download, LoaderCircle, RefreshCw, RotateCw } from 'lucide-react';
import './app-update.css';

// The main process owns startup checks and downloads. Both views share one IPC subscription.
const listeners = new Set();
const inProgress = phase => ['checking', 'downloading', 'verifying'].includes(phase);
let snapshot = { status: { phase: 'idle' }, pending: '', dismissed: null, initiated: false };
let unsubscribe;
let request = 0;
const getSnapshot = () => snapshot;
function publish(change) {
  snapshot = { ...snapshot, ...change };
  listeners.forEach(listener => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    unsubscribe = window.fengsha.onUpdateChanged?.(status => publish({ status }));
    run('updateStatus');
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) unsubscribe?.();
  };
}

async function run(method) {
  const { status, pending } = snapshot;
  // An install request can remain open until the entire download has finished.
  if (pending && !(method === 'updateCancel' && pending === 'updateInstall')) return;
  const id = ++request;
  // A push supersedes a status read. Commands can also return the final state after progress events.
  const superseded = () => id !== request || (status !== snapshot.status &&
    (method === 'updateStatus' || !inProgress(snapshot.status.phase)));
  if (method !== 'updateStatus') {
    publish({ pending: method, initiated: method !== 'updateCheck', dismissed: null });
  }
  try {
    const result = await window.fengsha[method]();
    if (superseded()) return;
    if (!result.ok) throw new Error(result.error);
    if (result.value?.phase && (snapshot.status === status || !inProgress(result.value.phase))) {
      publish({ status: result.value });
    }
  } catch (error) {
    if (superseded()) return;
    publish({ status: {
      ...status, phase: 'error', canInstall: method === 'updateInstall',
      message: error.message || '无法读取更新状态，请稍后再试。',
    } });
  } finally {
    if (id === request && snapshot.pending) publish({ pending: '' });
  }
}

const restartTip = '请先保存当前工作，安装时应用会自动退出并重启。';
const sizeLabel = bytes => (bytes / 1024 ** 2).toFixed(1) + ' MB';

function useUpdate() {
  const state = useSyncExternalStore(subscribe, getSnapshot);
  const { status, initiated } = state;
  const { phase, version, size, canInstall } = status;
  const target = version ? ' v' + version.replace(/^v/i, '') : '';
  const title = {
    idle: '等待检查',
    checking: '正在检查更新…',
    current: '已是最新版本',
    available: '发现新版本' + target + (size > 0 ? ' · ' + sizeLabel(size) : ''),
    downloading: '正在下载更新' + target,
    verifying: '正在校验安装包…',
    ready: '新版本已就绪' + target,
    installing: '正在退出并安装更新…',
    error: initiated || canInstall ? '更新未完成' : '检查更新失败',
  }[phase];
  const busy = inProgress(phase) || phase === 'installing';
  const Icon = busy ? LoaderCircle : phase === 'error' ? AlertCircle : phase === 'current' ? CheckCircle2 : CircleArrowUp;
  const install = phase === 'available' || phase === 'ready' || (phase === 'error' && canInstall);
  return { ...state, ...status, title, busy, Icon, install };
}

function Actions({ update, compact }) {
  const { phase, install, pending, busy } = update;
  if (phase === 'downloading') {
    return <button type="button" className="button" disabled={pending === 'updateCancel'} onClick={() => run('updateCancel')}>
      {pending === 'updateCancel' ? '正在取消…' : '取消下载'}
    </button>;
  }
  if (busy) return null;
  return <div className="app-update-actions">
    {(!install || (!compact && phase === 'available')) && <button type="button" className="button" disabled={!!pending} onClick={() => run('updateCheck')}>
      <RefreshCw size={14} />{phase === 'error' ? '重新检查' : '立即检查'}
    </button>}
    {install && <button type="button" className="button primary" disabled={!!pending} onClick={() => run('updateInstall')}>
      {phase === 'ready' ? <><RotateCw size={15} />安装并重启</> : <><Download size={15} />{phase === 'error' ? '重试安装' : '下载并安装'}</>}
    </button>}
  </div>;
}

function Progress({ size, received = 0 }) {
  const percent = size > 0 ? Math.min(100, Math.floor(received * 100 / size)) : undefined;
  return <div className="app-update-progress">
    <progress aria-label="更新包下载进度" value={percent} max={100} />
    <span>{sizeLabel(received)}{size > 0 && ` / ${sizeLabel(size)} · ${percent}%`}</span>
  </div>;
}

export function UpdateNotice() {
  const update = useUpdate();
  const { phase, title, Icon, busy, message, install, initiated, dismissed, version } = update;
  if (['idle', 'checking', 'current'].includes(phase) || (phase === 'error' && !initiated)) return null;
  if (!busy && dismissed === (version || phase)) return null;
  const detail = phase === 'error' || phase === 'ready' ? message : '';
  return <section className="app-update-notice" data-phase={phase} aria-label="应用更新提示">
    <Icon size={17} className={busy ? 'spin' : ''} aria-hidden="true" />
    <strong role="status">{title}</strong>
    {detail && <span className="app-update-detail" title={detail}>{detail}</span>}
    {install && <span className="app-update-tip">{restartTip}</span>}
    {phase === 'downloading' && <Progress {...update} />}
    <Actions update={update} compact />
    {!busy && <button type="button" className="button quiet" title="稍后可在设置的「应用与组件」中更新"
      onClick={() => publish({ dismissed: version || phase })}>稍后</button>}
  </section>;
}

export function UpdatePanel({ currentVersion }) {
  const update = useUpdate();
  const { phase, title, Icon, busy, install, message, notes, checkedAt } = update;
  return <section className="panel settings-card app-update-panel" data-phase={phase} aria-label="应用更新">
    <div className="app-update-row">
      <div>
        <h2>应用更新</h2>
        <p className="hint">当前版本 · {update.currentVersion || currentVersion}</p>
      </div>
      <Actions update={update} />
    </div>
    <div className="app-update-status" role="status">
      <Icon size={16} className={busy ? 'spin' : ''} aria-hidden="true" />
      <strong>{title}</strong>
      {checkedAt > 0 && !busy && <span>上次检查 {new Date(checkedAt).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}</span>}
    </div>
    {phase === 'downloading' && <Progress {...update} />}
    {message && ['error', 'ready', 'available', 'idle'].includes(phase) && <p className="app-update-message">{message}</p>}
    {install && <p className="app-update-tip">{restartTip}</p>}
    <p className="hint">每次启动时自动检查 GitHub 更新。安装会保留本机登录信息、设置和资料。</p>
    {notes && install && <details className="app-update-notes">
      <summary>查看更新内容</summary>
      <p>{notes}</p>
    </details>}
  </section>;
}
