import path from 'node:path';
import fs from 'node:fs';
import nodeNet from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, dialog, shell, clipboard, protocol, net, safeStorage, session } from 'electron';
import { Store } from './store.js';
import { Engine } from './engine.js';
import { Queue, reusableMediaSize } from './queue.js';
import { AccountManager } from './accounts.js';
import {ExternalBrowser} from './external-browser.js';
import {ManagedBrowser} from './managed-browser.js';
import { WeChat } from './wechat.js';
import { Creators } from './creators.js';
import { CreatorBrowser } from './creator-browser.js';
import { concurrencySetting } from './scheduler.js';
import { linksFromText, platformOf, classifyError, safeLog } from './core.js';
import { AIService } from './ai.js';
import { Transcriptions, transcriptionUrl } from './transcription.js';
import { createMediaProtocolHandler } from './transcript-media.js';
import { WeChatCreators } from './wechat-creators.js';
import {openWeChatChannels} from './wechat-page.js';
import {WeChatWindowHelper} from './wechat-window-helper.js';
import {prepareLiteAppSdkCache} from './wechat-liteapp-cache.js';
import { CollectorConnection } from './collector-connection.js';
import { desktopDispatcher } from './desktop-cli.js';
import { createAgentHandler, startAgentServer } from './agent.js';
import { Bilibili } from './bilibili.js';
import { bilibiliRequest } from './bilibili-request.js';
import { UserSearch } from './user-search.js';
import { UserSearchBrowser } from './user-search-browser.js';
import { ContentSearch } from './content-search.js';
import { ContentBrowser } from './content-browser.js';
import {ArticleReader} from './article-reader.js';
import {WeChatArticleHelper} from './wechat-article-helper.js';
import {Articles} from './articles.js';
let articles,articleStore,articleError;
function articleCenter(){if(!articles)throw Error(articleError||'文章中心尚未就绪');return articles;}
import { ContentStudio } from './content-studio.js';
import {VideoWorkflow} from './video-workflow.js';
import {SourceWindows} from './source-window.js';
import {storagePaths, prepareDataDirectory} from '../cli/storage-paths.mjs';
let sourceWindows;
import { ContentPublisher } from './content-publisher.js';
import {CommentWorkflow} from './comment-workflow.js';
import {ContactMessages} from './contact-messages.js';
import {VoiceService} from './voice.js';
let contentSearch,contentStudio,contentPublisher,comments,contacts,voice;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Keep mutable data outside the program directory so future installer updates cannot remove it.
const testMode = process.env.FENGSHA_TEST_MODE === '1' && !app.isPackaged;
const background = process.argv.includes('--agent-background');
const dataArg = process.argv.indexOf('--agent-data-dir');
if (testMode) console.error('FENGSHA_BOOT: module');
const storage = storagePaths({packaged:app.isPackaged, executable:app.getPath('exe'), sourceRoot:root, videosDirectory:app.getPath('videos'),
  dataDirectory:dataArg >= 0 && process.argv[dataArg + 1] ? path.resolve(process.argv[dataArg + 1]) : testMode && process.env.FENGSHA_TEST_DATA ? path.resolve(process.env.FENGSHA_TEST_DATA) : undefined});
