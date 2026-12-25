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
  if (raw?.ok && ['feed','minimized'].includes(raw.status) && raw.matched===0) return {...empty,status:raw.status};
  if (raw?.status === 'ambiguous') return {...empty,status:'ambiguous'};
  if (!raw?.ok || raw.status !== 'profile' || raw.matched !== 1 || !finderId(raw.creatorId) ||
      !Array.isArray(raw.cards) || raw.cards.length > 500 || !item?.author) return {...empty,status:'unavailable'};
  const expected = wechatCreatorId(item.creatorId);
  if (raw.name !== item.author || (expected && expected !== raw.creatorId) ||
      (previous?.creatorId && previous.creatorId !== raw.creatorId)) return {...empty,status:'mismatch'};
  const cards = raw.cards.map(parseProfileCard).filter(Boolean);
  if (!cards.length) return {...empty,status:'waiting'};
  return resumeProfile({...empty,name:raw.name,creatorId:raw.creatorId,cards},item,previous,select);
}

// Treat captions as a multiset, never as video IDs. A reordered page may
// have new posts at the top and fewer older posts at the bottom. Preserve
// repeated titles so an ambiguous card cannot become eligible by merging.
function combineCards(live, saved) {
  const key = card => JSON.stringify([card.title,card.duration]);
  const counts = new Map(), retained = [];
  for (const card of live) counts.set(key(card),(counts.get(key(card))||0)+1);
  for (const card of saved) {
    const id=key(card), count=counts.get(id)||0;
    if (count) counts.set(id,count-1);
    else retained.push(card);
  }
  // Keep a longer checkpoint in its original order on a simple short read.
  // Never evict a saved post just because this session reached the UI cap.
  const overflow=live.length+retained.length>500;
  const cards=overflow || (live.length<saved.length && live.length+retained.length===saved.length)
    ? saved : [...live,...retained];
  return {cards,loadedCount:live.length,retainedCount:retained.length,overflow};
}

export function resumeProfile(view,item,previous,select=false) {
  const same=previous?.creatorId===view.creatorId&&previous?.name===view.name;
  const confirmed=same && (select || previous?.selected===true);
  const prior=same&&Array.isArray(previous?.cards)&&previous.cards.every(c=>typeof c?.title==='string'&&Number.isSafeInteger(c.duration)&&c.duration>0)
    ? previous.cards : [];
  const joined={...view,...combineCards(view.cards,prior)};
  const original=matchShare(joined,item);
  const expected=wechatCreatorId(item.creatorId);
  if (!expected && original<0 && !confirmed)
    return {name:view.name,creatorId:view.creatorId,cards:[],links:[],positions:[],original:-1,count:view.cards.length,status:'candidate'};
  // A title match is only evidence for a read-only preview. Never promote a
  // nickname or title into the original video's verified creator ID.
  joined.status=expected?'verified':original>=0?'matched':'selected';
  joined.selected=confirmed;
  if(confirmed && (select || previous.confirmedProfileId===view.creatorId)) joined.confirmedProfileId=view.creatorId;
  joined.original=original;
  return relinkProfile(joined,item,same?previous?.links:[]);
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
  if (status === 'feed') return '微信打开的是单条视频或作品预览。请点「'+name+'」的头像或昵称，看到博主介绍和作品网格后切回风沙。';
  if (status === 'minimized') return '微信窗口已最小化。请展开微信，停留在「'+name+'」的作品网格，再回到风沙。';
  if (status === 'ambiguous') return '微信中打开了多个同名主页。只保留目标博主的主页后再读取。';
  if (status === 'mismatch') return '打开的主页与原作者标识不同，已停止读取。请核对微信中的博主。';
  if (status === 'candidate') return '已读到同名主页，当前清单未能唯一匹配原视频。请核对微信中的头像和名称，确认后可直接选择该主页的作品。';
  if (status === 'matched') return '已通过作者名称和原视频完整标题匹配微信主页。可勾选作品获取分享链接，核对后加入下载。';
  if (status === 'verified') return '微信主页与原分享的作者 ID 一致。';
  if (status === 'selected') return '正在查看你选择的微信主页，原分享与该主页的归属尚未核实。';
  return '暂未读到「'+name+'」的作品。请展开电脑微信中的博主主页，等作品网格显示后点「读取微信主页」。无需重启微信。';
}
