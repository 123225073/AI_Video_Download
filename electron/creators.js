import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { reusableMediaSize } from './queue.js';
import { randomUUID } from 'node:crypto';
import { command } from './engine.js';
import { platformOf, validSource, classifyError, safeLog, linksFromText } from './core.js';
import { thumbnailUrl } from './thumbnail.js';
import { creatorLoginPrompt, creatorLoginError } from './creator-login.js';
import { wechatCreatorId, requireWechatIdentity } from './wechat-creators.js';
import { restoreProfile, collectibleIndexes, profileConfirmed } from './wechat-profile-state.js';
import { parseProfileCard, matchShare, profileHint, profileView, resumeProfile } from './wechat-profile.js';

export const missingBiliMetadata = item => item.available !== false && (!item.title || item.title === '待获取标题' || !thumbnailUrl(item.thumbnail) || !item.duration || !item.publishedAt);

export function profileFromUrl(source) {
  const u = new URL(source), platform = platformOf(source);
  if (platform === '视频号' && u.hostname === 'channels.weixin.qq.com' && u.pathname === '/web/pages/profile') {
    const id = u.searchParams.get('username');
    if (wechatCreatorId(id)) return { platform, id, url: source };
  }
  const match = platform === 'B站' && u.hostname === 'space.bilibili.com' ? u.pathname.match(/^\/(\d+)(?:\/|$)/)
    : platform === '抖音' ? u.pathname.match(/^\/user\/([\w.-]+)\/?$/)
    : platform === '小红书' ? u.pathname.match(/^\/user\/profile\/([a-f\d]{24})\/?$/i)
    : platform === 'YouTube' ? u.pathname.match(/^\/(channel\/UC[\w-]+|@[\w.%-]+|c\/[^/]+|user\/[^/]+)(?:\/(?:videos|shorts|streams))?\/?$/) : null;
  if (!match) return null;
  return { platform, id: match[1], url: platform === 'B站' ? `https://space.bilibili.com/${match[1]}/video` : platform === 'YouTube' ? `https://www.youtube.com/${match[1]}` : `${u.origin}${u.pathname.replace(/\/$/, '')}${u.search}` };
}
export function normalizeFilters(raw = {}, now = Date.now()) {
  const days = ['7', '30', '90'].includes(String(raw.period)) ? Number(raw.period) : null;
  const from = days ? new Date(now - days * 86400000).toISOString().slice(0, 10) : raw.period === 'custom' ? raw.from : null;
  const to = raw.period === 'custom' ? raw.to : null;
  for (const d of [from, to]) if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d)) throw new Error('请输入有效的起止日期');
  if (from && to && from > to) throw new Error('开始日期不能晚于结束日期');
  if (raw.period === 'custom' && (!from || !to)) throw new Error('自定义范围需要开始日期和结束日期');
  return { period: ['7', '30', '90', 'custom'].includes(String(raw.period)) ? String(raw.period) : 'all', from, to, limit: raw.limit === 'all' ? null : Math.max(1, Math.min(100000, Math.floor(Number(raw.limit) || 50))), keyword: String(raw.keyword || '').trim().slice(0, 100), excludeDownloaded: raw.excludeDownloaded !== false, includeUnknown: Boolean(raw.includeUnknown), videoOnly: true };
}
export function filterItem(item, filters, downloaded) {
  if (filters.keyword && !item.title.toLowerCase().includes(filters.keyword.toLowerCase())) return 'keyword';
  if (filters.excludeDownloaded && downloaded(item)) return 'downloaded';
  if (filters.from || filters.to) {
    const d = String(item.publishedAt || '').replaceAll('-', '').slice(0, 8);
    if (!/^\d{8}$/.test(d)) return filters.includeUnknown ? null : 'unknown-date';
    if (filters.from && d < filters.from.replaceAll('-', '') || filters.to && d > filters.to.replaceAll('-', '')) return 'date';
  }
  return null;
}

// Only interrupt individual reads. Never race the outer withConnection:
// that promise owns the network restoration and must keep the task lock.
function waitForRead(signal, read) {
  signal.throwIfAborted();
  return new Promise((resolve,reject) => {
    const abort=()=>reject(signal.reason);
    const remove=()=>signal.removeEventListener('abort',abort);
    signal.addEventListener('abort',abort,{once:true});
    try { Promise.resolve(read()).then(resolve,reject).finally(remove); }
    catch(error) { remove();reject(error); }
  });
}

// A previous author can be restored after switching to another creator.
// Never rely on the nickname or a list position to cross a history boundary.
function savedWechatProfile(store,accountId,source,item,view) {
  if(item.url!==source||item.accountId&&item.accountId!==accountId||!item.title||!item.author||
      ['mismatch','ambiguous'].includes(view.status))return null;
  const liveId=view.creatorId;
  const expected=wechatCreatorId(item.creatorId);
  const lastId=store.get('meta','lastCreator')?.id;
  const history=store.list?.('creator') || (lastId?[store.get('creator',lastId)]:[]);
  const eligible=[];
  for(const old of history){
    const prior=old?.wechatView,seed=old?.wechatSeed;
    if(old?.creator?.platform!=='视频号'||(old.creator.accountId??null)!==accountId||
       old.creator.name!==item.author||seed?.author!==item.author||prior?.name!==item.author||
       !Array.isArray(prior.cards)||!prior.cards.length||prior.cards.length>500||
       !/^[A-Za-z0-9_-]{1,280}@finder$/.test(prior.creatorId)||!profileConfirmed(prior)||
       (liveId&&liveId!==prior.creatorId)||(expected&&expected!==prior.creatorId)||
       (seed.accountId&&seed.accountId!==accountId))continue;
    const sameSeed=old.source===source&&seed.url===source&&seed.title===item.title&&
      (!seed.key||!item.key||seed.key===item.key);
    const sameOriginal=sameSeed&&prior.original>=0&&matchShare(prior,item)===prior.original;
    if(!sameOriginal && !(sameSeed&&liveId&&prior.confirmedProfileId===liveId) &&
       !(liveId && (view.status==='matched'||(expected&&expected===liveId))))continue;
    eligible.push(old);
  }
  if(new Set(eligible.map(v=>v.wechatView.creatorId)).size!==1)return null;
  const best=eligible.sort((a,b)=>b.wechatView.cards.length-a.wechatView.cards.length||b.createdAt-a.createdAt)[0];
  const saved=restoreProfile(best).wechatView;
  saved.links=saved.links.filter(link=>!link.accountId||link.accountId===accountId);
  return saved;
}

