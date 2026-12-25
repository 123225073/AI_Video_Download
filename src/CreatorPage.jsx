import React, { useEffect, useState, useRef } from 'react';
import { Users, ArrowLeft, Search, Download, LoaderCircle, ExternalLink, Square, CalendarDays, CircleHelp, FileVideo } from 'lucide-react';
import { enqueueInChunks, concurrencyLabel } from './batch.js';
import Thumb from './Thumbnail.jsx';
import { thumbnailUrl } from '../electron/thumbnail.js';
import { creatorLoginPrompt, bilibiliCreatorSource, CREATOR_LOGIN_REQUIRED } from '../electron/creator-login.js';
import CollectorConnectionPrompt from './CollectorConnectionPrompt.jsx';
import WeChatProfilePanel from './WeChatProfilePanel.jsx';

const STATUS = { identified: '博主已确认，待读取', 'needs-connection': '作者已识别 · 需连接采集服务', reading: '正在读取', partial: '清单尚未完整', limited: '已达到本次读取数量', complete: '已读取至平台返回的末页', interrupted: '读取中断，可继续', cancelled: '已停止，可继续', 'browser-end': '页面已到末页 · 覆盖范围待验证' };
export default function CreatorPage({ onVideo,onTranscribe,state, record, setRecord, identifying, perform, safe, notify, back, accounts, settings, reidentify, done, error, source, setSource, identify, ensureCreatorLogin, onHistoryCleared }) {
  const [filters, setFilters] = useState(() => { const f = record?.filters; return { period: f?.period || (f?.from && f?.to ? 'custom' : 'all'), from: f?.from || '', to: f?.to || '', limit: f ? f.limit === null ? 'all' : String(f.limit) : '50', keyword: f?.keyword || '', excludeDownloaded: f?.excludeDownloaded !== false, includeUnknown: Boolean(f?.includeUnknown) }; });
  const [busy, setBusy] = useState(false), [selected, setSelected] = useState(new Set()), [query, setQuery] = useState(''), [submitting, setSubmitting] = useState(false), [submitted, setSubmitted] = useState(0);
  const stopped = useRef(false);
  const taskRunning = useRef(false);
  const [stopping, setStopping] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [clearDialog, setClearDialog] = useState(false), [clearing, setClearing] = useState(false), [clearError, setClearError] = useState(null);
  const clearDisabled = busy || identifying || submitting || clearing || Boolean(state.creatorProgress);
  async function clearHistory() {
    if (clearDisabled) return;
    setClearing(true); setClearError(null);
    try {
      const result = await perform('creatorClearHistory');
      setRecord(null); setSource(''); setSelected(new Set()); setQuery(''); setActionError(null);
      onHistoryCleared?.(); setClearDialog(false); notify(`已清除 ${result.count} 条博主历史`);
    } catch (e) { setClearError(e.message); } finally { setClearing(false); }
  }
  useEffect(() => setActionError(null), [source, record?.id]);
  const wechatSource = /https?:\/\/(?:channels\.)?weixin\.qq\.com(?:\/|\s|$)/i.test(source || '');
  const mediaKeys = new Set(state.media.filter(m => m.exists).map(m => m.id));
  const creator = record?.creator, duplicate = item => mediaKeys.has(item.key);
  const hasCreatorId = creator?.id != null && String(creator.id).trim().length > 0;
  const creatorConfirmed = hasCreatorId && creator?.identityStatus !== 'pending';
  const canRead = creatorConfirmed && creator?.supported;
  const publicView=record?.wechatView&&!creator?.supported;
  const [connecting,setConnecting]=useState(false);
  const skipReturn=useRef(false);
  const canRestoreView=creator?.supported&&record.previewCreator&&!record.items.length&&!record.scanned&&!record.collectorPending?.length;
  const isCurrent=useRef(record?.id);isCurrent.current=record?.id;
  async function readWechatView(options) {
    if(!(publicView||options.restore&&canRestoreView)||identifying||taskRunning.current||submitting)return false;
    const id=record.id;
    const updateCurrent=next=>setRecord(current=>current?.id===id&&next?.id===id?next:current);
    let applied=false;
    taskRunning.current=true;stopped.current=false;setStopping(false);setActionError(null);setBusy(true);
    setConnecting(Boolean(options.connect));
    try{
      const next=await perform('creatorWechatView',id,options);
      if(next?.id===id&&isCurrent.current===id&&!stopped.current){updateCurrent(next);applied=true;return true;}
    }catch(e){
      if(isCurrent.current===id&&!stopped.current&&!options.automatic){
        const fallback=options.connect&&record.wechatView.cards?.length&&/未接通完整采集|完整采集暂未接通/.test(e.message);
        setActionError(fallback?'完整采集暂不可用，仍可使用下面的主页清单和分享链接。':e.message);
      }
    }
    finally{
      // Each page or verified link is saved separately, including before a stop or failure.
      if(!applied&&(options.more||options.collect)&&isCurrent.current===id){
        const saved=await perform('creatorLast').catch(()=>null);
        if(saved?.id===id&&isCurrent.current===id){
          updateCurrent(stopped.current&&options.collect?{...saved,viewNote:'已停止获取。已取得的链接保留在清单中，剩余勾选的作品可以重试。'}:saved);
        }
      }
      if(options.collect)skipReturn.current=!document.hasFocus();
      taskRunning.current=false;setBusy(false);setStopping(false);setConnecting(false);
    }
    return false;
  }
  const onReturn=useRef(null);
  onReturn.current=()=>{if(publicView&&!busy&&!identifying&&!submitting&&!clearDialog&&(!source||source.includes(record.source)))void readWechatView({automatic:true});};
  useEffect(()=>{
    if(!publicView)return;
    let timer;
    skipReturn.current=false;
    const focus=()=>{
      clearTimeout(timer);
      // Returning from WeChat's share menu must not replace the collection result or its message.
      if(taskRunning.current||skipReturn.current){skipReturn.current=false;return;}
      timer=setTimeout(()=>onReturn.current?.(),400);
    };
    // A restored empty profile can already be open in WeChat before this tab mounts.
    if (!source && !record.wechatView.cards?.length && record.wechatView.status!=='candidate') focus();
    window.addEventListener('focus',focus);
    return ()=>{clearTimeout(timer);window.removeEventListener('focus',focus);};
  },[publicView,record?.id]);
  const waitingWeChat = state.collectorConnection?.phase === 'waiting' && state.collectorConnection.needsPage === true
    && !stopping && (identifying ? wechatSource : busy && creator?.platform === '视频号' && (!publicView||connecting));
  useEffect(() => { if (identifying) { stopped.current = false; setStopping(false); } }, [identifying]);
  useEffect(() => { if (!busy && !identifying) setStopping(false); }, [busy, identifying]);
  const items = record?.items || [], visible = items.filter(i => i.title.toLowerCase().includes(query.toLowerCase()));
  const login = creator && state.accounts.find(a => creator.platform === 'B站' ? a.platform === 'B站' && a.active : a.id === creator.accountId);
  const loginIssue = creatorLoginPrompt(creator?.platform === 'B站' || bilibiliCreatorSource(source) ? 'B站' : null, state.accounts.find(a => a.platform === 'B站' && a.active));
  const update = (key, value) => setFilters(f => ({ ...f, [key]: value }));
  async function load(reset = false, extend = false) {
    if (!canRead || identifying || taskRunning.current) return;
    if (!ensureCreatorLogin(creator.platform)) return;
    taskRunning.current = true; stopped.current = false; setStopping(false); setActionError(null); setBusy(true); if (reset) setSelected(new Set());
    try {
      let next = await perform('creatorPage', record.id, filters, reset, extend); setRecord(next);
      while (next.status === 'partial' && next.creator?.supported && next.creator.identityStatus !== 'pending' && String(next.creator.id || '').trim() && !stopped.current) { next = await perform('creatorPage', record.id, filters); setRecord(next); }
    } catch (e) { if (e.code === CREATOR_LOGIN_REQUIRED) ensureCreatorLogin('B站', e.message); else setActionError(e.message); } finally { taskRunning.current = false; setBusy(false); }
  }
  async function stop() {
    if (stopping) return;
    stopped.current = true; setStopping(true); setActionError(null);
    try { await perform('creatorCancel'); }
    catch (e) { stopped.current = false; setStopping(false); setActionError(e.message); }
  }
  async function refresh() { if (!ensureCreatorLogin(creator.platform)) return; setBusy(true); try { setRecord(await perform('creatorRefresh', record.id)); } catch (e) { if (e.code === CREATOR_LOGIN_REQUIRED) ensureCreatorLogin('B站', e.message); } finally { setBusy(false); } }
  async function recover() { setBusy(true); try { const next = await perform('creatorRecover', record.id); setRecord(next); setSelected(new Set()); const f = next.filters || {}; setFilters({ period: f.period || 'all', from: f.from || '', to: f.to || '', limit: f.limit === null ? 'all' : String(f.limit || 50), keyword: f.keyword || '', excludeDownloaded: f.excludeDownloaded !== false, includeUnknown: Boolean(f.includeUnknown) }); } catch {} finally { setBusy(false); } }
  async function submit() {
    setSubmitting(true); setSubmitted(0);
    const result = await enqueueInChunks(perform, items.filter(i => selected.has(i.key)), {}, setSubmitted);
    notify(`已加入 ${result.added.length} 条，跳过 ${result.skipped.length} 条${result.error ? `；后续提交中断：${result.error}，可再次提交未完成条目` : '，其余任务自动排队'}`, Boolean(result.error));
    setSubmitting(false); if (result.added.length && !result.error) done();
  }
  return <>
    {clearDialog && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-label="清除所有博主历史"><div className="modal-head"><h2>清除所有博主历史？</h2></div><p>清除本机保存的全部博主链接、作者信息、作品清单和读取位置。清除后需要重新识别和读取。</p><p>已下载视频、下载任务、平台账号、文案和转写结果都会保留。</p>{clearError && <p role="alert">{clearError}</p>}<div className="modal-actions"><button className="button" autoFocus disabled={clearing} onClick={() => setClearDialog(false)}>取消</button><button className="button danger" disabled={clearDisabled} onClick={clearHistory}>{clearing ? '正在清除…' : '清除全部博主历史'}</button></div></section></div>}
    {waitingWeChat && <CollectorConnectionPrompt connection={state.collectorConnection} perform={perform} onStop={stop} onExit={()=>safe('windowAction','close')} stopping={stopping} error={actionError}/>}
    <header className="page-heading"><div><h1>博主批量下载</h1><p>确认博主和读取范围，勾选作品后加入下载队列</p></div><div className="ai-actions"><button className="button" disabled={clearDisabled} onClick={() => { setClearError(null); setClearDialog(true); }}>清除博主历史</button><button className="button" onClick={back}><ArrowLeft size={17}/>返回链接输入</button></div></header>
    <div className="workflow-strip" aria-label="批量下载步骤">
      {['识别博主','读取作品','勾选下载'].map((label, index) =>
        <span key={label} aria-current={index === (!creator ? 0 : (items.length || (publicView && record.wechatView.cards?.length)) ? 2 : 1) ? 'step' : undefined}><b>{index+1}</b>{label}</span>)}
    </div>
    <section className="panel creator-source"><label>博主主页或原视频链接<input aria-label="博主链接" value={source || ''} onChange={e=>setSource(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&source?.trim()&&!busy&&!identifying&&!submitting){e.preventDefault();identify();}}} placeholder="粘贴博主主页或任意一条作品链接，按回车快速识别" disabled={busy || identifying || submitting}/></label><button className="button primary" disabled={!source?.trim() || busy || identifying || submitting} onClick={()=>identify()}><Search size={17}/>{creator?'识别新博主':'识别博主'}</button></section>
    {loginIssue && <div className="creator-notice"><CircleHelp size={18}/><span>{loginIssue.message}</span><button className="button" disabled={busy || identifying} onClick={() => ensureCreatorLogin('B站')}>登录后读取</button></div>}
    {(!publicView || connecting || identifying) && state.collectorConnection && ['preparing','trusting','waiting','restoring'].includes(state.collectorConnection.phase) && <div className="creator-notice"><LoaderCircle className="spin" size={17}/>{state.collectorConnection.label}</div>}
    {!publicView && (error || actionError) && <div className="creator-notice unavailable"><CircleHelp size={18}/><span>{error || actionError}</span><button className="text-button" onClick={() => source?.includes('weixin.qq.com') ? settings() : accounts()}>检查连接与登录</button></div>}
    {identifying ? <section className="panel creator-loading"><LoaderCircle className="spin"/><h3>正在从原链接识别博主…</h3><p>{wechatSource ? state.collectorConnection?.phase === 'waiting' ? '请在微信中保持官方视频号窗口打开并刷新；连接成功后自动继续。' : '正在识别原链接作者并检查微信主页。' : '正在读取官方页面；出现登录或验证时，请在打开的官方窗口完成后重试。无需逐条播放视频。'}</p><div className="ai-actions"><button className="button" disabled={stopping} onClick={stop}><Square size={15}/>{stopping ? '正在停止…' : '停止识别'}</button><button className="button" onClick={()=>safe('windowAction','close')}>退出程序</button></div></section> : !creator ? <section className="panel empty"><Users size={36}/><h3>读取博主的发布作品</h3><p>粘贴主页或任意作品的分享文案 → 识别博主 → 读取作品 → 勾选下载。无需逐条播放。</p>{wechatSource && <button className="button" onClick={settings}>视频号连接</button>}</section> : <>
      <section className="panel creator-identity"><div className="creator-avatar">{creator.avatar?.startsWith('https://') ? <img src={thumbnailUrl(creator.avatar)} alt="" referrerPolicy="no-referrer" onError={e => e.currentTarget.style.display = 'none'}/> : null}<Users size={30}/></div><div className="creator-name"><span className="badge blue">采集对象 · {creator.platform}</span><h2>{creator.name}</h2><p>{publicView && record.wechatView.creatorId ? (record.wechatView.status==='verified'?'微信主页与原分享的作者 ID 一致':record.wechatView.status==='matched'?'已匹配原分享，作者 ID 待核对':record.wechatView.status==='selected'?'已选择微信主页，原分享尚未匹配':'同名主页，原分享尚未匹配') : hasCreatorId ? `作者 ID：${creator.id}${creatorConfirmed ? '' : ' · 身份待确认'}` : '作者 ID 尚未取得 · 作者待确认'}</p><p>{publicView?'以微信中当前加载的公开作品为准':record.total != null ? `平台报告作品数：${record.total}（不等于本次读取数）` : '作品总数：尚未取得，读取后以平台返回为准'}</p>{creator.url && <button className="text-button" onClick={() => safe('openSource', creator.url)}><ExternalLink size={14}/>查看博主主页</button>}</div><div className="creator-login">{creator.platform === '视频号' ? <><span>作品读取与下载</span><strong>{publicView?'微信主页清单':'使用微信视频号连接'}</strong><small>{publicView?'返回风沙时自动更新':'无需元宝账号 · 按任务自动连接'}</small><button className="text-button" onClick={settings}>视频号连接设置</button></> : <><span>使用的登录账号</span><strong>{login ? login.name : creator.platform === 'B站' ? '请先登录 B站账号' : '未选择账号 · 尝试公开内容'}</strong><small>{login?.status || (creator.platform === 'B站' ? '浏览器登录不会自动共享' : '需要时请先登录')}</small><button className="text-button" onClick={() => accounts(creator.platform)}>管理平台账号</button></>}</div></section>
      {publicView&&<WeChatProfilePanel key={JSON.stringify([record.id,creator.accountId,record.wechatView.creatorId])} progress={state.creatorProgress?.label} error={actionError || (!record.wechatView.cards?.length && error)} {...{record,busy,stopping,submitting,setSubmitting,stop,settings,perform,notify,done,safe}} media={state.media} read={readWechatView}/>}
      {canRestoreView&&<button className="button" disabled={busy||submitting} onClick={()=>readWechatView({restore:true})}><ArrowLeft size={16}/>返回微信主页清单</button>}
      {!publicView&&(!creator.supported || creator.needsCollector) && creator.reason && <div className={`creator-notice ${creator.supported ? '' : 'unavailable'}`}><CircleHelp size={18}/><div><span>{creator.reason}</span>{creator.needsCollector && <div className="ai-actions"><button className="button" onClick={settings}>准备微信连接</button><button className="button" onClick={reidentify}>重新识别原链接</button><button className="text-button" onClick={back}>返回批量链接下载</button></div>}</div></div>}
      {(creator.supported || items.length > 0) && <><section className="panel creator-range"><div className="section-title"><h2><CalendarDays size={20}/>读取作品</h2><span className="hint">作品发布时间，非下载时间</span></div><div className="creator-filter-grid">
        <label>发布时间<select aria-label="作品发布时间" disabled={busy} value={filters.period} onChange={e => update('period', e.target.value)}><option value="all">全部可访问作品</option><option value="7">最近 7 天</option><option value="30">最近 30 天</option><option value="90">最近 90 天</option><option value="custom">自定义日期</option></select></label>
        <label>读取数量<select aria-label="作品读取数量" disabled={busy} value={['50', '100', 'all'].includes(filters.limit) ? filters.limit : 'custom'} onChange={e => update('limit', e.target.value === 'custom' ? '200' : e.target.value)}><option value="50">最近 50 条（按平台顺序）</option><option value="100">最近 100 条（按平台顺序）</option><option value="custom">自定义条数</option><option value="all">持续读取至平台末页</option></select></label>
        <label>标题关键词<input aria-label="作品标题关键词" placeholder="例如：读书" disabled={busy} value={filters.keyword} onChange={e => update('keyword', e.target.value)}/></label>
        {!['50', '100', 'all'].includes(filters.limit) && <label>自定义条数<input aria-label="自定义作品条数" type="number" min="1" max="100000" disabled={busy} value={filters.limit} onChange={e => update('limit', e.target.value)}/></label>}
        {filters.period === 'custom' && <><label>开始日期<input aria-label="作品开始日期" type="date" disabled={busy} value={filters.from} onChange={e => update('from', e.target.value)}/></label><label>结束日期<input aria-label="作品结束日期" type="date" disabled={busy} value={filters.to} onChange={e => update('to', e.target.value)}/></label></>}
      </div><div className="creator-filter-checks"><span className="badge blue">仅视频作品</span><label><input type="checkbox" checked={filters.excludeDownloaded} disabled={busy} onChange={e => update('excludeDownloaded', e.target.checked)}/>排除已下载</label><label><input type="checkbox" checked={filters.includeUnknown} disabled={busy} onChange={e => update('includeUnknown', e.target.checked)}/>日期未知也列入清单（单独标注）</label></div><p className="hint">时间和关键词只筛选已读取的条目。日期缺失时会尝试获取详情；仍未知的作品默认不列入日期范围。</p><div className="creator-range-actions"><span className="hint">读取不会自动下载；清单与读取位置保存在本机</span><button className="button primary" disabled={busy || !canRead || identifying} onClick={() => load(true)}>{busy ? <LoaderCircle className="spin" size={18}/> : <Search size={18}/>}确认博主并读取作品</button></div></section>
      <section className="creator-progress"><div><span className={`badge ${creatorConfirmed && record.complete ? 'green' : 'blue'}`}>{!creatorConfirmed ? '作者待确认 · 尚不能读取作品' : busy ? '正在分页读取' : STATUS[record.status] || record.status}</span><strong>已读取 {record.scanned} 条 · 筛选后 {items.length} 条</strong>{record.skipped['unknown-date'] > 0 && <small>日期未知已排除 {record.skipped['unknown-date']} 条</small>}</div><div>{busy ? <button className="button" disabled={stopping} onClick={stop}><Square size={15}/>{stopping ? '正在停止…' : '停止读取'}</button> : canRead && !identifying && record.filters && !record.complete ? <button className="button" onClick={() => load(false, record.status === 'limited')}>继续读取{record.status === 'limited' ? ' 50 条' : ''}</button> : null}</div></section>
      {record.message && !(loginIssue && /B站限制了作品列表请求/.test(record.message)) && <div className="creator-notice unavailable"><CircleHelp size={18}/>{record.message}</div>}
      {record.recoveryAvailable && !items.length && <div className="creator-notice"><CircleHelp size={18}/><span>同一作者、同一账号范围还有上次保存的清单，可恢复查看。它是历史结果，并非本次新读取。</span><button className="button" disabled={busy || identifying} onClick={recover}>恢复上次清单</button></div>}
      {creator.platform === 'B站' && items.length > 0 && <div className="creator-notice"><CircleHelp size={18}/><span>{record.metadataMessage || '作品信息随清单读取；旧清单缺少标题、封面、日期或时长时，可单独补全，不重新下载视频。'}</span><button className="button" disabled={busy || identifying || submitting} onClick={refresh}>补全作品信息</button></div>}
      <div className="selection-toolbar"><button className="button" onClick={() => setSelected(new Set([...selected, ...visible.filter(i => i.available && !duplicate(i)).map(i => i.key)]))}>全选当前未下载</button><button className="button" onClick={() => setSelected(new Set())}>清空选择</button><label className="search"><Search size={17}/><input aria-label="搜索已读取作品" placeholder="搜索已读取的标题" value={query} onChange={e => setQuery(e.target.value)}/></label></div>
      <section className="panel creator-list">{visible.length ? visible.map(item => <article className="creator-item" key={item.key} onClick={e => { if (!item.available || submitting || e.target.closest('button, input, a, [data-media-preview-ready]')) return; setSelected(old => { const next = new Set(old); next.has(item.key) ? next.delete(item.key) : next.add(item.key); return next; }); }}><input aria-label={`选择 ${item.title}`} type="checkbox" disabled={!item.available || submitting} checked={selected.has(item.key)} onChange={() => setSelected(old => { const next = new Set(old); next.has(item.key) ? next.delete(item.key) : next.add(item.key); return next; })}/><Thumb item={item}/><div><h3>{item.title}</h3><p>{item.publishedAt ? `发布：${String(item.publishedAt).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')}` : '发布时间未知'} · {item.duration ? `${Math.floor(item.duration / 60)}:${String(Math.floor(item.duration % 60)).padStart(2, '0')}` : '时长待获取'}</p><div className="source-creative-actions"><button className="button" disabled={!item.available||submitting} onClick={()=>onTranscribe({creatorId:record.id,itemId:item.key})}>语音识别</button><button className="button" disabled={!item.available||submitting} onClick={()=>onVideo({creatorId:record.id,itemId:item.key,title:item.title})}>对标二创</button></div></div><span className={`badge ${duplicate(item) ? 'green' : 'blue'}`}>{!item.available ? '不可用' : duplicate(item) ? '已下载' : item.acquisition === 'wechat-collector' ? '微信下载' : '下载时解析'}</span></article>) : <div className="empty"><FileVideo size={32}/><h3>{!creatorConfirmed ? '作者尚未确认，暂不能读取作品' : !creator.supported ? '先连接采集服务，再读取作品' : record.scanned ? '当前范围没有匹配作品' : '等待读取作品'}</h3><p>{!creatorConfirmed ? (hasCreatorId ? '作者身份待确认，请完成连接后重新识别原链接。已有清单保留。' : '作者 ID 尚未取得，请完成连接后重新识别原链接。已有清单保留。') : !creator.supported ? '作品列表尚未读取；请按上方提示完成连接。' : '确认博主后读取作品；需要时扩大范围或选择包含日期未知条目。'}</p></div>}</section>
      <div className="selection-footer"><div><strong>已选择 {selected.size} 条</strong><p className="hint">{concurrencyLabel(state.settings.concurrency)} · 实际下载自动排队</p></div><button className="button primary" disabled={!selected.size || submitting || busy} onClick={submit}>{submitting ? <LoaderCircle className="spin" size={18}/> : <Download size={18}/>} {submitting ? `已提交 ${submitted} / ${selected.size}` : `加入下载队列 (${selected.size})`}</button></div>
    </>}
    </>}
  </>;
}
