import fs from 'node:fs';
import path from 'node:path';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {command} from './process-output.js';

function mediaURL(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || u.port ||
      !/(^|\.)(?:weixin\.qq\.com|video\.qq\.com|gtimg\.com|tc\.qq\.com|qpic\.cn|weixinbridge\.com)$/.test(u.hostname)) {
    throw Error('媒体地址不属于微信媒体服务');
  }
  return u.href;
}

export async function downloadArticleMedia(webSession, bin, entry, target, signal) {
  const timed = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
  const response = await webSession.fetch(mediaURL(entry.source), {
    signal: timed, redirect:'error', headers:{Referer:'https://mp.weixin.qq.com/'}
  });
  const limit = 512 * 1024 * 1024;
  if (response.status !== 200 || Number(response.headers.get('content-length')) > limit || !response.body) {
    await response.body?.cancel();
    throw Error('未取得完整媒体文件或媒体超过 512 MB');
  }
  const temporary = target + '.part';
  let bytes = 0;
  const meter = new Transform({transform(chunk, encoding, done) {
    bytes += chunk.length;
    done(bytes > limit ? Error('媒体超过 512 MB') : null, chunk);
  }});
  try {
    await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(temporary, {flags:'wx'}), {signal:timed});
    const info = JSON.parse(await command(path.join(bin, 'ffmpeg', 'ffprobe.exe'),
      ['-v','error','-protocol_whitelist','file','-format_whitelist','mov,matroska,webm,mp3','-show_format','-show_streams','-of','json',temporary], {signal:timed}));
    const formats = (info.format?.format_name || '').split(',');
    const audio = entry.label === '音频';
    const stream = info.streams?.find(s => s.codec_type === (audio ? 'audio' : 'video') && !s.disposition?.attached_pic);
    if (!stream || !(Number(info.format.duration) > 0)) throw Error('媒体内容或时长校验失败');
    const ext = formats.includes('mov') ? (audio ? 'm4a' : 'mp4') : formats.includes('mp3') ? 'mp3' : 'webm';
    timed.throwIfAborted();
    fs.renameSync(temporary, target + '.' + ext);
    return ext;
  } finally {
    fs.rmSync(temporary, {force:true});
  }
}