export class Creators {
  identifyTimeoutMs = 75000;
  closing = false;
  constructor(store, engine, browser, changed, wechatCreators = null) { this.store = store; this.engine = engine; this.browser = browser; this.changed = changed; this.wechatCreators = wechatCreators; this.active = null; }
  async requireLogin(platform, signal) {
    if (platform !== 'B站') return;
    signal?.throwIfAborted();
    const account = this.engine.accounts?.active(platform), prompt = creatorLoginPrompt(platform, account);
    if (prompt) throw creatorLoginError(prompt.message);
    const ready = await this.engine.accounts?.bilibiliLoginReady?.(account.id);
    signal?.throwIfAborted();
    if (!ready) throw creatorLoginError('本应用未检测到有效的 B站登录会话，请在账号管理重新登录并点击“完成登录”，再执行博主读取。');
    const current = this.engine.accounts.active(platform), changedPrompt = creatorLoginPrompt(platform, current);
    if (changedPrompt) throw creatorLoginError(changedPrompt.message);
    if (current.id !== account.id) throw creatorLoginError('B站账号选择已变化，请确认已登录的下载账号后重新执行。');
  }
  async exclusive(fn, label, useWechat = false, timeoutMs = 0) {
    if (this.closing) throw new Error('应用正在退出');
    if (this.active) throw new Error('正在读取博主，请先停止当前读取');
    const controller = new AbortController(), {signal}=controller;
    const job = { controller, label, identifying:timeoutMs>0 };
    this.active = job;
    const timer = timeoutMs && setTimeout(() => {
      if (this.active===job && !signal.aborted)
        this.cancel(Object.assign(Error('识别博主超时，已停止本次识别。请检查连接后重试。'),{code:'CREATOR_TIMEOUT'}));
    }, timeoutMs);
    this.changed();
    job.promise = (async () => {
      try {
        return useWechat && this.connection
          ? await this.connection.withConnection(signal, () => fn(signal), ['creatorFeeds'])
          : await fn(signal);
      } catch(error) {
        if (job.identifying && signal.aborted && (error?.name==='AbortError' || error?.message==='CANCELLED')) throw signal.reason;
        throw error;
      } finally {
        clearTimeout(timer);
        if(this.active===job) {this.active=null;this.changed();}
      }
    })();
    return job.promise;
  }
  progress() { return this.active ? { label: this.active.label } : null; }
  async identityMetadata(source, platform, signal) {
    const u = new URL(source);
    let endpoint, biliProfile;
    if (platform === 'B站') {
      const video = u.pathname.match(/\/video\/(BV[\w]+|av\d+)/i)?.[1];
      biliProfile = profileFromUrl(source);
      if (!video && !biliProfile) return null;
      endpoint = biliProfile ? `https://api.bilibili.com/x/web-interface/card?mid=${biliProfile.id}` : `https://api.bilibili.com/x/web-interface/view?${video.startsWith('av') ? 'aid=' + video.slice(2) : 'bvid=' + video}`;
    } else if (platform === 'YouTube') {
      const id = u.hostname === 'youtu.be' ? u.pathname.slice(1) : u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|live)\/([\w-]+)/)?.[1];
      if (!/^[\w-]{11}$/.test(id || '')) return null;
      endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}&format=json`;
    } else return null;
    try {
      let data;
      if (platform === 'B站' && this.engine.bilibili) data = { code: 0, data: await this.engine.bilibili.json(endpoint.replace('https://api.bilibili.com', ''), this.engine.accounts?.active('B站')?.id, signal) };
      else {
        const response = await fetch(endpoint, { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), headers: { Referer: platform === 'B站' ? 'https://www.bilibili.com/' : 'https://www.youtube.com/' }, redirect: 'error' });
        if (!response.ok) return null;
        data = await response.json();
      }
      if (platform === 'B站' && biliProfile && data.code === 0 && String(data.data?.card?.mid) === biliProfile.id) return { id: biliProfile.id, name: data.data.card.name, avatar: data.data.card.face, total: Number.isInteger(data.data.archive_count) ? data.data.archive_count : null };
      if (platform === 'B站' && data.code === 0 && data.data?.owner?.mid) return { id: String(data.data.owner.mid), name: data.data.owner.name, avatar: data.data.owner.face };
      if (platform === 'YouTube' && data.author_url && platformOf(data.author_url) === platform && profileFromUrl(data.author_url)) return { url: data.author_url, name: data.author_name };
    } catch (error) { if (signal.aborted) throw error; }
    return null;
  }
  cancel(reason) {
    const job=this.active;
    if (job?.identifying && !reason) reason=Object.assign(Error('已停止识别博主，可以重试。'),{code:'CREATOR_CANCELLED'});
    job?.controller.abort(reason);
    this.browser?.close();
  }
  async close() {
    this.closing=true;
    const pending=this.active?.promise;
    this.cancel();
    await pending?.catch(() => {});
    this.browser?.close();
  }
  async flat(url, platform, start, count, signal, accountId) {
    const args = await this.engine.arguments(platform, accountId);
    signal?.throwIfAborted();
    args.push('--dump-single-json', '--skip-download', '--flat-playlist', '--playlist-start', String(start), '--playlist-end', String(start + count - 1), '--', url);
    return JSON.parse(await command(path.join(this.engine.bin, 'yt-dlp.exe'), args, { signal, timeout: 120000 }));
  }
  async desktopWechatView(item,signal,{fromHandoff=false,previous=null,priorFor=null}={}) {
    const helper=this.connection?.windowHelper;
    if(!helper?.profile || !item?.author || item.author==='未知作者' || !this.wechatCreators.config().automatic) return null;
    signal.throwIfAborted();
    let raw;
    try { raw=await waitForRead(signal,()=>helper.profile(item.author,signal)); }
    catch(error) {if(signal.aborted)throw error;}
    signal.throwIfAborted();
    const view=profileView(raw,item,previous);
    // A live classic service can belong to a different page. Prefer an
    // already visible author during identification. Explicitly selecting
    // the classic connection still uses its own capability negotiation.
    if(!previous&&['verified','matched','candidate'].includes(view.status)){
      // Recover before dropping an unconfirmed first screen's captions:
      // they can include newly published videos above the original share.
      const prior=priorFor?.(view);
      return prior?profileView(raw,item,prior):view;
    }
    if(!fromHandoff){
      try {
        if(await waitForRead(signal,()=>this.connection.online?.())){
          const hasProfile=previous?.cards.length || (wechatCreatorId(item.creatorId)&&item.identityStatus!=='pending');
          const required=hasProfile?['creatorFeeds']:['detail','creatorFeeds'];
          if(!this.connection.adapterReady||await waitForRead(signal,()=>this.connection.adapterReady(signal,2000,required)))return null;
        }
      } catch(error) {if(signal.aborted)throw error;}
    }
    if(view.status!=='unavailable')return view;
    if(fromHandoff||raw?.ok&&raw.status==='liteapp')return {...view,status:'waiting'};
    let page;
    try { page=await waitForRead(signal,()=>helper.inspect?.(signal)); }
    catch(error) {if(signal.aborted)throw error;}
    signal.throwIfAborted();
    // For a known desktop author, only a verified classic page should
    // start a new connection. A minimized window can look like no client.
    if(page?.ok&&page.status==='found')return null;
    if(page?.ok&&page.matched===0&&['feed','minimized'].includes(page.status))return {...view,status:page.status};
    return {...view,status:'waiting'};
  }
  // Validate each submitted chunk against the saved, confirmed profile.
  // Use the stored links, never titles, order or metadata from the renderer.
  wechatDownloads(selection,items) {
    const {id,creatorId}=selection||{};
    const record=typeof id==='string'&&restoreProfile(this.store.get('creator',id));
    const view=record?.wechatView;
    if(!record||record.id!==id||record.creator?.platform!=='视频号'||record.creator.supported||
       !creatorId||creatorId!==view?.creatorId||!profileConfirmed(view)||
       view.name!==record.creator.name||view.name!==record.wechatSeed?.author||
       !Array.isArray(items)||!items.length||items.length>500)
      throw Error('微信主页清单已变化，请重新读取后勾选作品');
    const accountId=this.engine.accounts?.active('视频号')?.id||null;
    if(record.creator.accountId!==accountId)
      throw Error('视频号账号发生变化，请重新识别原链接');
    return items.map(item=>{
      const i=view.links.findIndex(link=>link.key===item?.key&&link.url===item?.url);
      const saved=view.links[i];
      if(!saved||saved.accountId!==accountId||matchShare(view,saved)!==view.positions[i])
        throw Error('所选链接与已保存的微信主页作品不符，请更新清单后重试');
      return saved;
    });
  }
  async readWechatView(id,{collect,select=false,connect=false,shares='',automatic=false,more=false,untilEnd=false,restore=false}={}) {
    const record=restoreProfile(this.store.get('creator',id));
    if(record?.creator?.platform!=='视频号'||!record.wechatView||!record.wechatSeed) throw Error('请重新识别视频号原链接');
    if(untilEnd!==false&&(untilEnd!==true||more!==true||automatic||collect!==undefined||connect||restore||shares||select))
      throw Error('请单独选择连续读取微信主页');
    if(select && (automatic || collect!==undefined || shares || more || restore || connect))throw Error('请单独确认微信中打开的主页');
    if(record.creator.supported&&!(restore===true&&record.previewCreator&&!record.items.length&&!record.scanned&&!record.collectorPending?.length))throw Error('已保留完整采集结果，请重新识别视频号原链接');
    return this.exclusive(async signal=>{
      const checkAccount=()=>{
        if((this.engine.accounts?.active('视频号')?.id||null)!==record.creator.accountId)throw Error('视频号账号发生变化，请重新识别原链接');
      };
      const save=next=>{signal.throwIfAborted();checkAccount();this.store.put('creator',id,next);this.store.flush();return next;};
      checkAccount();
      if(restore===true){
        if(!record.creator.supported||record.previewCreator?.accountId!==record.creator.accountId)throw Error('请重新识别视频号原链接');
        const {previewCreator,...base}=record;
        return save({...base,status:'wechat-preview',creator:previewCreator,total:null,message:null,complete:false});
      }
      // Explicit operations may return from the compact /feed grid.
      // Passive refresh must never click or change the user's current page.
      const readGrid=async()=>{
        const helper=this.connection.windowHelper,name=record.creator.name;
        const read=()=>waitForRead(signal,()=>helper.profile(name,signal));
        let raw=await read();
        signal.throwIfAborted();checkAccount();
        if(!automatic&&!select&&raw?.status==='feed'&&raw.pageKind!=='player'&&helper.openProfile){
          const opened=await waitForRead(signal,()=>helper.openProfile(name,signal));
          if(opened?.status==='opened'){
            for(const pause of [250,900,1500]){
              await delay(pause,undefined,{signal});checkAccount();
              raw=await read();
              if(raw?.status==='profile'&&raw.cards?.length||raw?.status==='ambiguous')break;
            }
          }
        }
        signal.throwIfAborted();checkAccount();
        return raw;
      };
      if(collect!==undefined){
        const helper=this.connection?.windowHelper,view=record.wechatView;
        const eligible=collectibleIndexes(view);
        if(!helper?.copyProfileLink||!Array.isArray(collect)||collect.length<1||collect.length>10||
            new Set(collect).size!==collect.length||collect.some(i=>!eligible.has(i))||
            view.name!==record.creator.name||view.name!==record.wechatSeed.author||automatic||shares||connect||more)
          throw Error('请在已核对的博主主页选择 1 至 10 条未匹配、标题唯一的作品。');
        let current=record,added=0,reason='';
        for(const index of collect){
          signal.throwIfAborted();checkAccount();
          this.active.label='正在获取微信链接 · 第 '+(added+1)+' / '+collect.length+' 条';this.changed();
          let raw=await readGrid();
          const selected=view.cards[index];
          // A restored profile sometimes starts on page one. Locate the saved
          // title again, always bound to the original ID and a finite budget.
          const samePage=()=>raw?.status==='profile'&&raw.creatorId===view.creatorId&&raw.name===view.name;
          const matches=()=>raw.cards.filter(s=>parseProfileCard(s)?.title===selected.title);
          for(let n=0;n<34&&samePage()&&!matches().length&&raw.cards.length<view.cards.length&&helper.nextProfile;n++){
            const count=raw.cards.length;
            const step=await waitForRead(signal,()=>helper.nextProfile(view.name,view.creatorId,signal));
            if(!step?.ok||step.status!=='scrolled')break;
            for(const pause of [600,1100]){
              await delay(pause,undefined,{signal});checkAccount();
              raw=await waitForRead(signal,()=>helper.profile(view.name,signal));
              if(!samePage()||raw.cards.length>count)break;
            }
            if(!samePage()||raw.cards.length<=count)break;
          }
          signal.throwIfAborted();checkAccount();
          if(raw?.status!=='profile'||raw.creatorId!==view.creatorId||raw.name!==view.name){
            reason='请在电脑微信打开「'+view.name+'」的作品网格，再点获取链接。';break;
          }
          const candidates=matches();
          if(candidates.length!==1||parseProfileCard(candidates[0]).duration!==selected.duration){
            reason='所选作品不在当前微信主页，或标题有重复。请加载到该作品后再试。';break;
          }
          let url, item;
          try {
            url=await waitForRead(signal,()=>helper.copyProfileLink(view.name,view.creatorId,candidates[0],signal));
            signal.throwIfAborted();checkAccount();
            if(typeof url!=='string'||!/^https:\/\/weixin\.qq\.com\/sph\/[a-zA-Z0-9_-]{1,100}\/?$/.test(url)) {
              reason='微信未返回可验证的分享链接。请保持主页展开，或手动补充链接。';break;
            }
            item=(await waitForRead(signal,()=>this.engine.parse(url,{limit:1,allowCollector:false,signal}))).items[0];
          }catch(error){
            signal.throwIfAborted();checkAccount();
            reason=error.code==='WECHAT_COPY_UNAVAILABLE'?error.message:'分享链接暂时无法解析，请稍后重试或手动补充。';break;
          }
          signal.throwIfAborted();checkAccount();
          const prior=current.wechatView;
          if(!item?.key||item.url!==url||item.accountId&&item.accountId!==record.creator.accountId||
              matchShare(view,item)!==index||prior.links.some(x=>x.key===item.key||x.url===url)){
            reason='分享链接与所选作品不一致或已存在，已停止获取。';break;
          }
          current=save({...current,wechatView:{...prior,positions:[...prior.positions,index],links:[...prior.links,item]}});
          added++;
        }
        if(!added&&reason)throw Error(reason);
        return {...current,viewNote:'已匹配 '+added+' / '+collect.length+' 条作品。'+(reason||'确认勾选后即可加入下载。')};
      }
      if(more===true){
        const helper=this.connection?.windowHelper;
        const initial=record.wechatView;
        if(!helper?.nextProfile||!initial.creatorId||!initial.cards.length||automatic)throw Error('请先核对并读取微信中的博主主页');
        let result=record,note='已读取本批作品，可继续读取更多。',lastLoaded=0,stalled=0;
        // Continue only on explicit request, bounded even when a page keeps
        // shuffling or intermittently falls back to its first screen.
        const limit=untilEnd?50:6;
        for(let n=0;n<limit&&result.wechatView.cards.length<500;n++){
          signal.throwIfAborted();checkAccount();
          const head=result.wechatView;
          this.active.label='正在读取微信主页 · 已获取 '+head.cards.length+' 条';this.changed();
          let step=await waitForRead(signal,()=>helper.nextProfile(head.name,head.creatorId,signal));
          signal.throwIfAborted();checkAccount();
          if(step?.status==='feed'&&n===0){
            const opened=await readGrid();
            if(opened?.creatorId===head.creatorId&&opened.name===head.name)
              step=await waitForRead(signal,()=>helper.nextProfile(head.name,head.creatorId,signal));
          }
          signal.throwIfAborted();checkAccount();
          if(!step?.ok||step.status!=='scrolled'){
            note=step?.status==='changed'?'微信主页已变化，已停止翻页并保留原清单。':'微信无法翻页，请保持作者主页可见，在微信下滑后点「更新清单」。';
            break;
          }
          let next;
          for(const pause of [600,1100]){
            await delay(pause,undefined,{signal});checkAccount();
            const raw=await waitForRead(signal,()=>helper.profile(head.name,signal));
            signal.throwIfAborted();checkAccount();
            next=profileView(raw,record.wechatSeed,head);
            if(next.status==='mismatch'||next.status==='ambiguous'||next.cards.length>head.cards.length)break;
          }
          if(next.creatorId!==head.creatorId||!next.cards.length){
            note=profileHint(next.status,head.name)+' 已保留上次的读取进度。';
            break;
          }
          if(next.overflow){
            note='合并后超过 500 条，已保留上次的完整清单。';
            break;
          }
          const loaded=next.loadedCount;
          const advanced=next.cards.length>head.cards.length;
          const catchingUp=loaded>lastLoaded&&(loaded<head.cards.length||lastLoaded>0&&loaded===head.cards.length);
          lastLoaded=Math.max(loaded,lastLoaded);
          if(!advanced&&!catchingUp){
            note='微信暂未加载更多作品，已保留 '+head.cards.length+' 条。可稍后继续读取。';
            if(!untilEnd||++stalled>=2)break;
            continue;
          }
          stalled=0;
          note=advanced?'已读取本批作品，可继续读取更多。':'正在追上上次的读取位置，已保留原清单。可继续读取更多。';
          result=save({...result,wechatView:next,creator:{...result.creator,reason:profileHint(next.status,head.name)}});
        }
        return {...result,viewNote:result.wechatView.cards.length>=500?'已达到本次主页预览上限 500 条。':note};
      }
      const applyView=next=>{
        signal.throwIfAborted();checkAccount();
        if(!next.cards.length&&next.status!=='candidate'){
          const reason=profileHint(next.status,record.creator.name);
          if(!automatic)throw Error(reason);
          // A focus refresh is only advisory. Never persist an empty result
          // over a saved snapshot or trigger a modal while switching windows.
          return record.wechatView.cards.length ? {...record,viewNote:reason}
            : {...record,wechatView:next,creator:{...record.creator,reason}};
        }
        if(next.cards.length<record.wechatView.cards.length)return {...record,viewNote:'这次微信页面加载的作品较少，已保留上次的较长清单。请在作者主页下滑后再读取。'};
        const updated={...record,wechatView:next,creator:{...record.creator,reason:profileHint(next.status,record.creator.name)}};
        const saved=save(updated);
        if(next.overflow)return {...saved,viewNote:'本次合并超过 500 条，已保留上次的完整清单。'};
        if(next.retainedCount)return {...saved,viewNote:'微信本次加载 '+next.loadedCount+' 条，已保留 '+next.retainedCount+' 条历史作品。可继续读取更多。'};
        return saved;
      };
      if(connect===true) {
        const previous=record.wechatView;
        const view=await this.desktopWechatView(record.wechatSeed,signal,{previous});
        if(view)return applyView(view);
        signal.throwIfAborted();checkAccount();
        const profileId=previous.cards.length?previous.creatorId:null;
        const resolve=()=>profileId
          ? this.wechatCreators.identifyProfile({platform:'视频号',id:profileId},signal)
          : this.wechatCreators.identify(record.source,record.wechatSeed,signal);
        let author;
        try {
          author=await this.connection.withConnection(signal,resolve,[profileId?'creatorFeeds':'detail'],{allowProfile:true});
        } catch(error) {
          if(signal.aborted||error.code!=='WECHAT_LITEAPP_PROFILE')throw error;
          const fallback=await this.desktopWechatView(record.wechatSeed,signal,{fromHandoff:true,previous});
          if(!fallback)throw error;
          return applyView(fallback);
        }
        requireWechatIdentity(author);
        if(profileId&&author.id!==profileId)throw Error('返回的博主与所选主页不同，已保留原清单');
        return save({...record,status:'identified',previewCreator:record.creator,total:author.total??null,creator:{...author,accountId:record.creator.accountId,needsCollector:false}});
      }
      if(shares){
        if(typeof shares!=='string'||shares.length>32768||!record.wechatView.cards.length)throw Error('请先读取微信主页，再补充分享链接');
        const urls=linksFromText(shares);
        if(!urls.length||urls.length>30||urls.some(url=>!/^https:\/\/weixin\.qq\.com\/sph\/[a-zA-Z0-9_-]{1,100}\/?(?:[?#].*)?$/.test(url)))throw Error('每次请提供 1 至 30 条视频号分享链接');
        const view=record.wechatView,links=[...view.links],positions=[...view.positions];let failed=0;
        for(const url of urls) {
          signal.throwIfAborted();checkAccount();
          if(links.some(link=>link.url===url)){failed++;continue;}
          let item;
          try{item=(await waitForRead(signal,()=>this.engine.parse(url,{limit:1,allowCollector:false,signal}))).items[0];}
          catch(error){if(signal.aborted)throw error;failed++;continue;}
          const index=matchShare(view,item);
          if(index<0||item.url!==url||item.accountId&&item.accountId!==record.creator.accountId||positions.includes(index)||links.some(link=>link.key===item.key)){failed++;continue;}
          links.push(item);positions.push(index);
          save({...record,wechatView:{...view,links:[...links],positions:[...positions]}});
        }
        return {...record,wechatView:{...view,links,positions},viewNote:'新增 '+(urls.length-failed)+' 条可用链接，跳过 '+failed+' 条重复、未匹配或解析失败的链接。'};
      }
      const raw=await readGrid();
      signal.throwIfAborted();checkAccount();
      const next=profileView(raw,record.wechatSeed,record.wechatView,select===true);
      return applyView(next);
    },'正在读取微信中的公开作者主页');
  }
  async identify(source,{desktop=false}={}) {
    validSource(source);
    return this.exclusive(async signal => {
      const read=fn=>waitForRead(signal,fn);
      const platform = platformOf(source); if (platform === 'B站') await read(()=>this.requireLogin(platform, signal)); let profile = profileFromUrl(source); const account = this.engine.accounts?.active(platform);
      let creator,wechatView,wechatSeed;
      if (['抖音', '小红书'].includes(platform)) creator = await read(()=>this.browser.identify(source, platform, account?.id, signal));
      else if (platform === '视频号') {
        let parsed, parseError;
        if (!profile) { try { parsed = await read(()=>this.engine.parse(source, { limit: 1, signal, allowCollector: false })); } catch (error) { if (signal.aborted) throw error; parseError = error; } }
        const item = parsed?.items[0];
        creator = { platform, name: item?.author || '未知作者', avatar: item?.creatorAvatar || '', id: wechatCreatorId(item?.creatorId), identityStatus: 'pending', url: null, supported: false, needsCollector: true, reason: wechatCreatorId(item?.creatorId) ? '已取得原视频作者资料。读取作者作品还需要本机视频号采集服务，并在微信中打开视频号页面；请连接服务后重新识别。也可返回新建下载，使用批量链接下载所需视频。' : '已取得作者资料，但尚未确认稳定作者 ID。请在微信打开原视频或粘贴含 username 的作者主页链接后重新识别；不会按昵称匹配作者。' };
        if (profile) creator = { ...creator, name: '视频号作者（昵称待读取）', id: profile.id, url: profile.url, reason: '已取得主页作者 ID。请连接本机视频号采集服务，并在微信中打开该作者主页，再重新识别。' };
        if (this.wechatCreators?.config().enabled) {
          try {
            const allowProfile=Boolean(desktop&&!profile&&item?.author&&item.author!=='未知作者'&&this.connection?.windowHelper?.profile&&this.wechatCreators.config().automatic);
            const priorFor=view=>savedWechatProfile(this.store,account?.id||null,source,item,view);
            let view=allowProfile?await this.desktopWechatView(item,signal,{priorFor}):null;
            signal.throwIfAborted();
            if(!view&&wechatCreatorId(item?.creatorId)&&item.identityStatus!=='pending') {
              creator={...creator,identityStatus:'confirmed',supported:true,adapter:'wechat-collector',source,sourceObjectId:item.sourceId||null,needsCollector:false,reason:'已通过原视频分享链接确认作者；读取作者作品时自动准备微信连接。'};
            } else if(!view) {
              const resolve=()=>read(()=>profile?this.wechatCreators.identifyProfile(profile,signal):this.wechatCreators.identify(source,item,signal));
              try {
                const confirmed=await(this.connection?this.connection.withConnection(signal,resolve,[profile?'creatorFeeds':'detail'],{allowProfile}):resolve());
                requireWechatIdentity(confirmed);
                creator={...creator,...confirmed,identityStatus:'confirmed',needsCollector:false};
              } catch(error) {
                if(!allowProfile||signal.aborted||error.code!=='WECHAT_LITEAPP_PROFILE')throw error;
                // withConnection has returned the temporary network lease.
                view=await this.desktopWechatView(item,signal,{fromHandoff:true,priorFor});
                if(!view)throw error;
              }
            }
            if(view) {
              if((this.engine.accounts?.active(platform)?.id||null)!==(account?.id||null))throw Error('视频号账号发生变化，请重新识别原链接');
              if(['waiting','minimized','feed'].includes(view.status)){
                const prior=priorFor(view);
                if(prior)view=resumeProfile({name:prior.name,creatorId:prior.creatorId,cards:[]},item,prior);
              }
              const reason=view.retainedCount?'已保留上次保存的同一博主清单。请在微信打开该主页，点「连续读取」继续。'
                :profileHint(view.status,creator.name);
              wechatView=view;wechatSeed=item;
              creator={...creator,needsCollector:false,reason};
              if(wechatCreatorId(item.creatorId)&&item.identityStatus!=='pending')creator.identityStatus='confirmed';
            }
          }
          catch (error) { if (signal.aborted) throw error; creator.reason = error.message; }
        }
        else if (parseError) throw parseError;
      } else if (['YouTube', 'B站'].includes(platform)) {
        const metadata = profile && platform !== 'B站' ? null : await read(()=>this.identityMetadata(source, platform, signal));
        if (metadata?.url) profile = profileFromUrl(metadata.url);
        let item, data;
        if (metadata?.id) item = { author: metadata.name, creatorId: metadata.id };
        else if (profile?.platform === 'B站') item = { author: `B站作者 · UID ${profile.id}（昵称待获取）`, creatorId: profile.id };
        else if (profile) {
          data = await read(()=>this.flat(platform === 'YouTube' ? `${profile.url}/videos` : profile.url, platform, 1, 1, signal, account?.id));
          const first = data.entries?.find(Boolean);
          item = this.engine.item({ ...first, uploader: data.uploader || data.channel || first?.uploader, channel_id: data.channel_id || first?.channel_id, uploader_id: data.uploader_id || first?.uploader_id, channel_url: data.channel_url || first?.channel_url }, first?.url?.startsWith('https://') ? first.url : source, platform);
        } else item = (await read(()=>this.engine.parse(source, { limit: 1, signal }))).items[0];
        const id = platform === 'B站' ? (profile?.id || item?.creatorId) : (item?.creatorId?.startsWith('UC') ? item.creatorId : data?.id?.startsWith('UC') ? data.id : null);
        const url = platform === 'B站' && /^\d+$/.test(id || '') ? `https://space.bilibili.com/${id}/video` : platform === 'YouTube' && id ? `https://www.youtube.com/channel/${id}` : null;
        if (!url) throw new Error('原链接未返回稳定的作者 ID，不能用同名搜索结果代替；请直接粘贴博主主页链接');
        creator = { platform, id, url, name: metadata?.name || item.author, avatar: thumbnailUrl(metadata?.avatar || data?.thumbnails?.find(t => t.id === 'avatar_uncropped')?.url || ''), total: metadata?.total ?? null, supported: true, adapter: platform === 'B站' && this.engine.bilibili ? 'bilibili' : 'yt-dlp', listUrl: platform === 'YouTube' ? `https://www.youtube.com/playlist?list=UU${id.slice(2)}` : url, reason: platform === 'B站' ? '按 B站实际页码读取完整作品资料；遇到平台限制时保留清单，请登录、完成官方验证或等待后继续。' : null };
        if (platform === 'B站' && creator.total === null) { const header = await read(()=>this.identityMetadata(url, platform, signal)); if (header?.id === id) Object.assign(creator, { total: header.total, avatar: header.avatar || creator.avatar, name: header.name || creator.name }); }
        if (platform === 'YouTube' && !creator.avatar) {
          try { const header = await read(()=>this.flat(`${url}/videos`, platform, 1, 1, signal, account?.id)); if (header.channel_id === id || header.id === id) creator.avatar = header.thumbnails?.find(t => t.id === 'avatar_uncropped')?.url || ''; }
          catch (error) { if (signal.aborted) throw error; }
        }
      } else throw new Error('该平台尚未接入博主识别');
      signal.throwIfAborted();
      if(platform==='视频号'&&(this.engine.accounts?.active(platform)?.id||null)!==(account?.id||null))throw Error('视频号账号发生变化，请重新识别原链接');
      const record = { id: randomUUID(), creator: { ...creator, accountId: account?.id || null }, source, total: creator.total ?? null, items: [], scanned: 0, cursor: 1, seen: [], status: creator.supported ? 'identified' : 'needs-connection', complete: false, skipped: {}, createdAt: Date.now() };
      if(wechatView)Object.assign(record,{wechatView,wechatSeed,status:'wechat-preview'});
      this.store.put('creator', record.id, record); this.store.put('meta', 'lastCreator', { id: record.id }); this.store.flush(); return record;
    }, '正在从原链接识别博主', false, this.identifyTimeoutMs);
  }
  last() { const id = this.store.get('meta', 'lastCreator')?.id; const r = id ? restoreProfile(this.store.get('creator', id)) : null; if (!r) return null; return { ...r, recoveryAvailable: !r.items.length && Boolean(this.previous(r)), ...(r.status === 'reading' ? { status: 'interrupted', message: '上次读取被中断，可继续读取已保存清单' } : {}) }; }
  clearHistory() {
    if (this.active) throw new Error('请先停止当前博主识别或读取，再清除历史');
    const db = this.store.db; let count;
    db.run('BEGIN TRANSACTION');
    try {
      db.run("DELETE FROM records WHERE kind='creator'"); count = db.getRowsModified();
      db.run("DELETE FROM records WHERE kind='meta' AND id='lastCreator'");
      db.run('COMMIT');
    } catch (error) { db.run('ROLLBACK'); throw error; }
    this.store.flush(); this.changed(); return { cleared: true, count };
  }
  previous(record) {
    if (record?.creator.platform !== 'B站') return null;
    return this.store.list('creator').filter(old => old.id !== record.id && old.creator?.platform === 'B站' && old.creator.id === record.creator.id && (old.creator.accountId || null) === (record.creator.accountId || null) && old.items?.length).sort((a, b) => b.createdAt - a.createdAt)[0] || null;
  }
  recover(id) {
    if (this.active) throw new Error('请先停止当前读取');
    const record = this.store.get('creator', id), previous = this.previous(record);
    if (!record || record.items?.length || !previous) throw new Error('没有可恢复的同一作者清单');
    const restored = { ...previous, id: record.id, source: record.source, createdAt: record.createdAt, complete: false, status: 'interrupted', restartRequired: true, recoveryAvailable: false, message: `已恢复同一作者上次保存的 ${previous.items.length} 条清单（历史结果，并非本次新读取）；继续读取将从第一页重读。` };
    this.store.put('creator', id, restored); this.store.flush(); this.changed(); return restored;
  }
  async refresh(id) {
    let record = this.store.get('creator', id);
    if (!record || record.creator.platform !== 'B站' || !this.engine.bilibili) throw new Error('仅支持补全已保存的 B站作品清单');
    return this.exclusive(async signal => {
      await this.requireLogin(record.creator.platform, signal);
      let updated = 0, unavailable = 0;
      const accountId = this.engine.accounts?.active('B站')?.id;
      const pending = record.items.filter(missingBiliMetadata).slice(0, 50);
      const save = message => { record = { ...record, metadataMessage: message, metadataPending: record.items.filter(missingBiliMetadata).length }; this.store.put('creator', id, record); this.store.flush(); this.changed(); };
      for (const item of pending) {
        try {
          signal.throwIfAborted();
          this.active.label = `正在补全作品信息 ${updated + 1} / ${pending.length}`; this.changed();
          if (this.engine.accounts?.active('B站')?.id !== accountId) throw new Error('读取期间切换了 B站账号，已保留补全进度，请再次补全');
          const data = await this.engine.bilibili.detail(item.url, accountId, signal);
          if (!data || data.uploader_id !== String(record.creator.id)) throw new Error('B站视频详情与当前博主不一致，未修改清单');
          const metadata = this.engine.item(data, item.url, 'B站', item.collection, item.part);
          const populated = Object.fromEntries(Object.entries(metadata).filter(([key, value]) => value !== null && value !== undefined && value !== '' && !(key === 'title' && value === '待获取标题')));
          record = { ...record, items: record.items.map(old => old.key === item.key ? { ...old, ...populated, height: old.height || metadata.height } : old) };
          updated++; save(`已补全 ${updated} 条作品信息`);
        } catch (error) {
          const classified = classifyError(error.message);
          if (!signal.aborted && ['unavailable', 'restricted'].includes(classified.category)) {
            record = { ...record, items: record.items.map(old => old.key === item.key ? { ...old, available: false, metadataError: classified.message } : old) };
            unavailable++; save(`已补全 ${updated} 条，另有 ${unavailable} 条失效或受限作品`); continue;
          }
          save(signal.aborted ? `已停止补全，已取得的 ${updated} 条信息保留` : `已补全 ${updated} 条；${classified.category === 'unknown' ? safeLog(error.message) : classified.message}`);
          return record;
        }
      }
      save(`已补全 ${updated} 条作品信息${unavailable ? `，${unavailable} 条失效或受限作品已标注` : ''}${record.items.filter(missingBiliMetadata).length ? '，仍有缺失信息，可再次补全' : '，当前可用作品信息完整'}`);
      return record;
    }, '正在补全 B站作品信息');
  }
  async page(id, rawFilters, reset = false, extend = false, options = {}) {
    const original = this.store.get('creator', id); if (!original) throw new Error('博主清单不存在，请重新识别');
    if (original.creator.platform === '视频号' && !original.creator.supported && original.creator.reason) {
      throw new Error(original.creator.reason + '（未确认稳定作者 ID，未读取作品）');
    }
    if (original.creator.platform === '视频号') requireWechatIdentity(original.creator);
    if (!original.creator.supported) throw new Error(original.creator.reason);
    const batch = options?.batch === true && original.creator.adapter === 'wechat-collector';
    // A split page is already in this verified creator record. A new read
    // or a batch that will go beyond the buffer still requires the live page.
    const localPage = original.creator.adapter === 'wechat-collector' && !reset && !original.restartRequired &&
      (original.complete || (Array.isArray(original.collectorPending) && original.collectorPending.length > 0 &&
        (!batch || original.collectorCursor?.end === true)));
    const onProgress = typeof options?.onProgress === 'function' ? options.onProgress : null;
    return this.exclusive(async signal => {
      if (original.creator.platform === 'B站') await this.requireLogin(original.creator.platform, signal);
      const restart = !reset && Boolean(original.restartRequired);
      reset = reset || restart;
      let r = reset ? { ...original, items: [], scanned: 0, cursor: 1, seen: [], skipped: {}, complete: false, restartRequired: false, collectorCursor: null, collectorPending: [], usedCollectorCursors: [], filters: normalizeFilters(restart ? original.filters : rawFilters) } : { ...original, filters: original.filters || normalizeFilters(rawFilters) };
      const account = this.engine.accounts?.active(r.creator.platform);
      if (!reset && r.creator.platform === 'B站' && r.scanned > 0 && (r.creator.accountId || null) !== (account?.id || null)) {
        const retained = { ...original, status: 'interrupted', complete: false, restartRequired: true, message: 'B站账号已切换，原清单保留；继续读取将从第一页重新读取，避免混用不同账号的分页。' };
        this.store.put('creator', id, retained); this.store.flush(); return retained;
      }
      r.creator = { ...r.creator, accountId: account?.id || null };
      if (extend && r.filters.limit) r.filters = { ...r.filters, limit: r.filters.limit + 50 };
      if (r.complete) return r;
      let pagesFetched = 0;
      do {
        const count = Math.min(r.creator.platform === 'B站' && this.engine.bilibili ? 30 : 50, r.filters.limit === null ? 50 : r.filters.limit - r.scanned);
        if (count <= 0) { r = { ...r, status: 'limited' }; this.store.put('creator', id, r); this.store.flush(); return r; }
        const checkpoint = { ...r, status: 'reading', message: null }; this.store.put('creator', id, checkpoint); this.store.flush();
        try {
          let entries, final, total = r.total, browserEnd = false, collector, advance;
          if (r.creator.adapter === 'wechat-collector') {
            collector = await this.wechatCreators.page(r.creator, count, signal, r.collectorCursor, r.collectorPending);
            if (!r.collectorPending?.length && !collector.complete && (r.usedCollectorCursors || []).includes(JSON.stringify(collector.next))) throw new Error('平台重复返回旧分页位置，已保留清单；请稍后继续读取');
            entries = collector.items; final = collector.complete; total = collector.total;
            if (collector.profile?.id === r.creator.id) r.creator = { ...r.creator, name: collector.profile.name || r.creator.name, avatar: collector.profile.avatar || r.creator.avatar };
          } else if (r.creator.adapter === 'browser') {
            const data = await this.browser.page(r.creator, count, signal, r.seen); entries = data.items; browserEnd = data.complete; final = false;
          } else {
            if (r.creator.platform === 'B站' && this.engine.bilibili) {
              if (reset) this.engine.bilibili.reset(r.creator);
              const data = await this.engine.bilibili.page(r.creator, r.cursor, count, signal);
              entries = data.entries.map(e => this.engine.item(e, e.webpage_url, 'B站'));
              final = data.complete; total = data.total; advance = data.advance;
            } else {
            const data = await this.flat(r.creator.listUrl, r.creator.platform, r.cursor, count, signal, r.creator.accountId);
            entries = (data.entries || []).filter(Boolean).map(e => this.engine.item({ ...e, uploader: r.creator.name }, e.webpage_url || (e.url?.startsWith('https://') ? e.url : r.creator.platform === 'YouTube' ? `https://www.youtube.com/watch?v=${e.id}` : `https://www.bilibili.com/video/${e.id}`), r.creator.platform));
            total = Number(data.playlist_count || 0) || r.total || null;
            final = entries.length < count || Boolean(total && r.scanned + entries.length >= total);
            }
          }
          const seen = new Set(r.seen), downloaded = item => reusableMediaSize(this.store.get('media', item.key)) > 0;
          if (r.creator.platform === 'B站' && entries.some(item => seen.has(item.key))) throw new Error('B站重复返回已读取作品，请重新读取；原清单和位置已保留');
          const items = [...r.items], skipped = { ...r.skipped };
          for (let item of entries) {
            if (seen.has(item.key)) continue;
            seen.add(item.key);
            // Flat lists may lack exact dates. Hydrate one video at a time only when a date filter is requested.
            if ((r.filters.from || r.filters.to) && !item.publishedAt && r.creator.adapter !== 'browser') {
              try { item = { ...item, ...(await this.engine.parse(item.url, { limit: 1, signal })).items[0] }; }
              catch (error) { if (signal.aborted) throw error; const c = classifyError(error.message); if (['auth', 'rate-limit', 'network'].includes(c.category)) throw error; }
            }
            const why = filterItem(item, r.filters, downloaded);
            if (why) skipped[why] = (skipped[why] || 0) + 1; else items.push(item);
          }
          if (signal.aborted) throw new Error('CANCELLED');
          const scanned = r.scanned + (advance ?? entries.length);
          const progressed = collector && (JSON.stringify(collector.next) !== JSON.stringify(r.collectorCursor) || collector.pending.length !== (r.collectorPending?.length || 0));
          if (collector && !r.collectorPending?.length) r.usedCollectorCursors = [...(r.usedCollectorCursors || []), JSON.stringify(collector.next)];
          r = { ...r, items, skipped, scanned, cursor: r.cursor + (advance ?? entries.length), ...(collector ? { collectorCursor: collector.next, collectorPending: collector.pending } : {}), seen: [...seen], total, complete: final, status: browserEnd ? 'browser-end' : final ? 'complete' : r.filters.limit !== null && scanned >= r.filters.limit ? 'limited' : entries.length || advance || progressed ? 'partial' : 'interrupted', message: browserEnd ? '官方页面显示已到末页，当前清单仅包含实际读取到的展示作品；尚不能保证覆盖该账号全部作品。' : !entries.length && !advance && !final && !progressed ? '页面暂未出现新作品，请在官方窗口加载作品后继续读取' : null };
          pagesFetched++;
          this.store.put('creator', id, r); this.store.flush();
          if (batch) {
            if (this.active) this.active.label = `正在分页读取博主作品（已读 ${r.scanned} 条）`;
            this.changed();
            onProgress?.(r);
          }
        } catch (error) {
          const c = classifyError(error.message);
          const chromePage=r.creator.adapter==='browser'&&this.engine.accounts?.usesExternal?.(r.creator.platform,r.creator.accountId);
          if (c.category === 'auth'&&!chromePage) this.engine.accounts?.markExpired(r.creator.platform, r.creator.accountId);
          const preserve = pagesFetched === 0 && reset && ['B站', '视频号'].includes(original.creator.platform) && original.items.length ? original : checkpoint;
          r = { ...preserve, complete: false, restartRequired: preserve === original || Boolean(preserve.restartRequired) || /重复返回|读取期间变化/.test(error.message), status: signal.aborted ? 'cancelled' : 'interrupted', message: signal.aborted ? '已停止；已读取清单保留，可继续读取' : (preserve === original ? '重新读取失败，原清单已保留；' : '') + (c.category === 'unknown' ? safeLog(error.message) : c.message) };
          r.recoveryAvailable = !r.items.length && Boolean(this.previous(r));
          this.store.put('creator', id, r); this.store.flush(); return r;
        }
      } while (batch && r.status === 'partial' && !r.complete && !signal.aborted);
      return r;
    }, '正在分页读取博主作品', original.creator.platform === '视频号' && !localPage);
  }
}
