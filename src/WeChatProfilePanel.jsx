import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Check, Copy, Download, Link2, LoaderCircle, RefreshCw, Search, Square } from 'lucide-react';
import { enqueueInChunks } from './batch.js';
import { collectibleIndexes, normalizeProfile, profileConfirmed } from '../electron/wechat-profile-state.js';
import { profileMedia } from './wechatProfileMedia.js';
import './WeChatProfilePanel.css';

const clock = seconds => Number.isInteger(seconds)&&seconds>0
  ? [Math.floor(seconds/60), seconds%60].map(n=>String(n).padStart(2,'0')).join(':') : '—';

const batchLimit = 10;
function profileRows(view, accountId, media) {
  const local = profileMedia(view, accountId, media);
  const links = new Map(view.links.map((item, i) => [view.positions[i], item]));
  const eligible = collectibleIndexes(view);
  // An index belongs to one snapshot only. A page refresh can insert new cards at the top.
  const identities = view.cards.map(card => JSON.stringify([view.creatorId, card.title, card.duration]));
  const counts = new Map();
  for (const id of identities) counts.set(id, (counts.get(id) || 0) + 1);
  return view.cards.map((card, index) => {
    const saved = local.get(index);
    const link = saved ? null : links.get(index);
    const id = identities[index];
    const unique = counts.get(id) === 1;
    const pending = !saved && !link && unique && eligible.has(index);
    const key = !link && !pending ? null : unique ? id : 'link:' + link.key;
    return { ...card, index, key, saved, link, pending };
  });
}

function isChosen(row, selected) {
  return row.key && selected.has(row.key) && (!selected.get(row.key) || selected.get(row.key) === row.link?.key);
}

// A diagnostic must never click in WeChat, reset a selection or hold the task lock.
// The component is keyed by record, account and verified profile. Old requests
// also expire on manual reads or unmount, even when the user returns to the same author.
function useProfileCheck({ record, perform, read, allowProfileRefresh, locked, editing }) {
  const [result,setResult]=useState(null);
  const [checking,setChecking]=useState(false);
  const serial=useRef(0),inFlight=useRef(false),lastFocus=useRef(0);
  const current=useRef(null);
  current.current={record,read,allowProfileRefresh,locked,editing,perform};
  async function check(manual=false){
    const now=Date.now(), ctx=current.current;
    if(ctx.locked||inFlight.current||(!manual&&now-lastFocus.current<1500))return;
    const version=++serial.current, snapshot=ctx.record;
    lastFocus.current=now;inFlight.current=true;setChecking(true);
    try{
      const report=await ctx.perform('creatorWechatCheck',snapshot.id);
      if(serial.current!==version||current.current.record.id!==snapshot.id||!report?.status)return;
      setResult(report);
      const latest=current.current,view=latest.record.wechatView;
      // No automatic takeover when the user is filtering, selecting, working
      // with another source, or needs to confirm a same-name profile.
      if(!manual&&(report.status==='profile'||(report.status==='candidate'&&!view.cards?.length))&&(report.mergedCount??report.count)>(view.cards?.length||0)&&
        view.status!=='candidate'&&!latest.locked&&!latest.editing&&latest.allowProfileRefresh()){
        void latest.read({automatic:true});
      }
    }catch{
      if(serial.current===version)setResult({status:'unavailable',message:'未能完成检查。请保持微信主页打开后重新检查。'});
    }finally{
      if(serial.current===version){inFlight.current=false;setChecking(false);}
    }
  }
  useEffect(()=>{
    let timer;
    const onFocus=()=>{clearTimeout(timer);timer=setTimeout(()=>check(),400);};
    onFocus();
    window.addEventListener('focus',onFocus);
    return ()=>{clearTimeout(timer);window.removeEventListener('focus',onFocus);serial.current++;inFlight.current=false;};
  },[]);
  useEffect(()=>{
    if(!locked)return;
    serial.current++;inFlight.current=false;setChecking(false);setResult(null);
  },[locked]);
  return {result,checking,recheck:()=>check(true)};
}

