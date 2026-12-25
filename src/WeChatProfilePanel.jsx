import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, RefreshCw, Search, Square } from 'lucide-react';
import { enqueueInChunks } from './batch.js';
import { normalizeProfile } from '../electron/wechat-profile-state.js';
import { profileMedia } from './wechatProfileMedia.js';
import './WeChatProfilePanel.css';

const clock = seconds => [Math.floor(seconds/60), seconds%60].map(n=>String(n).padStart(2,'0')).join(':');

export default function WeChatProfilePanel({record,busy,submitting,setSubmitting,read,stop,settings,perform,notify,done,media,safe}) {
  const {creator,viewNote}=record;
  const view=useMemo(()=>normalizeProfile(record.wechatView),[record.wechatView]);
  const [query,setQuery]=useState(''),[selected,setSelected]=useState(new Set()),[shares,setShares]=useState('');
  const [onlyLinks,setOnlyLinks]=useState(false);
  const local=useMemo(()=>profileMedia(view,creator.accountId,media),[view,creator.accountId,media]);
  const links=new Map(view.links.map((item,i)=>[view.positions[i],item]));
  const downloadable=view.positions.filter(index=>!local.has(index)).length;
  const rows=view.cards.map((card,index)=>({...card,index,link:local.has(index)?null:links.get(index),saved:local.get(index)}))
    .filter(c=>(!onlyLinks||!downloadable||c.link)&&c.title.toLowerCase().includes(query.trim().toLowerCase()));
  const visibleLinks=rows.map(c=>c.link).filter(Boolean);
  const chosen=visibleLinks.filter(link=>selected.has(link.key));
  const allChosen=chosen.length>0&&chosen.length===visibleLinks.length;
  const locked=busy||submitting, candidate=view.status==='candidate';
  const toggle=key=>setSelected(previous=>{const next=new Set(previous);if(next.has(key))next.delete(key);else next.add(key);return next;});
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
      const result=await enqueueInChunks(perform,chosen,{});
      notify('已加入 '+result.added.length+' 条，跳过 '+result.skipped.length+' 条'+(result.error?'，'+result.error:''),!!result.error);
      if(result.added.length&&!result.error)done();
    }finally{setSubmitting(false);}
  }
  return <section className="panel wx-public" aria-label="微信主页作品">
    <div className="wx-public-head">
      <div><h2>微信主页作品 {view.cards.length>0&&<small>已读取 {view.cards.length} 条 · 可勾选 {downloadable} 条{local.size>0&&<> · 本地已有 {local.size} 条</>}</small>}</h2>
        <p>{creator.reason}</p></div>
      <div className="ai-actions">
        {busy?<button className="button" onClick={stop}><Square size={15}/>停止读取</button>:<>
          <button className="button primary" disabled={locked} onClick={()=>read({})}><RefreshCw size={15}/>{view.cards.length?'更新清单':'读取微信主页'}</button>
          {view.cards.length>0&&view.cards.length<500&&<button className="button" disabled={locked} onClick={()=>read({more:true})}>读取更多</button>}
          {candidate&&<button className="button" disabled={locked} onClick={()=>read({select:true})}>查看此主页的 {view.count} 条作品</button>}
          <button className="button" disabled={locked} onClick={()=>read({connect:true})}>尝试完整采集</button>
        </>}
      </div>
    </div>
    {viewNote&&<p role="status">{viewNote}</p>}
    {!view.cards.length?<div className="wx-public-guide">
      <p>在微信的「搜一搜」里找「{creator.name}」，点进博主头像，直到能看到作品网格。返回风沙会自动检查。</p>
      {record.wechatSeed?.title&&<p>原视频「{record.wechatSeed.title}」</p>}
      <button className="text-button" onClick={settings}>视频号连接设置</button>
    </div>:<>
      <p className="wx-public-tip">「读取更多」会向下滚动微信中的这个作者主页。仅带有分享链接的作品可以加入下载。{local.size>0&&'点「本地已有」定位文件。'}</p>
      <div className="wx-public-bar">
        <label><Search size={16}/><input type="search" placeholder="筛选作品标题" aria-label="筛选微信作品" value={query} onChange={e=>setQuery(e.target.value)}/></label>
        {downloadable>0&&<button className="button" aria-pressed={onlyLinks} onClick={()=>setOnlyLinks(!onlyLinks)}>{onlyLinks?'显示全部作品':'只看可勾选'}</button>}
        <button className="button" disabled={!rows.length} onClick={copyList}><Copy size={15}/>复制清单</button>
        <button className="button" disabled={locked||!visibleLinks.length} onClick={()=>setSelected(new Set(allChosen?[]:visibleLinks.map(item=>item.key)))}>{allChosen?'取消选择':'全选可下载作品'}</button>
        <button className="button primary" disabled={locked||!chosen.length} onClick={submit}><Download size={16}/>加入下载（{chosen.length}）</button>
      </div>
      <details className="wx-public-shares">
        <summary>补充分享链接</summary>
        <p>粘贴最多 30 条微信视频号分享链接。软件会核对作者和作品标题，跳过重复或无法唯一匹配的作品。</p>
        <textarea aria-label="补充视频号链接" rows={3} value={shares} disabled={locked} onChange={e=>setShares(e.target.value)} placeholder="https://weixin.qq.com/sph/…"/>
        <button className="button" disabled={locked||!shares.trim()} onClick={async()=>{if(await read({shares}))setShares('');}}><Check size={15}/>识别并匹配</button>
      </details>
      <div className="wx-public-list">
        {rows.map(({title,duration,pinned,index,link,saved})=>{
          const Row=link?'label':'div';
          return <Row className={'wx-public-row'+(link?' linked':'')} key={index}>
          {link?<input type="checkbox" aria-label={'选择 '+title} disabled={locked} checked={selected.has(link.key)} onChange={()=>toggle(link.key)}/>:<span className="wx-public-index">{index+1}</span>}
          <span>{pinned&&<small>置顶</small>}{title||'未填写标题'}</span>
          <time>{clock(duration)}</time>
          {saved?<button className="text-button" aria-label={'定位本地视频 '+title} title="在文件夹中显示" onClick={()=>safe('locateFile',saved.id)}>本地已有</button>:
            <span className={link?'badge green':'wx-public-meta'}>{link?(index===view.original?'原分享':'已匹配'):'仅预览'}</span>}
        </Row>;})}
        {!rows.length&&<p>没有匹配的作品，请调整关键词。</p>}
      </div>
    </>}
  </section>;
}
