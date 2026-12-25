import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { command } from './process-output.js';
export { command, stopProcess } from './process-output.js';
import { platformOf, validSource, cleanName, mediaKey, safeLog, classifyError } from './core.js';
import { thumbnailUrl } from './thumbnail.js';
import { wechatFeedId, wechatVideoLocator } from './wechat-creators.js';
import { sameVideoSession } from './agent-session.js';

export function videoFormat(quality) {
  if (quality === 'best') return 'bv*+ba/b';
  const limit = Number(quality);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('请选择有效的视频画质');
  // 1080p includes both 1920×1080 and 1080×1920. Prefer the short edge
  // for portrait streams before checking lower-resolution landscape options.
  // An unknown dimension never counts as proof that a stream fits.
  const width = `[width>0][width<=${limit}]`;
  const height = `[height>0][height<=${limit}]`;
  return [`[aspect_ratio<1]${width}`, height, width]
    .map(filter => `bv*${filter}+ba/b${filter}`).join('/');
}

export class Engine {
  constructor(bin, accounts, wechat) { this.bin = bin; this.accounts = accounts; this.wechat = wechat; }
  async douyinInfo(url, accountId, signal, agentSession) {
    const timeout = AbortSignal.timeout(45000);
    const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
    bounded.throwIfAborted();
    const browser = this.douyinBrowser();
    try { return await browser.videoInfo(url, accountId, bounded, agentSession?.mode === 'embedded'); }
    catch (error) {
      if (timeout.aborted && !signal?.aborted) throw new Error('network 抖音页面响应超时');
      throw error;
    }
    finally { browser.close(); }
  }
  async arguments(platform, accountId, agentSession) {
    const args = ['--ignore-config', '--no-warnings', '--no-check-formats', '--socket-timeout', '25', '--ffmpeg-location', path.join(this.bin, 'ffmpeg'), '--js-runtimes', `node:${path.join(this.bin, 'node', 'node.exe')}`];
    if (agentSession && platform === '抖音' && agentSession.state !== 'saved') throw Error('AGENT_LOGIN_REQUIRED');
    if (platform !== '视频号' && (!agentSession || agentSession.mode === 'embedded')) {
      const cookie = await this.accounts?.cookieFile(platform, accountId);
      if (!cookie && agentSession) throw Error('AGENT_LOGIN_REQUIRED');
      if (cookie) args.push('--cookies', cookie);
    }
    return args;
  }
  async parse(url, { limit = 30, signal, allowCollector = true, sourceItem, quiet = false, agentSession } = {}) {
    signal?.throwIfAborted();
    validSource(url);
    const platform = platformOf(url);
    if (agentSession?.state === 'pending') throw Error('AGENT_LOGIN_PENDING');
    if (!sameVideoSession(this.accounts, agentSession)) throw Error('AGENT_ACCOUNT_CHANGED');
    if (agentSession && agentSession.platform !== platform) throw Error('AGENT_ACCOUNT_CHANGED');
    if (agentSession && platform === '抖音' && agentSession.state !== 'saved') throw Error('AGENT_LOGIN_REQUIRED');
    const guest = agentSession?.mode === 'guest';
    const account = guest ? null : this.accounts?.active(platform);
    if (platform === '抖音' && this.douyinBrowser) {
      const data = await this.douyinInfo(url, account?.id, signal, agentSession);
      signal?.throwIfAborted();
      if (!sameVideoSession(this.accounts, agentSession)) throw Error('AGENT_ACCOUNT_CHANGED');
      if (!agentSession || agentSession.state === 'saved') this.accounts?.markVerified(platform, account?.id);
      return { url, platform, title: data.title, total: 1, complete: true, items: [this.item(data, data.webpage_url, platform)], accountId: account?.id || null };
    }
    if (platform === '视频号') {
      const source=new URL(url),collected=source.hostname==='channels.weixin.qq.com'&&source.pathname==='/web/pages/feed';
      const oid=source.searchParams.get('oid'),sourceId=wechatFeedId(oid)||oid,locator=wechatVideoLocator(url,sourceItem);
      if(collected&&(!sourceId||!/^[\w=-]{1,280}$/.test(sourceId)))throw new Error('视频号作品标识无效，请从搜索结果重新选择原作品');
      if(collected){const saved=this.wechat.collector?.cached?.(locator||{sourceId});if(saved)return {url,platform,title:saved.info.title,total:1,complete:true,items:[{...this.item(saved.info,url,platform),accountId:null,acquisition:'wechat-collector',objectNonceId:saved.objectNonceId}]};}
      if(!allowCollector&&collected)throw Object.assign(new Error('旧记录没有可下载媒体。请粘贴原视频的公开分享链接，或导入本地视频；视频处理不会打开微信页面等待。'),{code:'VIDEO_SHARE_REQUIRED'});
      if(!allowCollector&&!account?.lastSync)throw new Error('WECHAT_LOGIN_REQUIRED');
      if ((collected || !account?.lastSync) && this.wechat.collector?.config().enabled) {
        const selected=locator||(collected?{url,acquisition:'wechat-collector',sourceId,objectNonceId:wechatFeedId(source.searchParams.get('nid'))||source.searchParams.get('nid')||'',creatorId:source.searchParams.get('username')||undefined}:{url});
        const run=async()=>{const result=await this.wechat.collector.resolve(selected,signal);return {url,platform,title:result.info.title,total:1,complete:true,items:[{...this.item(result.info,url,platform),accountId:null,acquisition:'wechat-collector',objectNonceId:result.objectNonceId}]};};
        return this.wechat.connection ? this.wechat.connection.withConnection(signal,run,['detail'],{ quiet }) : run();
      }
      if(collected)throw new Error('请在设置启用视频号采集连接，搜索作品使用该连接取得原素材');
      if (!account?.lastSync) throw new Error('WECHAT_LOGIN_REQUIRED');
      const result = await this.wechat.resolve(url, account.id, signal);
      signal?.throwIfAborted();
      return { url, platform, title: result.info.title, total: 1, complete: true, items: [this.item(result.info, url, platform)] };
    }
    const args = await this.arguments(platform, account?.id, agentSession);
    signal?.throwIfAborted();
    args.push('--dump-single-json', '--skip-download', '--flat-playlist', '--playlist-end', String(limit), '--', url);
    let data, metadataOnly = false;
    try { data = JSON.parse(await command(path.join(this.bin, 'yt-dlp.exe'), args, { signal })); }
    catch (error) {
      // The metadata fallback chooses its own backend from accountId. A pinned
      // request may only use it when it resolves to the same embedded session.
      if (agentSession && (agentSession.mode !== 'embedded' || account?.loginBackend === 'external-chrome' ||
          !sameVideoSession(this.accounts, agentSession))) throw error;
      if (signal?.aborted || platform !== 'B站' || !this.bilibili || classifyError(error.message).category === 'restricted') throw error;
      data = await this.bilibili.detail(url, account?.id, signal);
      if (!data) throw error;
      data.webpage_url = url; metadataOnly = true;
      if (data.pages?.length > 1 && !new URL(url).searchParams.has('p')) data.entries = data.pages.slice(0, limit).map(page => ({ ...data, pages: undefined, webpage_url: `https://www.bilibili.com/video/${data.id}?p=${page.page}`, title: `${data.title} · ${page.part}`, duration: page.duration }));
    }
    if (!sameVideoSession(this.accounts, agentSession)) throw Error('AGENT_ACCOUNT_CHANGED');
    signal?.throwIfAborted();
    // A public extraction without session data says nothing about the login.
    if (args.includes('--cookies') && !metadataOnly) this.accounts?.markVerified(platform, account?.id, undefined, agentSession);
    const entries = data.entries ? data.entries.filter(Boolean) : [data];
    const source = new URL(url);
    let biliPages = metadataOnly ? data.pages || [] : [];
    if (platform === 'B站' && data.entries) {
      const bvid = source.pathname.match(/\/video\/(BV[\w]+)/)?.[1];
      if (bvid && !biliPages.length) try {
        const apiSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000);
        const response = await fetch(`https://api.bilibili.com/x/player/pagelist?bvid=${encodeURIComponent(bvid)}`, { signal: apiSignal, headers: { Referer: 'https://www.bilibili.com/' } });
        const metadata = await response.json(); if (metadata.code === 0 && Array.isArray(metadata.data)) biliPages = metadata.data;
      } catch { /* The main extractor result remains usable when optional labels cannot load. */ }
    }
    const items = entries.map((entry, index) => {
      let entryUrl = entry.webpage_url || entry.url;
      let part = null;
      if (platform === 'B站' && source.pathname.includes('/video/') && data.entries) {
        const u = new URL(entryUrl?.startsWith('https://') ? entryUrl : url); part = Number(u.searchParams.get('p') || entry.playlist_index || index + 1); u.searchParams.set('p', String(part)); entryUrl = u.href;
        const page = biliPages.find(p => p.page === part);
        entry = { ...entry, title: entry.title || page?.part || `第 ${part} P · ${data.title || '视频'}`, duration: entry.duration || page?.duration, uploader: entry.uploader || data.uploader, thumbnail: entry.thumbnail || data.thumbnail };
      }
      if (!entryUrl?.startsWith('http')) entryUrl = platform === 'YouTube' ? `https://www.youtube.com/watch?v=${entry.id}` : url;
      return this.item({ ...entry, channel_id: entry.channel_id || data.channel_id, uploader_id: entry.uploader_id || data.uploader_id, channel_url: entry.channel_url || data.channel_url, uploader_url: entry.uploader_url || data.uploader_url }, entryUrl, platform, data.entries ? data.title : null, part, account?.id || null);
    });
    const total = Number(biliPages.length || data.playlist_count || data.n_entries || entries.length);
    return { url, platform, title: data.title || '解析结果', total, complete: !data.entries || (Boolean(biliPages.length || data.playlist_count || data.n_entries) && total <= entries.length), items, metadataOnly, accountId: account?.id || null };
  }
  item(data, url, platform, collection = null, part = null, accountId = this.accounts?.active(platform)?.id || null) {
    const formats = (data.formats || []).filter(f => !f.has_drm && f.vcodec !== 'none');
    const image = [data.thumbnail, ...(data.thumbnails || []).map(t => t.url).reverse()].map(thumbnailUrl).find(Boolean) || '';
    const timestamp = Number(data.timestamp), date = new Date(timestamp * 1000);
    const duration = Number(data.duration);
    const item = {
      url, platform, sourceId: platform === 'B站' ? new URL(url).pathname.match(/\/video\/((?:BV|av)[\w]+)/i)?.[1] || String(data.id || url) : String(data.id || url), part: part || (platform === 'B站' ? Number(new URL(url).searchParams.get('p') || 1) : null), title: String(data.title || data.description || '待获取标题').slice(0, 180),
      author: String(data.uploader || data.channel || '未知作者'), collection, duration: Number.isFinite(duration) && duration > 0 ? duration : null,
      thumbnail: image,
      height: Math.max(0, ...formats.map(f => f.height || 0)) || null,
      available: !['private', 'premium_only', 'subscriber_only'].includes(data.availability),
      publishedAt: data.upload_date || (timestamp > 0 && timestamp < 253402300800 && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10).replaceAll('-', '') : null),
      creatorId: String(data.channel_id || data.uploader_id || ''), creatorUrl: data.channel_url || data.uploader_url || null, creatorAvatar: data.uploader_avatar || '',
      accountId
    };
    item.key = mediaKey(item); return item;
  }
  async probe(file, signal, fields, options = []) {
    let partial = false;
    try {
      const output = await command(path.join(this.bin, 'ffmpeg', 'ffprobe.exe'), ['-v', 'error', ...options, '-show_entries', fields, '-of', 'json', file], {
        signal, onLine: line => { if (/partial file/i.test(line)) partial = true; }
      });
      if (partial) throw new Error('partial file');
      return JSON.parse(output);
    } catch (error) {
      // Missing components, cancellations and timeouts do not prove a file is bad.
      if (signal?.aborted || error.code || /timed out|permission denied/i.test(error.message)) throw error;
      throw new Error('INVALID_MEDIA ffprobe 无法读取视频');
    }
  }
  async verifyTail(file, signal, stat, video, seek) {
    const select = ['-select_streams', String(video.index), '-count_packets'];
    const frames = Number(video.nb_frames);
    const canCount = stat.size <= 32 * 1024 * 1024 && Number.isSafeInteger(frames) && frames > 0;
    // A seek can occasionally return an empty stream with no ffprobe error.
    // Confirm it on the unchanged file, never retry explicit corruption.
    for (const wait of [0, 180, 500]) {
      if (wait) await delay(wait, undefined, { signal });
      const full = wait > 0 && canCount;
      const args = full ? select : [...select, '-read_intervals', `${seek.toFixed(6)}%`];
      const result = await this.probe(file, signal, 'stream=nb_read_packets', args);
      signal?.throwIfAborted();
      const current = fs.statSync(file, { throwIfNoEntry: false });
      if (!current?.isFile() || current.size !== stat.size || current.mtimeMs !== stat.mtimeMs || current.ino !== stat.ino) {
        throw new Error('INVALID_MEDIA 校验期间视频文件发生变化');
      }
      const packets = Number(result?.streams?.[0]?.nb_read_packets);
      if (!Number.isSafeInteger(packets) || packets <= 0) continue;
      if (full && packets !== frames) throw new Error('INVALID_MEDIA 视频数据包数量与文件头不符');
      return;
    }
    throw new Error('INVALID_MEDIA 缺少视频尾部数据');
  }
  async verify(file, signal, expectAudio = false) {
    signal?.throwIfAborted();
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) throw new Error('INVALID_MEDIA 文件为空或已丢失');
    const fields = 'stream=index,codec_name,codec_type,width,height,start_time,duration,nb_frames:stream_disposition=attached_pic:format=format_name,duration';
    const info = await this.probe(file, signal, fields);
    const streams = Array.isArray(info?.streams) ? info.streams : [];
    const video = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic && s.width > 0 && s.height > 0);
    if (!video) throw new Error('INVALID_MEDIA 未找到有效视频轨道');
    if (expectAudio && !streams.some(s => s.codec_type === 'audio' && s.codec_name)) throw new Error('INVALID_MEDIA 合并结果缺少原音轨');
    // A fast-start MP4 can advertise its full length and both tracks even
    // when half the file is missing. Probe packets from the last keyframe,
    // using the video track's own end rather than a longer audio track.
    const duration = Number(video.duration);
    const seek = Number(video.start_time || 0) + duration - Math.min(1, duration / 3);
    if (info.format?.format_name?.split(',').includes('mp4') && duration > 0 && Number.isFinite(seek) && seek > 0) {
      await this.verifyTail(file, signal, stat, video, seek);
    }
    return { size: stat.size, duration: Number(info.format?.duration) || 0, height: video.height };
  }
  async download(task, directory, signal, progress) {
    fs.mkdirSync(directory, { recursive: true });
    if (task.item.platform === '视频号') {
      const run=()=>this.wechat.download(task,directory,signal,progress,this);
      if(task.options?.allowCollector===false){if(task.item.acquisition==='wechat-collector'&&!this.wechat.collector?.cached?.(task.item))throw Object.assign(new Error('已保存媒体地址不可用，请补充公开分享链接或本地视频'),{code:'VIDEO_SHARE_REQUIRED'});return run();}
      const collected=task.item.acquisition==='wechat-collector',cached=collected&&this.wechat.collector?.cached?.(task.item);
      if(collected&&this.wechat.connection&&!cached)return this.wechat.connection.withConnection(signal,run,['detail'],{quiet: task.quietDownload === true});
      try{return await run();}catch(error){
        if(!cached||error.message!=='WECHAT_MEDIA_UNAVAILABLE'||!this.wechat.connection)throw error;
        signal?.throwIfAborted();this.wechat.collector.invalidate(task.item);
        progress({status:'downloading',message:'已保存的视频地址已失效，正在从微信重新获取'});
        return this.wechat.connection.withConnection(signal,run,['detail'],{quiet: task.quietDownload === true});
      }
    }
    const args = await this.arguments(task.item.platform, task.item.accountId, task.agentSession);
    if (!sameVideoSession(this.accounts, task.agentSession)) throw Error('AGENT_ACCOUNT_CHANGED');
    const format = videoFormat(task.options.quality);
    const filename = `${task.item.key.slice(0, 12)}${task.options.force ? `-${(task.fileId || task.id).slice(0, 8)}` : ''}-${task.options.quality}-${cleanName(task.item.title)}`;
    // The destination and title are literals, even when they contain yt-dlp's "%" syntax.
    const template = path.join(directory, filename).replaceAll('%', '%%') + '.%(ext)s';
    args.push('--no-playlist', '--no-overwrites', '--continue', '--retries', '1', '--fragment-retries', '1', '--abort-on-unavailable-fragments', '--newline', '--progress', '--no-simulate', '--format', format, '--merge-output-format', 'mp4/mkv', '--output', template, '--progress-template', 'download:__FENGSHA_PROGRESS__:%(progress)j', '--print', 'before_dl:__FENGSHA_AUDIO__:%(acodec)j', '--print', 'after_move:__FENGSHA_FILE__:%(filepath)j');
    if (task.item.platform === 'B站' && task.item.part) args.push('--playlist-items', String(task.item.part));
    let input, finalFile = null, expectAudio = false;
    if (task.item.platform === '抖音' && this.douyinBrowser) {
      const data = await this.douyinInfo(task.item.url, task.item.accountId, signal, task.agentSession);
      if (!sameVideoSession(this.accounts, task.agentSession)) throw Error('AGENT_ACCOUNT_CHANGED');
      if (data.id !== task.item.sourceId || task.item.creatorId && data.channel_id !== task.item.creatorId) throw new Error('原视频或作者身份发生变化，已停止下载，请重新识别');
      // Signed media URLs belong to this transfer only. Use yt-dlp's stdin
      // protocol instead of persisting the URLs or putting them on the command line.
      input = JSON.stringify(data);
      args.push('--load-info-json', '-');
    } else args.push('--', task.item.url);
    await command(path.join(this.bin, 'yt-dlp.exe'), args, { signal, input, timeout: 60 * 60 * 1000, collectOutput: false, onLine: line => {
      if (line.startsWith('__FENGSHA_PROGRESS__:')) {
        try { const p = JSON.parse(line.slice(21)); progress({ status: p.status === 'finished' ? 'processing' : 'downloading', bytes: p.downloaded_bytes || 0, total: p.total_bytes || p.total_bytes_estimate || null, speed: p.speed || null, eta: p.eta || null }); } catch { /* Non-numeric progress remains indeterminate. */ }
      } else if (line.startsWith('__FENGSHA_AUDIO__:')) {
        try { const codec = JSON.parse(line.slice('__FENGSHA_AUDIO__:'.length)); expectAudio = !!codec && !/^(?:none|na|unknown)$/i.test(codec); } catch { /* No audio metadata for some direct files. */ }
      } else if (line.startsWith('__FENGSHA_FILE__:')) {
        try { finalFile = JSON.parse(line.slice(17)); } catch { /* A missing final path is treated as failure. */ }
      } else if (/Merging|PostProcess/i.test(line)) progress({ status: 'processing' });
    } });
    if (!finalFile) throw new Error('下载结束但未获得完整文件路径');
    const relative = path.relative(directory, finalFile);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('下载文件路径异常');
    progress({ status: 'processing' });
    return { filePath: finalFile, ...(await this.verify(finalFile, signal, expectAudio)) };
  }
  async environment() {
    const components = [['下载引擎', path.join(this.bin, 'yt-dlp.exe'), ['--version']], ['音视频合并工具', path.join(this.bin, 'ffmpeg', 'ffmpeg.exe'), ['-version']], ['媒体校验工具', path.join(this.bin, 'ffmpeg', 'ffprobe.exe'), ['-version']], ['YouTube JS运行环境', path.join(this.bin, 'node', 'node.exe'), ['--version']]];
    return Promise.all(components.map(async ([name, binary, args]) => { try { const output = await command(binary, args, { timeout: 15000 }); return { name, ok: true, version: output.split(/\r?\n/)[0].slice(0, 100) }; } catch (error) { return { name, ok: false, version: safeLog(error.message) }; } }));
  }
}
