import React, { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, LoaderCircle, RefreshCw, Square } from 'lucide-react';
import './CollectorConnectionPrompt.css';

function formatClock(ts) {
  try { return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }); }
  catch { return ''; }
}

export default function CollectorConnectionPrompt({ connection, perform, onStop, onExit, stopping = false, onUseCollected, collectedLabel, collectedUnavailable, error }) {
  const titleId = useId(), dialog = useRef(null), checking = useRef(false), mounted = useRef(false);
  const [detecting, setDetecting] = useState(false), [message, setMessage] = useState('');
  const [probe, setProbe] = useState(null), [probeCount, setProbeCount] = useState(0);
  const action = useRef(null), [acting, setActing] = useState(null);
  const [now, setNow] = useState(Date.now);
  const deadline = Number(connection.waitingUntil);
  const hasDeadline = Number.isFinite(deadline) && deadline > 0;
  const remaining = hasDeadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
  useEffect(() => {
    setProbe(null); setMessage('');
  }, [connection.liteAppCacheStatus, connection.pageDetection, connection.pageConnected, deadline]);
  useEffect(() => {
    if (!hasDeadline) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [deadline, hasDeadline]);
  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement;
    dialog.current?.querySelector('button')?.focus();
    return () => { mounted.current = false; if (previous?.isConnected) previous.focus(); };
  }, []);
  async function performAction(kind, fn) {
    if (action.current || checking.current || stopping) return;
    action.current = kind; setActing(kind); setMessage('');
    try { await fn(); }
    catch (error) { if (mounted.current) setMessage(error.message); }
    finally { action.current = null; if (mounted.current) setActing(null); }
  }
  // Cancelling a pending check must not depend on the check finishing first.
  const stopRequested=useRef(false);
  async function cancelWait() {
    if(stopping||stopRequested.current)return;
    stopRequested.current=true;
    try { await onStop(); }
    catch(error){ if(mounted.current)setMessage(error.message); }
    finally { stopRequested.current=false; }
  }
  async function openPage() {
    try {
      setMessage('正在向电脑微信发送打开请求…');
      await perform('collectorOpenPage');
      if (mounted.current) setMessage('已发送微信打开请求。若未出现视频号窗口，请手动从微信“发现”进入“视频号”。接入后任务会自动继续。');
    }
    catch (error) { if (mounted.current) setMessage(error.message); }
  }
  async function detect() {
    if (checking.current || action.current || stopping) return;
    checking.current = true; setDetecting(true);
    const nextCount = probeCount + 1;
    setMessage(`正在执行第 ${nextCount} 次实时连接检测，原任务保持等待…`);
    const startedAt = Date.now();
    try {
      const status = await perform('collectorStatus');
      const elapsed = Date.now() - startedAt;
      if (elapsed < 180) await new Promise(resolve => setTimeout(resolve, 180 - elapsed));
      if (!mounted.current) return;
      const clock = formatClock(status?.checkedAt || Date.now());
      setProbeCount(nextCount);
      setProbe(status || null);
      if (status?.connected) {
        setMessage(`${clock}（第 ${nextCount} 次检测）：已检测到视频号页面连接${status.adapterReady ? '且接口就绪' : ''}，原任务会在所需接口就绪后自动继续。`);
      } else if (status?.ready === false) {
        setMessage(`${clock}（第 ${nextCount} 次检测）：尚未检测到本机采集服务响应；请稍候再试，或停止后重新发起读取。`);
      } else if (status && 'proxyListening' in status && !status.proxyListening) {
        setMessage(`${clock}（第 ${nextCount} 次检测）：采集服务在线，但微信代理分流通道尚未就绪，尚未检测到视频号页面连接；请稍候或停止后重试。`);
      } else if (connection.pageDetection==='liteapp') {
        setMessage(clock+' 已检测到新版视频号页面，仍在等待完整采集。可停止并返回博主清单。');
      } else if (status?.liteAppCacheStatus === 'releasing') {
        setMessage(`${clock} 微信已退出，正在等待网页缓存释放。文件仍被占用时不会移动。`);
      } else if (status?.liteAppCacheStatus === 'cleaned') {
        setMessage(`${clock} 原网页缓存已备份。请重开电脑微信并进入视频号，当前任务仍在等待。`);
      } else {
        setMessage(`${clock}（第 ${nextCount} 次检测）仍未收到视频号页面连接。请保持此窗口，重新进入微信视频号或在独立窗口刷新。`);
      }
    } catch (error) { if (mounted.current) setMessage(error.message); }
    finally { checking.current = false; if (mounted.current) setDetecting(false); }
  }
  function keepFocus(event) {
    if (event.key === 'Escape') { event.preventDefault(); void cancelWait(); return; }
    if (event.key !== 'Tab') return;
    const buttons = [...dialog.current.querySelectorAll('button:not(:disabled)')];
    const first = buttons[0], last = buttons.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
  const serviceOk = probe ? probe.ready !== false : true;
  const proxyOk = probe && 'proxyListening' in probe ? Boolean(probe.proxyListening) : true;
  const pageOk = Boolean(probe?.connected ?? connection.pageConnected);
  const liteCache = !pageOk && (connection?.liteAppCacheStatus || probe?.liteAppCacheStatus);
  const litePage = !pageOk && connection.pageDetection==='liteapp';
  return <div className="collector-prompt-backdrop">
    <section ref={dialog} className="collector-prompt-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={keepFocus}>
      <div className="collector-prompt-head">
        <h2 id={titleId}>正在自动连接微信视频号</h2>
        {hasDeadline && <span className={`collector-prompt-timer ${remaining === 0 ? 'expired' : ''}`}>{remaining > 0 ? `剩余等待 ${remaining} 秒` : '已超时'}</span>}
      </div>
      <div className="collector-prompt-checks" aria-label="连接实时状态">
        <span className={`collector-check-pill ${serviceOk ? 'ok' : 'warn'}`}><i/>采集服务：{serviceOk ? '已就绪' : '未响应'}</span>
        <span className={`collector-check-pill ${proxyOk ? 'ok' : 'warn'}`}><i/>分流通道：{proxyOk ? '已开启' : '未监听'}</span>
        <span className={`collector-check-pill ${pageOk ? 'ok' : 'pending'}`}><i/>微信页面：{pageOk ? '已连接' : litePage ? '已识别新版页面' : '等待重载'}</span>
        {liteCache === 'releasing' && <span className="collector-check-pill pending"><i/>等待缓存释放</span>}
        {liteCache === 'cleaned' && <span className="collector-check-pill ok"><i/>网页缓存已备份</span>}
        {liteCache === 'unavailable' && <span className="collector-check-pill pending"><i/>原缓存已保留</span>}
      </div>
      <p className="collector-prompt-lead">{connection.label || '原任务正在等待微信视频号连接。'}</p>
      {hasDeadline && remaining === 0 && <p className="collector-prompt-timeout">等待已超时，正在等待后台返回原因；已有结果保留。</p>}
      {litePage?<p className="collector-prompt-status">微信可以正常播放，但完整采集需要单独连接。要先查看作品，可停止等待，在微信打开目标博主的主页，再回到风沙。</p>:<ol>
        <li><strong>打开微信官方视频号窗口。</strong>单条分享链接可通过网页登录识别，读取博主作品还需要电脑微信的视频号页面。</li>
        <li><strong>如果已经打开，</strong>请关闭视频号页面后重新进入。微信 4.2 可切换到“朋友圈”再点回“视频号”，独立窗口可在右上角菜单选择“刷新”。</li>
        {liteCache === 'in-use' && <li><strong>重新进入仍无响应时，</strong>请先保存微信中的工作，保持此窗口打开，再从托盘退出微信。当前网页缓存解除占用后将移至备份。看到“网页缓存已备份”再重开微信。</li>}
      </ol>}
      <p className={`collector-prompt-status ${probeCount > 0 ? 'checked' : ''}`} role="status" aria-live="polite">{message || error || '等待期间已有结果保留；无需关闭代理软件或反复登录。'}</p>
      {collectedUnavailable && <p>{collectedUnavailable}</p>}
      <div className="collector-prompt-actions">
        <button className="button primary" disabled={!!acting || detecting || stopping} onClick={()=>performAction('open',openPage)}><ExternalLink size={16}/>打开微信视频号</button>
        <button className="button" disabled={!!acting || detecting || stopping} onClick={detect}>{detecting ? <LoaderCircle className="spin" size={16}/> : <RefreshCw size={15}/>}{detecting ? '正在检测…' : '立即检测'}</button>
        {onUseCollected && <button className="button primary" disabled={!!acting || detecting || stopping} onClick={()=>performAction('use',onUseCollected)}>{acting==='use'?'正在使用已有内容…':collectedLabel||'直接使用已采集内容'}</button>}
        {onExit&&<button className="button" onClick={onExit}>退出程序</button>}
        <button className="button" disabled={stopping||acting==='use'} onClick={cancelWait}><Square size={16}/>{stopping ? '正在停止…' : '停止并保留已有结果'}</button>
      </div>
      <small>接入后自动继续，按原链接确认作者。等待超时会保留已读取清单，可重新识别或继续读取。</small>
    </section>
  </div>;
}