function ProfileCheck({status,checking,recheck,disabled,view,error,note}){
  const ok=status?.status==='profile';
  const showReason=status&&!ok&&!error&&!note&&status.status!==view.status;
  const loaded=Number.isInteger(view.loadedCount)?view.loadedCount:view.cards.length;
  const previous=Number.isInteger(view.retainedCount)&&view.retainedCount>0?view.retainedCount:0;
  return <div className="wx-check">
    <div className="wx-check-row">
      <span className={'wx-check-state '+(status&&!ok?'warn':'')}>
        {checking?<LoaderCircle size={14} className="spin"/>:<Activity size={14}/>}
        {checking?'正在检查微信主页':ok?'已检测到微信主页':status?'微信主页待核对':'微信主页检查'}
      </span>
      {status?.version&&<span>微信 {status.version}{status.updated?' · 版本已变化':''}</span>}
      {ok&&Number.isInteger(status.count)&&<span>当前加载 {status.count} 条</span>}
      {previous>0&&<span>上次读取 {loaded} 条，另保留 {previous} 条历史作品</span>}
      <button className="text-button" disabled={disabled||checking} onClick={recheck}>检查兼容性</button>
    </div>
    {showReason&&<p role="status">{status.message}</p>}
    {ok&&!error&&!note&&(status.mergedCount??status.count)>view.cards.length&&view.status!=='candidate'&&
      <p role="status">微信已加载更多作品。点「{view.cards.length?'更新清单':'读取微信主页'}」同步。</p>}
  </div>;
}

