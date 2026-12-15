import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {operations, operationArgs} from '../cli/operations.mjs';
import {articleView, archiveResult, assertArticleRecord, exportArticle} from './cli-articles.js';

// Keep private transport metadata out of Agent responses as well as error logs.
function publicResult(value) {
  return JSON.parse(JSON.stringify(value ?? null, (key, v) => {
    if (/^(?:cookie[s]?|cookieFile|headers|authorization|token|accessToken|apiKey|decodeKey|socketURL|webSocketDebuggerUrl|signedUrl|playUrl|downloadUrl|sessionKey|clientPending|overflow|pendingComments|internalSession|agentSession|all|mediaUrl|mediaURL|playbackUrl|objectNonceId|signedMediaUrl)$/i.test(key)) return undefined;
    if (typeof v === 'string' && /^https?:\/\//i.test(v)) {
      try {
        const url = new URL(v);
        for (const name of [...url.searchParams.keys()]) {
          if (/token|ticket|pass_ticket|signature|^key$|authkey|auth_key|^uin$/i.test(name)) url.searchParams.delete(name);
        }
        return url.href;
      } catch {}
    }
    return v;
  }));
}

export function desktopDispatcher({handlers, articleCenter, transcriptions, contentStudio, contentPublisher,
  store, ai, voice, voiceIdle, collectorConnection, engine, mediaById, changed}) {
  function checkedArticle(id) {
    const center = articleCenter();
    assertArticleRecord(center,id);
    return center;
  }
  const custom = {
    'articles-list': () => ({...articleView(articleCenter().view()),partial:false}),
    'articles-get': id => {
      const a = articleCenter().get(id);
      return {...archiveResult(articleCenter(),id), author:a.author, publishedAt:a.publishedAt, text:a.text};
    },
    'articles-path': (id,output) => archiveResult(articleCenter(),id,output),
    'articles-export': (url,output) => exportArticle(articleCenter(),url,output),
    'articles-start': async request => articleView(await articleCenter().start(request)),
    'articles-identify-author': async request => articleView(await articleCenter().identifyAuthor(request)),
    'articles-collect': async (id,ids) => articleView(await checkedArticle(id).collect(ids),ids),
    'articles-more': async id => articleView(await checkedArticle(id).more()),
    'articles-cancel': id => checkedArticle(id).cancel(),
    'content-assets-add': (id,files) => contentStudio.add(id,files),
    'content-export': id => contentStudio.export(id),
    'content-video-preview': id => {
      const d = contentStudio.get(id);
      if (!d.videoCurrent || !fs.existsSync(d.videoFile)) throw Error('尚无与当前稿件对应的视频');
      return {file:d.videoFile};
    },
    'comments-export': id => handlers.get('comments-export')(id,false),
    'voice-config': () => voice.config(),
    'voice-clone': (file,speaker,text) => {voiceIdle();return voice.clone(file,speaker,text);},
    'voice-preview': async text => {
      voiceIdle();
      const file = path.join(voice.directory,'preview-'+randomUUID()+'.mp3');
      await voice.synthesize(text,file);
      return {file};
    },
    'transcription-choose': file => transcriptions.choose(file),
    'transcription-list': () => transcriptions.list(),
    'transcription-folders': () => transcriptions.folders(),
    'transcription-source': id => {
      const t = transcriptions.get(id);
      return {file:t.sourceFile || t.source.file, url:t.source.url};
    },
    'transcription-export': (id,format,output,language,variant) => {
      const text = transcriptions.exportText(id,format,language,variant);
      const ext = format.split('-').at(-1);
      if (path.extname(output).toLowerCase() !== '.'+ext) throw Error('输出文件扩展名应为 .'+ext);
      fs.writeFileSync(output,text,{flag:'wx',encoding:'utf8'});
      // Verify in the application that wrote the file. A separate automation
      // process may have different read permissions on managed Windows PCs.
      try {
        const bytes = fs.readFileSync(output);
        if (!bytes.equals(Buffer.from(text,'utf8'))) throw Error('导出后文件内容已改变，请核查输出目录');
        return {file:output, verified:true, size:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex')};
      } catch (error) {
        if (!['EPERM','EACCES','EBUSY'].includes(error.code)) throw error;
        return {file:output,verified:false,partial:true,message:'文件已写入，但无法回读验证，请检查本机目录权限，不要重复导出'};
      }
    },
    'settings-get': () => store.settings(),
    'settings-save': value => handlers.get('settings')({...store.settings(),...value}),
    'ai-config': () => ai.all(),
    'collector-connection-status': () => {
      const {phase,label,activeTasks,allowed,bundled} = collectorConnection.status();
      return {phase,label,activeTasks,allowed,bundled};
    },
    'media-tags': (id,tags) => handlers.get('tags')(id,tags),
    'media-relocate': async (id,filePath) => {
      const media = mediaById(id);
      const info = await engine.verify(filePath);
      store.put('media',id,{...media,filePath,...info});store.flush();changed();
      return {id,filePath};
    }
  };
  for (const op of ['content-publish-fill','content-publish-submit']) {
    custom[op] = (id,accountId) => {
      const target = contentPublisher.prepared;
      if (!target || target.draftId !== id || target.accountId !== accountId) throw Error('当前发布窗口与指定稿件或账号不符');
      return handlers.get(op)();
    };
  }
  for (const name of Object.keys(operations)) {
    if (!Object.hasOwn(custom,name) && !handlers.has(name)) throw Error('CLI 操作未注册 '+name);
  }
  return async (name,input) => {
    const args = operationArgs(name,input);
    const result = publicResult(await (custom[name] || handlers.get(name))(...args));
    return result && typeof result === 'object' && !Array.isArray(result) ? result : {value:result};
  };
}
