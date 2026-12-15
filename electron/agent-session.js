import { platforms } from './core.js';

// Only use the account manager's saved state. This read never starts a
// browser, opens the session directory or sends a platform request.
function loginState(a, accounts) {
  if (!a) return 'missing';
  if (accounts?.isOpeningLogin?.(a.id) || a.pendingYoutubeBrowser || a.status === '登录中') return 'pending';
  if (a.pendingLoginBackend) {
    // A cancelled browser attempt may survive restart alongside a working
    // embedded Douyin login. Never open that browser or consume its identity.
    const savedEmbedded = a.platform === '抖音' && a.pendingLoginBackend === 'external-chrome' &&
      a.loginBackend !== 'external-chrome' && a.lastSync && ['最近解析成功','会话已保存'].includes(a.status) &&
      accounts?.hasOpenLogin?.(a.id) === false;
    if (!savedEmbedded) return 'pending';
  }
  if (a.status === '需要重新登录') return 'expired';
  if (a.status === '会话待检测' || a.status === '网页登录待确认') return 'unconfirmed';
  return a.lastSync ? 'saved' : 'signed_out';
}

function downloadLogin(a, accounts) {
  const state = loginState(a, accounts);
  if (state === 'pending' || !a) return { state, mode: 'none' };
  if (a.loginBackend !== 'external-chrome') return { state, mode: state === 'saved' ? 'embedded' : 'none' };
  if (['抖音','视频号'].includes(a.platform)) return { state, mode: state === 'saved' ? 'browser' : 'none' };
  // A browser profile switch must not erase an independent download login.
  if (loginState(a.internalSession) === 'saved') return { state:'saved', mode:'embedded' };
  return { state, mode: state === 'saved' ? 'web_only' : 'none' };
}

export function accountReport(accounts, engine, platform) {
  const rows = accounts.list().filter(a => !platform || a.platform === platform).map(a => {
    const { state:sessionState, mode } = downloadLogin(a, accounts);
    return {
      id: a.id, platform: a.platform, name: a.name, active: !!a.active, status: a.status,
      sessionState, downloadMode: mode,
      browserConfirmationPending: !!(a.pendingLoginBackend || a.pendingYoutubeBrowser),
      sharedBrowser: a.loginBackend === 'external-chrome' && !a.youtubeBrowser,
      lastVerifiedAt: Number.isFinite(a.lastVerified) ? a.lastVerified : null
    };
  });
  const summaries = (platform ? [platform] : platforms).map(name => {
    const a = rows.find(row => row.active && row.platform === name);
    const summary = { platform: name, accountId: a?.id || null, sessionState: a?.sessionState || 'missing',
      downloadMode: a?.downloadMode || 'none' };
    if (name === '视频号') {
      const state = engine?.wechat?.connection?.status?.();
      summary.wechatConnected = state?.phase === 'connected' && state.allowed === true;
    }
    return summary;
  });
  return { accounts: rows, platforms: summaries, liveCheck: false };
}

// An agent may pin the active account. It never changes the desktop user's
// selection or silently switches to another profile on resume.
export const collectorSession = () => ({ platform: '视频号', id: null, state: 'collector', mode: 'collector' });

export function guestSession(platform) {
  if (!['B站','YouTube','小红书','测试媒体'].includes(platform)) {
    throw Object.assign(Error('该平台需要使用本机登录或已有微信连接，不支持访客下载'), { code:'GUEST_UNSUPPORTED', exitCode:2 });
  }
  return { platform, id: null, state:'guest', mode:'guest' };
}

export function videoSession(accounts, platform, link) {
  if (platform === '视频号' && link && new URL(link).pathname === '/web/pages/feed') return collectorSession();
  const a = accounts?.active(platform);
  if (a && a.platform !== platform) throw Error('AGENT_ACCOUNT_CHANGED');
  const {state,mode} = downloadLogin(a, accounts);
  return {
    platform, id: a?.id || null, state, mode,
    synced: a?.lastSync || null, internalSync: a?.internalSession?.lastSync || null,
    browser: a?.loginBackend === 'external-chrome' ? a.externalBrowserMode || 'legacy' : null
  };
}

export function sameVideoSession(accounts, expected) {
  if (!expected) return true;
  if (expected.mode === 'guest') return expected.id === null && expected.state === 'guest';
  if (expected.mode === 'collector') return expected.platform === '视频号' && expected.id === null;
  const current = videoSession(accounts, expected.platform);
  return Object.keys(current).every(key => expected[key] === current[key]);
}

export function usesVideoLogin(binding) {
  return !binding || (binding.state === 'saved' && ['browser','embedded'].includes(binding.mode));
}