app.setPath('userData', prepareDataDirectory(storage.dataDirectory));
protocol.registerSchemesAsPrivileged([{ scheme: 'fengsha-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]);
let videoWorkflow;
let win, store, queue, accounts, engine, creators, userSearch, ai, transcriptions, wechatCreators, collectorConnection, environment = [], parseProgress = null, closing = false, quitting = false;
let agentServer, agentIdleTimer;
const snapshot = () => ({ articles:articles?.view()||{unavailable:articleError}, videoTasks:videoWorkflow?.list()||[], version: app.getVersion(), settings: store.settings(), tasks: queue.tasks(), media: queue.media().map(m => ({ ...m, exists: reusableMediaSize(m) > 0 })), accounts: accounts.list(), environment, parseProgress, creatorProgress: creators?.progress(), scheduler: queue.scheduler(), ai: ai?.all(), voice:voice?.config(), transcriptions: transcriptions?.list() || [], transcriptionFolders: transcriptions?.folders() || [], speechEnvironment: transcriptions?.environment(), collector: wechatCreators?.config(), collectorConnection:collectorConnection?.status(), contentSearch:contentSearch?.view(),commentCollection:comments?.view(),contactBatch:contacts?.viewBatch(), studioProgress:contentStudio?.progress(),contentDraft:contentStudio?.job?.draftId?contentStudio.get(contentStudio.job.draftId):null,sourceNotice:sourceWindows?.notice, contentProgress:voice?.active?{kind:"voice",message:"正在处理豆包声音…"}:contacts?.active?{kind:"contact",message:"正在准备或提交所选用户的私信…"}:comments?.active?{kind:"comments",message:"正在读取评论与公开用户资料…"}:contentSearch?.active?{kind:"search",message:contentSearch.record?.message||"正在读取作品并筛选发布日期…"}:(contentStudio?.active||contentStudio?.remixController)?{kind:"clone",message:"正在克隆、改图或生成发布素材…"}:null, userSearchProgress:userSearch?.active?{platform:userSearch.activePlatform}:null });
let changedTimer;
function changed() { if (closing || quitting || changedTimer) return; changedTimer = setTimeout(() => { changedTimer=null;if (!closing && !quitting && win && !win.isDestroyed()) win.webContents.send('fengsha:changed', snapshot()); }, 80); }
const businessHandlers = new Map();
function handle(name, callback) { businessHandlers.set(name,callback); ipcMain.handle(`fengsha:${name}`, async (event, ...args) => { if (closing||quitting) return {ok:false,error:'应用正在退出，请等待关闭完成'}; if (event.sender !== win.webContents) return { ok: false, error: '无效请求' }; try { return { ok: true, value: await callback(...args) }; } catch (e) { return { ok: false, code: e.code, error: classifyError(e.message).category === 'unknown' ? safeLog(e.message) : classifyError(e.message).message }; } }); }
function mediaById(id) { const m = store.get('media', id); if (!m) throw new Error('媒体记录不存在'); return m; }

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv) => { if (!argv.includes('--agent-background') && win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  await app.whenReady();
  if (testMode) console.error('FENGSHA_BOOT: ready');
  const bin = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(root, 'bin');
  store = await Store.open(app.getPath('userData'), { savePath: storage.downloadDirectory, concurrency: 'auto', quality: 'best', retries: 3, archive: 'collection', skipDuplicates: true, autoStart: false });
  if (testMode) console.error('FENGSHA_BOOT: database');
  const externalBrowsing=!testMode||process.env.FENGSHA_TEST_EXTERNAL_BROWSER==='1';
  const browserMode=store.get('settings','browser')?.mode || (store.list('account').some(a=>a.loginBackend==='external-chrome')?'legacy':'managed');
  accounts = new AccountManager(store, path.join(app.getPath('userData'), 'accounts'), changed,{externalBrowser:externalBrowsing?new ExternalBrowser({managed:new ManagedBrowser({directory:path.join(app.getPath('userData'),'browser')}),mode:browserMode}):undefined,preferExternalBrowsing:externalBrowsing});
  await accounts.restore();
  handle('external-browser-status',()=>accounts.externalStatus());
  handle('external-browser-mode',async mode=>{
    if(agentBusy())throw new Error('请先结束当前任务，再切换浏览器。');
    const result=await accounts.changeExternalBrowserMode(mode);
    store.put('settings','browser',{mode});store.flush();changed();return result;
  });
  handle('external-login',id=>accounts.openExternalLogin(id));
  handle('complete-account',(id,options)=>accounts.complete(id,{automatic:options?.automatic===true}));
  const wechat = new WeChat(accounts, bin); engine = new Engine(bin, accounts, wechat); queue = new Queue(store, engine, changed);
  engine.bilibili = new Bilibili(bilibiliRequest(accounts, () => session.fromPartition('fengsha-creator-guest-B站')));
  engine.douyinBrowser = () => new CreatorBrowser(accounts, engine);
  ai = new AIService(store, path.join(app.getPath('userData'), 'ai'), safeStorage, changed);
  transcriptions = new Transcriptions(store, engine, ai, path.join(app.getPath('userData'), '转录资料'), changed, { testing: testMode });
  wechatCreators = new WeChatCreators(store, engine, fetch, {encode:value=>{if(!safeStorage.isEncryptionAvailable())throw Error('本地媒体缓存加密暂不可用');return safeStorage.encryptString(value).toString('base64');},decode:value=>safeStorage.decryptString(Buffer.from(value,'base64'))});
  creators = new Creators(store, engine, new CreatorBrowser(accounts, engine), changed, wechatCreators);
  userSearch = new UserSearch({ accounts, creators, bilibili: engine.bilibili, wechat: wechatCreators, browser: new UserSearchBrowser(accounts), changed });
  const searchNotBusy = () => { if (userSearch.active || contentSearch?.active || contentStudio?.active || contentStudio?.remixController || comments?.active || contacts?.active) throw new Error('正在搜索或二创，请停止或等操作结束后再操作'); };
  const searchStart = (platform, keyword) => { if (parseProgress || contentSearch?.active || contentStudio?.active) throw new Error('正在识别或二创，请等待完成'); return userSearch.start(platform, keyword); };
  handle('user-search', searchStart);
  handle('user-search-more', id => { if (parseProgress) throw new Error('正在识别视频，请等待识别结束'); return userSearch.more(id); });
  handle('user-search-last', () => userSearch.view());
  handle('user-search-cancel', () => userSearch.cancel());
  handle('user-search-show', () => userSearch.browser.show());
  // Automatic temporary connection was explicitly requested. Certificate identity,
  // CurrentUser scope, per-task leases and recovery remain enforced by the helper.
  collectorConnection = new CollectorConnection(store,bin,path.join(app.getPath('userData'),'视频号连接'),changed,{consent:async()=>true,keepAliveMs:!testMode?15*60*1000:0,openPage:signal=>openWeChatChannels(uri=>shell.openExternal(uri),signal),windowHelper:!testMode||process.env.FENGSHA_TEST_WECHAT_WINDOW==='1'?new WeChatWindowHelper(bin):undefined,prepareLiteAppCache:!testMode?()=>prepareLiteAppSdkCache():undefined});
  if(!testMode) void prepareLiteAppSdkCache().catch(()=>{});
  creators.connection=collectorConnection;wechat.collector=wechatCreators;wechat.connection=collectorConnection;
  contentSearch=new ContentSearch({accounts,creators,userSearch,bilibili:engine.bilibili,wechat:wechatCreators,browser:new ContentBrowser(accounts),store,changed});
  try{articleStore=await Store.open(path.join(app.getPath('userData'),'文章中心'),{});const articleBrowser=!testMode?new ExternalBrowser({managed:new ManagedBrowser({directory:path.join(app.getPath('userData'),'browser')}),mode:'managed'}):undefined;articles=new Articles({store:articleStore,reader:new ArticleReader(accounts,{bin,externalBrowser:articleBrowser,store:articleStore,clientHelper:(!testMode||process.env.FENGSHA_TEST_NATIVE_ARTICLES==='1')?new WeChatArticleHelper(bin):undefined}),directory:path.join(app.getPath('userData'),'文章中心','文章'),changed});}
  catch(e){articleError='文章资料库未能打开：'+e.message;try{articleStore?.close();}catch{}articleStore=null;}
  handle('articles-start',request=>articleCenter().start(request));
  handle('articles-identify-author',request=>articleCenter().identifyAuthor(request));
  handle('articles-authorize',()=>{if(articleCenter().active)throw Error('请等待文章任务结束后连接');return articleCenter().reader.authorize();});
  handle('articles-more',()=>articleCenter().more());
  handle('articles-collect',ids=>articleCenter().collect(ids));
  handle('articles-cancel',()=>articleCenter().cancel());
  handle('articles-show',()=>articleCenter().reader.show());
  handle('articles-get',id=>articleCenter().get(id));
  handle('articles-read',async id=>{
    const article=articleCenter().get(id);
    const file=path.join(article.directory,'article.html');
    if(!fs.existsSync(file))throw Error('离线网页已移动，请重新保存这篇文章');
    const reader=new BrowserWindow({parent:win,width:940,height:850,title:article.title,autoHideMenuBar:true,
      webPreferences:{partition:'article-offline',sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:false,webviewTag:false}});
    reader.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    reader.webContents.on('will-navigate',(event,target)=>{
      event.preventDefault();
      if(/^https?:\/\//i.test(target))void shell.openExternal(target).catch(()=>{});
    });
    try{await reader.loadFile(file);}catch(error){reader.destroy();throw error;}
  });
  handle('articles-open',async id=>{const error=await shell.openPath(path.join(articleCenter().get(id).directory,'article.html'));if(error)throw Error(error);});
  handle('articles-folder',async id=>{const directory=id?articleCenter().get(id).directory:articles.directory;fs.mkdirSync(directory,{recursive:true});const error=await shell.openPath(directory);if(error)throw Error(error);});
  voice=new VoiceService({store,directory:path.join(app.getPath('userData'),'声音资料'),vault:safeStorage,bin,changed});
  contentStudio=new ContentStudio({store,voice,search:contentSearch,browser:new ContentBrowser(accounts),transcriptions,ai,directory:path.join(app.getPath('userData'),'二创稿件'),changed});
  contentPublisher=new ContentPublisher({accounts,studio:contentStudio,store});
  comments=new CommentWorkflow({store,search:contentSearch,accounts,wechat:wechatCreators,connection:collectorConnection,changed});
  contacts=new ContactMessages({store,comments,accounts,changed});
  handle('comments-start',(recordId,itemId,limit)=>{if((contentStudio.active||contentStudio.remixController||contacts.active)||contentSearch.active||parseProgress)throw new Error('正在搜索或二创，请等待完成');return comments.start(recordId,itemId,limit);});
  handle('comments-more',(id,limit)=>{if((contentStudio.active||contentStudio.remixController||contacts.active)||contentSearch.active||parseProgress)throw new Error('正在搜索或二创，请等待完成');return comments.more(id,limit);});
  handle('comments-cancel',()=>comments.cancel());
  handle('comments-last',()=>comments.view());
  handle('comments-history',()=>comments.history());
  handle('comments-select',id=>{
    if(contacts.active)throw new Error('请先结束当前私信操作，再切换评论记录');
    return comments.select(id);
  });
  handle('comments-show',()=>comments.show());
  handle('comments-export',async (id,openFolder=true)=>{const r=comments.record?.id===id?comments.record:store.get('comment-collection',id);if(!r)throw new Error('评论资料不存在');const directory=path.join(app.getPath('userData'),'评论资料');fs.mkdirSync(directory,{recursive:true});const file=path.join(directory,r.id+'.json');const {busy,canContinue,...publicRecord}=comments.view(r);fs.writeFileSync(file,JSON.stringify(publicRecord,null,2));if(openFolder)await shell.openPath(directory);return {file};});
  handle('contact-prepare',(collectionId,userId,accountId,text,commentId)=>{if(comments.active||contentSearch.active||contentStudio.active||contentStudio.remixController)throw new Error('请等待采集或二创完成');return contacts.prepare(collectionId,userId,accountId,text,commentId);});
  handle('contact-send',id=>contacts.send(id));
  handle('contact-batch-preview',(collectionId,userIds,accountId,text,interval)=>{if(comments.active||contentSearch.active||contentStudio.active||contentStudio.remixController)throw new Error('请等待采集或二创完成');return contacts.previewBatch(collectionId,userIds,accountId,text,interval);});
  handle('contact-batch-send',id=>{if(comments.active||contentSearch.active||contentStudio.active||contentStudio.remixController)throw new Error('请等待采集或二创完成');return contacts.sendBatch(id);});
  handle('contact-batch-last',()=>contacts.viewBatch());
  handle('contact-cancel',()=>contacts.cancel());
  handle('content-search',(platform,keyword,options)=>{if(parseProgress||(contentStudio.active||contentStudio.remixController||comments.active||contacts.active))throw new Error('正在识别或二创，请等待完成');return contentSearch.start(platform,keyword,options);});
  handle('content-more',id=>{if(parseProgress||(contentStudio.active||contentStudio.remixController||comments.active||contacts.active))throw new Error('正在识别或二创，请等待完成');return contentSearch.more(id);});
  handle('content-last',()=>contentSearch.view());
  handle('content-action',(id,command)=>contentSearch.action(id,command));
  handle('content-cancel',async(_id)=>{contentSearch.cancel();comments.cancel();contacts.cancel();voice.cancel();await contentStudio.cancel(_id);});
  handle('content-transcript-resume',id=>contentStudio.resumeTranscript(id));
  videoWorkflow=new VideoWorkflow({store,studio:contentStudio,transcriptions,engine,ai,bin,changed});
  handle('video-start',raw=>videoWorkflow.start(raw));
  handle('video-list',()=>videoWorkflow.list());
  handle('video-get',id=>videoWorkflow.get(id));
  handle('video-open-draft',id=>videoWorkflow.openDraft(id));
  handle('video-action',(id,action,options)=>videoWorkflow.action(id,action,options));
  handle('video-choose',async()=>{const r=await dialog.showOpenDialog(win,{title:'选择本地视频',properties:['openFile'],filters:[{name:'视频',extensions:['mp4','mkv','mov','webm']}]});return r.canceled?null:transcriptions.choose(r.filePaths[0]);});
  handle('content-transcript-start',id=>contentStudio.extractTranscript(id));
  handle('content-use-collected',id=>contentStudio.useCollected(id));
  handle('content-show',()=>contentSearch.show());
  handle('content-clone',(recordId,itemId,options={})=>{if(comments.active||contacts.active||creators.progress()||parseProgress)throw new Error('当前采集或识别正在运行，请等待完成');return contentStudio.cloneFlow(recordId,itemId,options,bin);});
  handle('content-drafts',()=>contentStudio.list());
  handle('content-draft-last',()=>{const id=store.get('meta','lastContentDraft')?.id;return id?contentStudio.get(id):null;});
  handle('content-draft-get',id=>contentStudio.get(id));
  handle('content-draft-save',(id,value)=>contentStudio.save(id,value));
  handle('content-assets-add',async id=>{const r=await dialog.showOpenDialog(win,{properties:['openFile','multiSelections'],filters:[{name:'图片',extensions:['png','jpg','jpeg','webp']}]});return r.canceled?null:contentStudio.add(id,r.filePaths);});
  handle('content-image-edit',(id,assetId,prompt,options={})=>contentStudio.editImage(id,assetId,prompt,false,options));

  const voiceIdle=()=>{if(contentStudio.active||contentStudio.remixController||voice.active)throw new Error('声音或二创任务正在处理，请等待完成');};
  handle('voice-save',raw=>{voiceIdle();return voice.save(raw);});
  handle('voice-clone',async(speaker,text)=>{voiceIdle();const r=await dialog.showOpenDialog(win,{title:'选择声音克隆样本',properties:['openFile'],filters:[{name:'人声音频或视频',extensions:['wav','mp3','m4a','aac','mp4','mov','webm']}]});return r.canceled?null:voice.clone(r.filePaths[0],speaker,text);});
  handle('voice-status',speaker=>{voiceIdle();return voice.status(speaker);});
  handle('voice-preview',async text=>{voiceIdle();const file=path.join(voice.directory,'preview-'+Date.now()+'.mp3');await voice.synthesize(text,file);await shell.openPath(file);return {ready:true};});
  handle('content-voice-review',id=>contentStudio.reviewVoice(id));
  handle('content-voice-approve',(id,hash)=>contentStudio.approveVoice(id,hash));
  handle('content-voice-generate',id=>contentStudio.generateVoice(id));
  handle('content-remix',(id,prompt,options)=>contentStudio.remix(id,prompt,options));
  handle('content-auto-remix',(id,prompt)=>contentStudio.autoRemix(id,bin,prompt));
  handle('content-video-frames',id=>contentStudio.videoFrames(id,bin));
  handle('content-render-video',id=>contentStudio.renderVideo(id,bin));
  handle('content-video-preview',id=>{const d=contentStudio.get(id);if(!d.videoCurrent)throw new Error('当前稿件及声音设置尚未生成对应视频');return shell.openPath(d.videoFile);});
  handle('content-export',async id=>{const result=contentStudio.export(id);await shell.openPath(result.directory);return result;});
  handle('content-publish-open',(id,platform,accountId,mode)=>contentPublisher.open(id,platform,accountId,mode));
  handle('content-publish-fill',()=>contentPublisher.fill());
  handle('content-publish-submit',()=>contentPublisher.submit());
  if(!testMode) void collectorConnection.recover().catch(e=>collectorConnection.update('error',e.message));
  protocol.handle('fengsha-media', createMediaProtocolHandler({ store, contentStudio, fetchFile: (url, options) => net.fetch(url, options) }));
  handle('snapshot', snapshot);
  handle('creator-refresh', id => { searchNotBusy(); return creators.refresh(id); });
  handle('creator-recover', id => creators.recover(id));
  const parseLinks = async (text, limit = 30) => {
    if (parseProgress || creators.progress() || userSearch.active || contentSearch.active || contentStudio.active || contentStudio.remixController || comments.active || contacts.active) throw new Error('正在搜索、识别或读取博主，请等待当前操作结束');
    const urls = linksFromText(text); if (!urls.length) throw new Error('未找到链接，请粘贴平台分享链接'); if (urls.length > 30) throw new Error('一次最多识别 30 个链接');
    limit = Math.max(1, Math.min(300, Number(limit) || 30)); const results = [];
    try { for (let i = 0; i < urls.length; i++) { parseProgress = { index: i + 1, total: urls.length, platform: platformOf(urls[i]) || '未知平台' }; changed(); try { results.push(await engine.parse(urls[i], { limit })); } catch (e) { const error = classifyError(e.message); if (error.category === 'auth') accounts.markExpired(platformOf(urls[i])); results.push({ url: urls[i], platform: platformOf(urls[i]) || '未知平台', error: error.category === 'unknown' ? safeLog(e.message) : error.message, category: error.category, items: [] }); } } return results; } finally { parseProgress = null; changed(); }
  };
  handle('parse', parseLinks);
  handle('enqueue', (items, options) => queue.enqueue(items, options));
  handle('remove-records',(kind,ids)=>queue.removeRecords(kind,ids));
  handle('creator-identify', text => { searchNotBusy(); if (parseProgress) throw new Error('正在识别视频，请等待当前识别结束'); const urls = linksFromText(text); if (urls.length !== 1) throw new Error('识别博主时请粘贴一个视频或博主主页链接'); return creators.identify(urls[0]); });
  handle('creator-page', (id, rawFilters, reset = false, extend = false) => {
    searchNotBusy();
    const record = store.get('creator', id);
    const options = record?.creator?.adapter === 'wechat-collector'
      ? { batch: true, onProgress: next => { if (win && !win.isDestroyed()) win.webContents.send('fengsha:creator-changed', next); } }
      : {};
    return creators.page(id, rawFilters, reset, extend, options);
  });
  handle('creator-last', () => creators.last());
  handle('creator-clear-history', () => { searchNotBusy(); if (parseProgress) throw new Error('正在识别视频，请等待结束后再清除博主历史'); return creators.clearHistory(); });
  handle('creator-cancel', () => creators.cancel());
  handle('ai-save', (kind, value) => { if (transcriptions.active || voice?.active || contentStudio?.active || contentStudio?.remixController) throw new Error('转录或二创正在运行，请停止或完成后再更改模型配置'); return ai.save(kind, value); });
  handle('ai-models', kind => ai.models(kind));
  handle('ai-test', () => ai.test());
  handle('transcription-choose', async () => { const r = await dialog.showOpenDialog(win, { title: '选择视频、播客、文稿或字幕', properties: ['openFile'], filters: [{ name: '音视频与文稿', extensions: ['mp4', 'mp3', 'm4a', 'wav', 'webm', 'mkv', 'mov', 'ogg', 'flac', 'aac', 'txt', 'md', 'srt', 'vtt'] }] }); return r.canceled ? null : transcriptions.choose(r.filePaths[0]); });
  handle('transcription-folder', (action, options) => transcriptions.folderAction(action, options));
  handle('transcription-start', value => transcriptions.start(value));
  handle('transcription-get', id => transcriptions.detail(id));
  handle('transcription-draft', (id, draft) => transcriptions.saveDraft(id, draft));
  handle('transcription-search', (query, all) => transcriptions.search(query, all));
  handle('transcription-source', id => { const t = transcriptions.get(id); if (t.source.url) return shell.openExternal(transcriptionUrl(t.source.url)); const file = t.sourceFile || t.source.file; if (!file || !fs.existsSync(file)) throw new Error('原文件已移动，请重新定位素材'); shell.showItemInFolder(file); });
  handle('transcription-action', (id, action, options) => transcriptions.action(id, action, options));
  handle('transcription-archive', (id, draft) => transcriptions.archive(id, draft));
  handle('transcription-unarchive', id => transcriptions.unarchive(id));
  handle('transcription-export', async (id, format, language, variant) => { if (!['md', 'txt', 'srt', 'timed-txt', 'corrected-txt', 'translation-txt', 'variant-txt', 'variant-srt', 'corrected-timed-txt', 'corrected-srt', 'corrected-candidate-txt'].includes(format)) throw new Error('请选择 Markdown、TXT 或 SRT'); const text = transcriptions.exportText(id, format, language, variant); const t = transcriptions.get(id); const extension = format.endsWith('-txt') ? 'txt' : format.endsWith('-srt') ? 'srt' : format; const suffix = { txt: '纯文本原文', 'timed-txt': '时间戳原文', 'corrected-txt': '校正文案', srt: '字幕', md: '完整资料', 'translation-txt': `译文-${language}`, 'variant-txt': `${language}-${String(variant).includes(':timed:') ? '时间戳' : '纯文本'}译文`, 'variant-srt': `${language}字幕`, 'corrected-timed-txt': '矫正时间戳文案', 'corrected-srt': '矫正字幕', 'corrected-candidate-txt': '矫正文案' }[format]; const r = await dialog.showSaveDialog(win, { title: '导出转录资料', defaultPath: path.join(store.settings().savePath, `${t.title.replace(/[<>:"/\\|?*\r\n]/g, '_').slice(0, 60)}-${suffix}.${extension}`), filters: [{ name: suffix, extensions: [extension] }] }); if (r.canceled) return null; fs.writeFileSync(r.filePath, text, 'utf8'); return { path: r.filePath }; });
  handle('collector-save', async value => {
    if (userSearch.active || creators.progress() || collectorConnection.status().activeTasks) throw new Error('视频号任务正在使用连接，请停止后更改连接设置');
    const c = wechatCreators.save(value);
    if ((!c.keepAlive || !c.automatic || !c.enabled) && collectorConnection.status().keepAliveActive) {
      await collectorConnection.finish().catch(() => {});
    }
    changed(); return c;
  });
  handle('collector-test', () => wechatCreators.test());
  const connectionNotBusy=()=>{if(userSearch.active || creators.progress() || collectorConnection.status().activeTasks)throw new Error('视频号任务正在使用连接，请停止后更改连接设置');};
  handle('collector-prepare',()=>{connectionNotBusy();return collectorConnection.prepare();});
  handle('collector-allow',()=>{connectionNotBusy();return collectorConnection.allow();});
  handle('collector-open-page',()=>openWeChatChannels(uri=>shell.openExternal(uri)));
  handle('collector-restore',()=>collectorConnection.restore());
  const tcpListening=(port,host='127.0.0.1',timeout=300)=>new Promise(resolve=>{
    const socket=nodeNet.createConnection({host,port});
    const finish=ok=>{socket.removeAllListeners();socket.destroy();resolve(ok);};
    socket.setTimeout(timeout);
    socket.once('connect',()=>finish(true));
    socket.once('timeout',()=>finish(false));
    socket.once('error',()=>finish(false));
  });
  handle('collector-status',async()=>{
    let ready=false,connected=false,proxyListening=false,adapterReady=false,detail='',liteAppCacheStatus=undefined;
    try{const channel=await wechatCreators.test();ready=true;connected=channel.connected;detail=channel.detail||'';}catch{}
    proxyListening=await tcpListening(2023);
    if(!connected&&!testMode){
      try{const cache=await prepareLiteAppSdkCache();if(cache.status==='needs-wechat-restart'||cache.status==='cleaned')liteAppCacheStatus=cache.status;}catch{}
    }
    if(ready&&connected){try{adapterReady=await collectorConnection.adapterReady(null,3000);}catch{}}
    return {...collectorConnection.status(),ready,connected,proxyListening,adapterReady,detail,...(liteAppCacheStatus?{liteAppCacheStatus}:{}),checkedAt:Date.now()};
  });
  const guides = { cpa: 'https://cpa.fengsha.online/', collector: 'https://ltaoo.github.io/wx_channels_download/', transcriber: 'https://github.com/wendy7756/AI-Video-Transcriber', audio: 'https://platform.openai.com/docs/guides/speech-to-text' };
  handle('guide', id => { if (!guides[id]) throw new Error('帮助页面不存在'); return shell.openExternal(guides[id]); });
  handle('action', (id, action) => queue.action(id, action));
  handle('accounts', () => accounts.list());
  handle('account-add', (platform, name) => accounts.add(platform, name));
  handle('account-import', async id => { accounts.account(id); const r = await dialog.showOpenDialog(win, { title: '导入此平台的登录会话', properties: ['openFile'], filters: [{ name: 'Netscape Cookie 文件', extensions: ['txt'] }] }); if (r.canceled) return null; return accounts.importCookies(id, r.filePaths[0]); });
  handle('login', id => accounts.login(id));
  handle('account-action', async (id, action) => { if (action === 'remove') { if (agentBusy()) throw new Error('请先等待当前读取、下载或其他任务结束，再删除账号'); return accounts.remove(id); } if (action === 'select') return accounts.select(id); if (action === 'complete') return accounts.complete(id); if (action === 'logout') { const result = await dialog.showMessageBox(win, { type: 'question', buttons: ['取消', '退出该账号'], defaultId: 0, cancelId: 0, message: '退出此账号并清除本应用保存的登录会话？', detail: '账号记录和已下载视频保留。' }); if (result.response === 1) await accounts.logout(id); return; } throw new Error('未知账号操作'); });
  handle('settings', async value => {
    const old = store.settings();
    const updated = { ...old, savePath: path.resolve(String(value.savePath || old.savePath)), concurrency: concurrencySetting(value.concurrency), retries: Math.max(0, Math.min(5, Number(value.retries) || 0)), quality: ['best', '1080', '720', '480'].includes(value.quality) ? value.quality : old.quality, archive: ['flat', 'author', 'collection'].includes(value.archive) ? value.archive : old.archive, skipDuplicates: value.skipDuplicates !== false, autoStart: Boolean(value.autoStart) };
    fs.mkdirSync(updated.savePath, { recursive: true }); fs.accessSync(updated.savePath, fs.constants.W_OK);
    if (app.isPackaged && updated.autoStart !== old.autoStart) app.setLoginItemSettings({ openAtLogin: updated.autoStart });
    store.put('settings', 'main', updated); store.flush(); changed(); queue.pump(); return updated;
  });
  handle('folder', async () => { const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: store.settings().savePath }); return result.canceled ? null : result.filePaths[0]; });
  handle('environment', async () => { environment = await engine.environment(); changed(); return environment; });
  handle('open-file', async id => { const m = mediaById(id); if (!fs.existsSync(m.filePath)) throw new Error('文件已移动，请重新定位'); const error = await shell.openPath(m.filePath); if (error) throw new Error(error); });
  handle('locate-file', id => { if (id) { const m = mediaById(id); if (!fs.existsSync(m.filePath)) throw new Error('文件已移动，请重新定位'); shell.showItemInFolder(m.filePath); } else return shell.openPath(store.settings().savePath); });
  handle('relocate', async id => { const m = mediaById(id); const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: '视频', extensions: ['mp4', 'mkv', 'webm', 'mov'] }] }); if (r.canceled) return; const filePath = r.filePaths[0]; const info = await engine.verify(filePath); store.put('media', id, { ...m, filePath, ...info }); store.flush(); changed(); });
  handle('tags', (id, value) => { const m = mediaById(id); store.put('media', id, { ...m, tags: String(value).split(/[，,]/).map(x => x.trim().slice(0, 20)).filter(Boolean).slice(0, 12) }); changed(); });
  sourceWindows=new SourceWindows(accounts,changed);
  handle('content-source',url=>sourceWindows.open(url));
  handle('source',async url=>{if(!platformOf(url))throw Error('无效平台链接');await shell.openExternal(url);});
  handle('window', action => { if (action === 'minimize') win.minimize(); if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize(); if (action === 'close') win.close(); });
  handle('clipboard', () => clipboard.readText());
  handle('help', () => shell.openPath(app.isPackaged ? path.join(process.resourcesPath, '使用说明.md') : path.join(root, 'docs', '使用说明.md')));
  win = new BrowserWindow({ width: 1480, height: 940, minWidth: 1080, minHeight: 720, title: '风沙全平台视频下载器', frame: false, backgroundColor: '#f8fafc', icon: path.join(root, 'assets', 'icon.png'), show: false, webPreferences: { preload: path.join(root, 'electron', 'preload.cjs'), sandbox: true, nodeIntegration: false, contextIsolation: true } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.once('ready-to-show', () => { if (!background && (!testMode || process.env.FENGSHA_TEST_VISIBLE === '1')) win.show(); });
  const workInProgress = () => Boolean(queue.active.size || transcriptions.active || articles?.active || voice.active ||
    creators.progress() || parseProgress || userSearch.active || contentSearch.active || contentSearch.actionPending || comments.active || contacts.active ||
    contentStudio.active || contentStudio.remixController || videoWorkflow.jobs.size || videoWorkflow.mediaJobs.size || videoWorkflow.articleJobs.size);
  let closePromptOpen = false;
  win.on('close', async e => {
    if (closing && quitting) return;
    e.preventDefault();
    if (closing || quitting || closePromptOpen) return;
    if (workInProgress()) {
      closePromptOpen = true;
      try {
        const choice = await dialog.showMessageBox(win, {
          type: 'question', buttons: ['继续处理', '停止任务并退出'], defaultId: 0, cancelId: 0,
          message: '仍有任务正在处理，是否退出？', detail: '退出将中断当前操作。已保存的记录可在下次启动时查看。'
        });
        if (choice.response === 0 || closing || quitting) return;
      } finally { closePromptOpen = false; }
    }
    closing = true; clearTimeout(changedTimer); clearInterval(agentIdleTimer); agentServer?.close(); await articles?.close(); articleStore?.close(); await comments.close(); await contacts.close(); await contentSearch.close(); await videoWorkflow.close(); await contentStudio.close(); await voice.close(); contentPublisher.close();sourceWindows?.close(); await userSearch.close(); await creators.close(); await transcriptions.close(); await queue.close(); await collectorConnection.close().catch(()=>{}); await accounts.externalBrowser?.close(); await accounts.flushAll(); store.close(); win.destroy(); app.quit();
  });
  app.on('before-quit', e => { if (!closing && !quitting) { e.preventDefault(); quitting = true; clearTimeout(changedTimer); clearInterval(agentIdleTimer); agentServer?.close(); void Promise.resolve(articles?.close()).then(()=>articleStore?.close()).then(()=>comments.close()).then(()=>contacts.close()).then(()=>contentSearch.close()).then(()=>videoWorkflow.close()).then(()=>contentStudio.close()).then(()=>voice.close()).then(()=>contentPublisher.close()).then(()=>userSearch.close()).then(() => creators.close()).then(() => transcriptions.close()).then(() => queue.close()).then(()=>collectorConnection.close().catch(()=>{})).then(()=>accounts.externalBrowser?.close()).then(() => accounts.flushAll()).then(() => { store.close(); closing = true; app.quit(); }); } });
  if (testMode) globalThis.fengshaTest = { articles, articleStore, videoWorkflow, store, queue, engine, creators, userSearch, contentSearch, contentStudio, contentPublisher, comments, contacts, voice, accounts, ai, transcriptions, wechatCreators, collectorConnection, snapshot, win };
  await win.loadFile(path.join(root, 'dist', 'index.html'));
  const agentBusy = type => type === 'parse' ? Boolean(voice.active || parseProgress || userSearch.active || contentSearch.active || (contentStudio.active||contentStudio.remixController||comments.active||contacts.active)) : Boolean(workInProgress() || [userSearch.browser.window,contentSearch.browser.window,contentStudio.browser.window,comments.browser.window,contacts.browser.window,contentPublisher.window].some(w=>w&&!w.isDestroyed()) || queue.tasks().some(t => ['queued', 'retry-wait'].includes(t.status)) || (agentServer?.active || 0) > 1);
  const dispatch = desktopDispatcher({handlers:businessHandlers, articleCenter, transcriptions, contentStudio, contentPublisher,
    store, ai, voice, voiceIdle, collectorConnection, engine, mediaById, changed});
  agentServer = await startAgentServer(app.getPath('userData'), createAgentHandler({ dispatch, engine, queue, store, accounts, creators, userSearch, contentSearch, contentStudio, parse: parseLinks,
    identify: source => { searchNotBusy(); if (parseProgress) throw new Error('正在识别视频，请稍后识别博主'); const urls = linksFromText(source); if (urls.length !== 1) throw new Error('请提供一个视频或主页链接'); return creators.identify(urls[0]); },
    busy: agentBusy, creatorChanged: record => { if (win && !win.isDestroyed()) win.webContents.send('fengsha:creator-changed', record); }, status: () => ({ version: app.getVersion(), pid: process.pid, background: !win.isVisible(), dataDirectory: app.getPath('userData'), activeTasks: queue.active.size }), stop: () => setTimeout(() => app.quit(), 100) }));
  agentIdleTimer = setInterval(() => { if (background && !win.isVisible() && !BrowserWindow.getAllWindows().some(w => w.isVisible()) && !agentBusy() && !agentServer.active && Date.now() - agentServer.lastUsed > 30000) app.quit(); }, 1000);
  agentIdleTimer.unref();
  if (testMode) { globalThis.fengshaTest.ready=true; console.error('FENGSHA_BOOT: renderer'); }
  void engine.environment().then(value => { environment = value; changed(); }); queue.pump();
}
