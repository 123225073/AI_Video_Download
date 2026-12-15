import React, { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BookOpen, Check, ChevronLeft, ChevronRight, Copy, Search, X, Terminal, ExternalLink, ZoomIn } from 'lucide-react';
import { agentInstructions, findChapter, manualImage, manualSections } from './manual-sections.js';
import './manual.css';

function CopyButton({ text, label='复制', primary=false }) {
  const [status,setStatus] = useState('');
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setStatus('已复制'); }
    catch { setStatus('无法复制，请手动选择'); }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus(''),2400);
  };
  const Icon = status === '已复制' ? Check : primary ? Terminal : Copy;
  return <button className={primary ? 'manual-agent' : 'manual-copy'} onClick={copy} aria-live="polite">
    <Icon size={15} />{status || label}
  </button>;
}

function highlight(text, query) {
  if (!query) return text;
  const lower = text.toLowerCase(), parts = [];
  let start = 0, i;
  while ((i = lower.indexOf(query,start)) !== -1) {
    parts.push(text.slice(start,i),<mark key={i}>{text.slice(i,i+query.length)}</mark>);
    start = i+query.length;
  }
  return [...parts,text.slice(start)];
}

// Render the manual as React elements. Never inject raw HTML or fetch remote images.
function RichText({ blocks, context }) {
  const { images, query, navigate, zoom } = context;
  const render = tokens => <RichText blocks={tokens} context={context} />;
  return blocks.map((t,i) => {
    const content = () => t.tokens ? render(t.tokens) : highlight(t.text || t.raw || '',query);
    switch (t.type) {
      case 'space': return null;
      case 'br': return <br key={i} />;
      case 'hr': return <hr key={i} />;
      case 'heading': {
        const Heading = 'h'+t.depth;
        return <Heading key={i} id={t.slug}>{content()}</Heading>;
      }
      case 'paragraph': return <p key={i}>{content()}</p>;
      case 'strong': return <strong key={i}>{content()}</strong>;
      case 'em': return <em key={i}>{content()}</em>;
      case 'del': return <del key={i}>{content()}</del>;
      case 'codespan': return <code key={i}>{content()}</code>;
      case 'blockquote': return <blockquote key={i}>{content()}</blockquote>;
      case 'list': {
        const List = t.ordered ? 'ol' : 'ul';
        return <List key={i} start={t.ordered ? t.start : undefined}>{t.items.map((item,j)=>
          <li key={j}>{render(item.tokens)}</li>)}</List>;
      }
      case 'table': return <div className="manual-table" key={i}><table>
        <thead><tr>{t.header.map((cell,j)=><th key={j}>{render(cell.tokens)}</th>)}</tr></thead>
        <tbody>{t.rows.map((row,k)=><tr key={k}>{row.map((cell,j)=>
          <td key={j}>{render(cell.tokens)}</td>)}</tr>)}</tbody>
      </table></div>;
      case 'code': return <section className="manual-snippet" key={i}>
        <div><span>{t.lang === 'text' ? '文本' : t.lang || '示例'}</span><CopyButton text={t.text}/></div>
        <pre>{highlight(t.text,query)}</pre>
      </section>;
      case 'image': {
        const src = manualImage(images,t.href);
        return src ? <button className="manual-figure" key={i} onClick={()=>zoom({src,alt:t.text})} title="放大查看">
          <img src={src} alt={t.text} loading="lazy" onLoad={e=>e.target.classList.add("loaded")}/><span><ZoomIn size={15} />放大</span>
        </button> : <span key={i}>{t.text}</span>;
      }
      case 'link': {
        const external = t.href.startsWith('https://');
        if (!external && !t.href.startsWith('#')) return <Fragment key={i}>{content()}</Fragment>;
        return <button key={i} className="manual-link" onClick={()=>navigate(t.href)}>{content()}
          {external && <ExternalLink size={13}/>}</button>;
      }
      default: return <Fragment key={i}>{content()}</Fragment>;
    }
  });
}

