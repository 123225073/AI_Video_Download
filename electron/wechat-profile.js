// A verified LiteApp profile exposes public captions but no per-video URLs.
// Keep this snapshot separate from collector records and download IDs.
import {wechatCreatorId} from './wechat-creators.js';

const normalize = value => String(value || '').normalize('NFC').replace(/\s+/gu,' ').trim();
const finderId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,280}@finder$/.test(value);

export function parseProfileCard(value) {
  if (typeof value !== 'string' || value.length > 512) return null;
  const match = normalize(value).match(/^封面 (?:(\d{1,2}):)?(\d{1,2}):([0-5]\d) (.+)$/u);
  if (!match || (match[1] && Number(match[2]) >= 60)) return null;
  const duration = Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  const text = match[4].replace(/^推荐 (?:[\d,.]+[万亿wW]?\+?|赞)(?: |$)/u,'');
  const pinned = /^置顶(?: |$)/u.test(text);
  const title = pinned ? text.slice(2).trim() : text;
  return duration ? {duration,pinned,title} : null;
}

export function matchShare(view, item) {
  if (!item || item.platform !== '视频号' || item.available === false || view.name !== item.author) return -1;
  const id = wechatCreatorId(item.creatorId);
  if (id && view.creatorId !== id) return -1;
  const title = normalize(item.title);
  if (!title || /^(待获取标题|视频号视频|未知视频)$/.test(title) || (!id && title.length < 6)) return -1;
  let found = -1;
  for (const [index, card] of view.cards.entries()) {
    if (card.title !== title || (item.duration && Math.abs(item.duration - card.duration) > 2)) continue;
    if (found !== -1) return -1;
    found = index;
  }
  return found;
}

export function profileView(raw, item, previous = null, select = false) {
  const empty = {cards:[],links:[],positions:[],original:-1};
  if (raw?.status === 'ambiguous') return {...empty,status:'ambiguous'};
  if (!raw?.ok || raw.status !== 'profile' || raw.matched !== 1 || !finderId(raw.creatorId) ||
      !Array.isArray(raw.cards) || raw.cards.length > 500 || !item?.author) return {...empty,status:'unavailable'};
  const expected = wechatCreatorId(item.creatorId);
  if (raw.name !== item.author || (expected && expected !== raw.creatorId) ||
      (previous?.creatorId && previous.creatorId !== raw.creatorId)) return {...empty,status:'mismatch'};
  const cards = raw.cards.map(parseProfileCard).filter(Boolean);
  if (!cards.length) return {...empty,status:'waiting'};
  const view = {...empty,name:raw.name,creatorId:raw.creatorId,cards};
  const original = matchShare(view,item);
  const selected = previous?.creatorId === raw.creatorId && (select || previous?.selected === true);
  if (!expected && original < 0 && !selected) {
    return {...view,cards:[],count:cards.length,status:'candidate'};
  }
  // A title match is only evidence for a read-only preview. Never promote a
  // nickname or title into the original video's verified creator ID.
  view.status = expected ? 'verified' : original >= 0 ? 'matched' : 'selected';
  view.selected = selected;
  view.original = original;
  return relinkProfile(view,item,previous?.links);
}

export function relinkProfile(view,item,priorLinks=[]) {
  const linked = new Map();
  for (const link of [item,...priorLinks]) {
    const index = matchShare(view,link);
    if (index >= 0 && !linked.has(index)) linked.set(index,link);
  }
  return {...view,links:[...linked.values()],positions:[...linked.keys()]};
}

export function profileHint(status,name) {
  if (status === 'ambiguous') return '微信中打开了多个同名主页。只保留目标博主的主页后再读取。';
  if (status === 'mismatch') return '打开的主页与原作者标识不同，已停止读取。请核对微信中的博主。';
  if (status === 'candidate') return '找到了同名主页，当前已加载的作品中还无法唯一匹配原视频。请在微信中下滑到原作品，或核对后单独查看该主页。';
  if (status === 'matched') return '微信公开主页中有一条作品与分享标题一致。原分享未返回作者 ID，下载只使用已解析的分享链接。';
  if (status === 'verified') return '微信主页与原分享的作者 ID 一致。';
  if (status === 'selected') return '正在查看你选择的微信主页，原分享与该主页的归属尚未核实。';
  return '已识别新版微信。请在电脑微信中打开「'+name+'」的视频号主页，回到这里即可读取。仅打开推荐页或播放视频无法取得博主列表，无需重启微信。';
}