export default function WeChatProfilePanel({allowProfileRefresh,record,busy,stopping,progress,error,submitting,setSubmitting,read,stop,settings,perform,notify,done,media,safe}) {
  const {creator,viewNote}=record;
  const view=useMemo(()=>{
    const normalized=normalizeProfile(record.wechatView);
    // Keep the original positions even for a legacy card with no readable caption.
    normalized.cards=normalized.cards.map(card=>typeof card?.title==='string'?card:{...card,title:''});
    return normalized;
  },[record.wechatView]);
  const [query,setQuery]=useState(''),[selected,setSelected]=useState(new Map()),[shares,setShares]=useState('');
  const [onlyLinks,setOnlyLinks]=useState(false);
  const [batchSize,setBatchSize]=useState(5);
  const [collecting,setCollecting]=useState(false);
  const allRows=useMemo(()=>profileRows(view,creator.accountId,media),[view,creator.accountId,media]);
  // Carry a checked card across a successful link lookup, then bind the choice to that exact link.
  useEffect(()=>{
    setSelected(old=>old.size ? new Map(allRows.filter(row=>isChosen(row,old)).map(row=>[row.key,row.link?.key])) : old);
  },[allRows]);
  const downloadable=allRows.filter(row=>row.link).length;
  const savedCount=allRows.filter(row=>row.saved).length;
  const pending=allRows.filter(row=>row.pending);
  const previewCount=allRows.length-downloadable-savedCount-pending.length;
  const keyword=query.trim().toLowerCase();
  const rows=allRows.filter(row=>(!onlyLinks||!downloadable||row.link)&&row.title.toLowerCase().includes(keyword));
  const checked=row=>isChosen(row,selected);
  const visibleLinks=rows.filter(row=>row.link);
  const visiblePending=rows.filter(row=>row.pending);
  const chosen=visibleLinks.filter(checked).map(row=>row.link);
  const requested=visiblePending.filter(checked);
  const pendingCount=pending.filter(checked).length;
  const hidden=selected.size-chosen.length-requested.length;
  const firstCount=Math.min(batchSize,visiblePending.length,batchLimit-pendingCount+requested.length);
  const allChosen=chosen.length>0&&chosen.length===visibleLinks.length;
  const locked=busy||submitting||collecting, candidate=view.status==='candidate';
  const unconfirmed=!profileConfirmed(view);
  const {result:diagnosis,checking,recheck}=useProfileCheck({
    record,perform,read,allowProfileRefresh,locked,
    editing:Boolean(selected.size||shares||query||onlyLinks||error)
  });
  function selectRows(group, count) {
    const next = new Map(selected);
    group.forEach((row,i)=>{ if(i<count) next.set(row.key,row.link?.key); else next.delete(row.key); });
    setSelected(next);
  }
  async function collect() {
    if(locked||!requested.length||requested.length>batchLimit)return;
    setCollecting(true);
    try { await read({collect:requested.map(row=>row.index)}); }
    finally { setCollecting(false); }
  }
  async function copyList() {
    try{
      const text=rows.map(({index,title,duration,link,saved})=>[index+1,clock(duration),title||'未填写标题',saved?'本地已有':'',link?.url||saved?.url].filter(Boolean).join('  ')).join('\n');
      await navigator.clipboard.writeText(creator.name+'\n'+text);
      notify('已复制 '+rows.length+' 条作品信息');
    }catch{notify('未能写入剪贴板，请选中标题复制。',true);}
  }
  async function submit() {
    if(!chosen.length||locked)return;
    setSubmitting(true);
    try{
      const result=await enqueueInChunks(perform,chosen,{wechatProfile:{id:record.id,creatorId:view.creatorId}});
      notify('已加入 '+result.added.length+' 条，跳过 '+result.skipped.length+' 条'+(result.error?'，'+result.error:''),!!result.error);
      if(result.added.length&&!result.error)done();
    }finally{setSubmitting(false);}
  }
  return <section className="panel wx-public" aria-label="微信主页作品">
    <div className="wx-public-head">
      <div><h2>微信主页作品 {view.cards.length>0&&<small>已读取 {view.cards.length} 条</small>}</h2>
        {!view.cards.length&&!error&&!viewNote&&(!diagnosis||diagnosis.status===view.status)&&<p>{creator.reason}</p>}</div>
      <div className="ai-actions">
        {busy||collecting?<button className="button" disabled={stopping} onClick={stop}><Square size={15}/>{stopping?'正在停止…':collecting?'停止获取':'停止读取'}</button>:<>
          <button className={candidate?'button':'button primary'} disabled={locked} onClick={()=>read({})}><RefreshCw size={15}/>{view.cards.length?'更新清单':'读取微信主页'}</button>
          {view.cards.length>0&&view.cards.length<500&&!unconfirmed&&<>
            <button className="button" disabled={locked} onClick={()=>read({more:true})}>读取更多</button>
            <button className="button" title="持续读取至微信不再加载或达到本次上限，可随时停止" disabled={locked} onClick={()=>read({more:true,untilEnd:true})}>连续读取</button>
          </>}
          {(candidate||view.status==='selected'&&unconfirmed)&&<button className="button primary" disabled={locked} onClick={()=>read({select:true})}>确认此主页，读取 {view.count||view.cards.length} 条作品</button>}

        </>}
        {(busy||collecting)&&<button className="button" onClick={()=>safe('windowAction','close')}>退出程序</button>}
      </div>
    </div>
    {!locked&&<ProfileCheck status={diagnosis} checking={checking} recheck={recheck} disabled={locked} view={view} error={error} note={viewNote}/>}
    {(busy||collecting)&&<p className="wx-public-progress" role="status"><LoaderCircle size={15} className="spin"/>{stopping?'正在停止，已取得的链接会保留。':progress||(collecting?'正在逐条获取链接，请勿操作微信或剪贴板。':'正在读取微信主页…')}</p>}
    {error&&<p className="wx-public-error" role="alert">{error}</p>}
    {!locked&&!error&&viewNote&&<p className="wx-public-note" role="status">{viewNote}</p>}
    {!view.cards.length?<div className="wx-public-guide">
      {candidate?<p>微信已加载「{creator.name}」的 {view.count} 条作品。也可以在微信下滑到原视频，再点「读取微信主页」核对。</p>:<p>在微信「搜一搜」搜索「{creator.name}」，点头像进入有博主介绍和作品网格的主页，再切回风沙。</p>}
      {record.wechatSeed?.title&&<p>原视频「{record.wechatSeed.title}」</p>}
      <button className="text-button" disabled={locked} onClick={async()=>{try{await navigator.clipboard.writeText(creator.name);notify('已复制博主名，可在微信中搜索');}catch{notify('复制失败，请手动输入博主名',true);}}}>复制博主名</button>
    </div>:<>
      <div className="wx-public-counts">
        <span>可直接下载 <b>{downloadable}</b> 条</span>
        <span>待取链接 <b>{pending.length}</b> 条</span>
        <span>本地已有 <b>{savedCount}</b> 条</span>
        {previewCount>0&&<span>仅预览 <b>{previewCount}</b> 条</span>}
      </div>
      {view.status==='selected'&&!unconfirmed&&<p className="wx-public-note">正在使用你确认的「{creator.name}」主页。原视频尚未匹配，取链接时会逐条核对所选作品。</p>}
      {unconfirmed?<p className="wx-public-tip">原分享尚未与这个主页匹配。请核对微信中的作者后点「确认此主页」，或滑到原视频后点「更新清单」。</p>:
        pending.length>0&&<p className="wx-public-tip">请在电脑版微信中保持「{creator.name}」的主页打开。每次最多取 10 条，逐条使用微信的「分享 → 复制链接」，<strong>会覆盖剪贴板，不会发送消息。</strong> 核对后再点「加入下载」。</p>}
      <div className="wx-public-bar">
        <label><Search size={16}/><input type="search" placeholder="筛选作品标题" aria-label="筛选微信作品" disabled={locked} value={query} onChange={e=>setQuery(e.target.value)}/></label>
        {downloadable>0&&<button className="button" disabled={locked} aria-pressed={onlyLinks} onClick={()=>setOnlyLinks(!onlyLinks)}>{onlyLinks?'显示全部作品':'只看可下载'}</button>}
        <button className="button" disabled={locked||!rows.length} onClick={copyList}><Copy size={15}/>复制清单</button>
        {selected.size>0&&<button className="text-button" disabled={locked} onClick={()=>setSelected(new Map())}>清空勾选</button>}
      </div>
      <div className="wx-public-actions">
        {pending.length>0&&<div>
          <select aria-label="待取链接数量" disabled={locked||!visiblePending.length} value={batchSize} onChange={e=>setBatchSize(Number(e.target.value))}>
            {Array.from({length:batchLimit},(_,i)=><option key={i} value={i+1}>{i+1} 条</option>)}
          </select>
          <button className="button" title="勾选当前结果中靠前的待取链接作品" disabled={locked||!firstCount} onClick={()=>selectRows(visiblePending,firstCount)}>勾选前 {firstCount||batchSize} 条</button>
          <button className={'button'+(!chosen.length?' primary':'')} disabled={locked||!requested.length} onClick={collect}><Link2 size={15}/>从微信获取链接（{requested.length}）</button>
        </div>}
        <div>
          <button className="button" disabled={locked||!visibleLinks.length} onClick={()=>selectRows(visibleLinks,allChosen?0:visibleLinks.length)}>{allChosen?'取消全选可下载作品':'全选可下载作品'}</button>
          <button className={'button'+(chosen.length||!pending.length?' primary':'')} disabled={locked||!chosen.length} onClick={submit}><Download size={16}/>加入下载（{chosen.length}）</button>
        </div>
      </div>
      {hidden>0&&<p className="wx-public-filtered">另有 {hidden} 条勾选已隐藏。取链接和加入下载只处理当前筛选结果。</p>}
      {pendingCount>=batchLimit&&<p className="wx-public-filtered">已勾选 10 条待取链接作品。取完这一批或取消部分勾选后可继续选择。</p>}
      <details className="wx-public-shares">
        <summary>补充分享链接</summary>
        <p>粘贴最多 30 条微信视频号分享链接。软件会核对作者和作品标题，跳过重复或无法唯一匹配的作品。</p>
        <textarea aria-label="补充视频号链接" rows={3} value={shares} disabled={locked} onChange={e=>setShares(e.target.value)} placeholder="https://weixin.qq.com/sph/…"/>
        <button className="button" disabled={locked||!shares.trim()} onClick={async()=>{if(await read({shares}))setShares('');}}><Check size={15}/>识别并匹配</button>
      </details>
      <div className="wx-public-list" key={keyword+'-'+onlyLinks}>
        {rows.map(row=>{
          const {title,duration,pinned,index,link,saved,pending,key}=row;
          const Row=key?'label':'div';
          const active=Boolean(checked(row));
          const disabled=locked||(pending&&!active&&pendingCount>=batchLimit);
          return <Row className={'wx-public-row'+(link?' linked':pending?' pending':'')+(active?' checked':'')} key={key||index}>
          {key?<input type="checkbox" aria-label={'选择 '+title} disabled={disabled} checked={active} onChange={()=>selectRows([row],active?0:1)}/>:<span className="wx-public-index">{index+1}</span>}
          <span>{pinned&&<small>置顶</small>}{title||'未填写标题'}</span>
          <time>{clock(duration)}</time>
          {saved?<button className="text-button" aria-label={'定位本地视频 '+title} title="在文件夹中显示" onClick={()=>safe('locateFile',saved.id)}>本地已有</button>:
            <span className={link?'badge green':pending?'badge blue':'wx-public-meta'} title={!link&&!pending?'无法唯一核对作品，可尝试手动补充分享链接。':undefined}>{link?(index===view.original?'原分享':'已有链接'):pending?'待取链接':'仅预览'}</span>}
        </Row>;})}
        {!rows.length&&<p>没有匹配的作品，请调整关键词。</p>}
      </div>
    </>}
    <details className="wx-public-legacy">
      <summary>旧版微信连接选项</summary>
      <p>新版微信直接读取主页即可。仅旧版网页需要连接采集服务，已读取的作品会保留。</p>
      <button className="button" disabled={locked} onClick={()=>read({connect:true})}>检测旧版连接</button>
      <button className="text-button" disabled={locked} onClick={settings}>视频号连接设置</button>
    </details>
  </section>;
}