export default function ManualDialog({ close }) {
  const dialog=useRef(null), reader=useRef(null), search=useRef(null), jump=useRef('');
  const [guide,setGuide]=useState(null), [error,setError]=useState('');
  const [query,setQuery]=useState(''), [current,select]=useState(0), [pic,zoom]=useState(null);
  const [attempt,retry]=useState(0);
  const chapters=guide?.chapters || [];
  const term=query.trim().toLowerCase();
  const matches=term ? chapters.filter(c=>c.search.includes(term)) : chapters;
  const active=matches.find(c=>c.index===current) || matches[0];
  const position=matches.indexOf(active);
  useLayoutEffect(()=>{
    const el=dialog.current;
    el.showModal();
    search.current.focus();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    let cancelled=false;
    window.fengsha.openHelp().then(reply=>{
      if (!reply.ok) throw Error(reply.error);
      const {text,images}=reply.value;
      const chapters=manualSections(text);
      if (!cancelled) setGuide({chapters,images,instruction:agentInstructions(chapters)});
    }).catch(()=>{if (!cancelled) setError('使用说明读取失败，请检查安装文件后重试。');});
    return ()=>{cancelled=true;};
  },[attempt]);
  useLayoutEffect(()=>{
    const el=reader.current;
    if (!el) return;
    el.scrollTop=0;
    const target=jump.current ? document.getElementById(jump.current) : term && !active?.title.toLowerCase().includes(term) ? el.querySelector('mark') : null;
    if (target && el.contains(target)) target.scrollIntoView({block:'center'});
    jump.current='';
    dialog.current.querySelector('nav [aria-current]')?.scrollIntoView({block:'nearest'});
  },[active,term]);
  function go(chapter) {
    if (!chapter) return;
    select(chapter.index);
    if (chapter===active && reader.current) reader.current.scrollTop=0;
  }
  async function navigate(href) {
    if (href.startsWith('https://')) {
      const reply=await window.fengsha.helpLink(href);
      if (!reply.ok) setError('未能打开此网站，请检查默认浏览器。');
      return;
    }
    const found=findChapter(chapters,href);
    if (!found) return;
    setQuery('');
    go(found.chapter);
    if (found.chapter===active && !term) document.getElementById(found.slug)?.scrollIntoView({block:'start'});
    else jump.current=found.slug;
  }
  function keys(e) {
    if (e.key==='Escape') {
      e.preventDefault();
      if (pic) zoom(null); else close();
    } else if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='f') {
      e.preventDefault();search.current.select();
    }
  }
  return <dialog data-media-preview="off" aria-label="使用说明" className="manual" ref={dialog} onKeyDown={keys} onCancel={e=>{e.preventDefault();close();}}>
    <header className="manual-top" inert={pic ? true : undefined}>
      <div><BookOpen size={21}/><h1>使用说明</h1></div>
      <label><Search size={17}/><input type="text" ref={search} value={query}
        placeholder="搜索操作、平台或命令" aria-label="搜索使用说明" onChange={e=>{setQuery(e.target.value);select(-1);}}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)go(matches[position+1]||matches[0]);}}/>
        {query ? <button onClick={()=>{setQuery('');search.current.focus();}} aria-label="清空搜索"><X size={15}/></button> : <kbd>Ctrl F</kbd>}
      </label>
      {guide?.instruction && <CopyButton primary text={guide.instruction} label="复制给 Agent"/>}
      <button className="manual-close" aria-label="关闭使用说明" onClick={close}><X size={19}/></button>
    </header>
    {error && <div className="manual-alert" role="alert">{error}
      <button onClick={()=>{setError('');if(!guide)retry(x=>x+1);}}>{guide?'关闭':'重试'}</button>
    </div>}
    {!guide && !error && <p role="status">正在读取使用说明…</p>}
    {guide && <div className="manual-body" inert={pic ? true : undefined}>
      <nav aria-label="使用说明目录">
        <div className="manual-count" aria-live="polite">{term?'匹配章节':'全部章节'}<span>{matches.length}</span></div>
        {matches.map(c=><button key={c.slug} aria-current={c===active?'page':undefined} onClick={()=>go(c)}>
          <span>{String(c.index+1).padStart(2,'0')}</span><span>{highlight(c.title,term)}</span>
        </button>)}
      </nav>
      {active ? <article ref={reader} tabIndex={0} aria-label="说明正文">
        <div className="manual-reading">
          <h2>{highlight(active.title,term)}</h2>
          <RichText key={active.slug} blocks={active.blocks} context={{query:term,images:guide.images,navigate,zoom}}/>
          <div className="manual-pager">
            <button disabled={position<=0} onClick={()=>go(matches[position-1])}><ChevronLeft size={16}/>上一章</button>
            <button disabled={position===matches.length-1} onClick={()=>go(matches[position+1])}>下一章<ChevronRight size={16}/></button>
          </div>
        </div>
      </article> : <div className="manual-empty"><Search size={30}/><h2>没有匹配的章节</h2>
        <p>试试“登录”“下载”或“CLI”等关键词。</p><button onClick={()=>setQuery('')}>返回全部章节</button></div>}
    </div>}
    {pic && <button className="manual-zoom" aria-label="收起图片" autoFocus onClick={()=>zoom(null)}>
      <img src={pic.src} alt={pic.alt}/><X size={24}/>
    </button>}
  </dialog>;
}
