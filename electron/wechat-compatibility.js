import {profileView} from './wechat-profile.js';

const versionOf = value => typeof value==='string' && /^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(value) ? value : undefined;
const hints = {
  preview: '微信停在作品预览。点「读取微信主页」可尝试进入完整主页。',
  feed: '微信正在播放作品。点作者头像，直到显示博主简介和作品网格。',
  home: '微信停在视频号首页。请打开目标博主的作品网格。',
  minimized: '微信已最小化。请展开作者主页，再点检测。',
  ambiguous: '有多个可能的主页。请只保留目标作者的主页。',
  mismatch: '微信当前作者与清单不符。请切回原作者，不会合并其他账号。',
  candidate: '找到了同名主页，请核对作者后确认。',
  changed: '微信页面刚刚切换。等待作品出现后重新检测。',
  waiting: '已找到作者主页，尚未读取到作品。等封面加载后重试。',
  'not-found': '没有找到目标作者主页。可在电脑微信搜一搜中打开目标博主。',
  liteapp: '已找到微信视频号，请打开目标博主主页。若已打开，请重新检测。',
  'unsupported-document-owner': '无法核验微信窗口所属程序，已停止自动操作。可在链接下载中粘贴分享链接。',
  'unsupported-document-query': '微信暂未提供可读取的页面。请确认作者主页已加载，或改用分享链接。',
  'invalid-result': '读取组件返回的数据不完整。已停止自动操作，请检查应用更新。',
  timeout: '微信页面响应超时。清单会保留，请稍后重新检测。',
  unavailable: '微信主页读取组件不可用。请检查应用更新，也可以在链接下载中粘贴分享链接。'
};

export function diagnoseProfile(raw, record) {
  const view=profileView(raw,record.wechatSeed,record.wechatView);
  let status=view.status;
  if(['matched','verified','selected'].includes(status)) status='profile';
  if(status==='feed'&&raw?.pageKind==='preview')status='preview';
  if(status==='unavailable'&&Object.hasOwn(hints,raw?.status))status=raw.status;
  if(raw?.status==='liteapp'&&raw.pageKind==='home')status='home';
  const count=status==='profile'?view.loadedCount:status==='candidate'?view.count:undefined;
  const message=status==='profile'?'主页可读，微信当前已加载 '+count+' 条作品。':hints[status]||hints.unavailable;
  return {status,message,...(count!==undefined?{count}:{}),...(status==='profile'?{mergedCount:view.cards.length}:{})};
}

// A probe never opens a window or changes users, network settings or cards.
// Keep only the last verified client version across launches. Never cache
// document URLs, labels, tokens or the results of a different creator.
export function createWechatChecks(store,getHelper,{limit=11000}={}) {
  let pending=null,closed=false,changedVersion=null;
  async function run(record,controller) {
    const {signal}=controller;
    let timer;
    try {
      const raw=await Promise.race([
        Promise.resolve().then(()=>getHelper()?.profile(record.creator.name,signal)),
        new Promise(resolve=>{
          signal.addEventListener('abort',()=>resolve(null),{once:true});
          timer=setTimeout(()=>controller.abort(),limit);
        })
      ]);
      if(signal.aborted||closed)return {...diagnoseProfile({status:'timeout'},record),checkedAt:Date.now()};
      const version=versionOf(raw?.clientVersion);
      const last=versionOf(store.get('meta','wechat-client-version')?.version);
      if(version&&last!==version){
        changedVersion=last?version:null;
        store.put('meta','wechat-client-version',{version});
      }
      return {...diagnoseProfile(raw,record),version,updated:!!version&&changedVersion===version,checkedAt:Date.now()};
    }catch{
      return {...diagnoseProfile({status:signal.aborted?'timeout':'unavailable'},record),checkedAt:Date.now()};
    }finally{clearTimeout(timer);}
  }
  return {
    check(id){
      if(closed||typeof id!=='string'||id.length>512)throw Error('请重新识别博主');
      const record=store.get('creator',id);
      if(!record?.wechatView||record.creator?.platform!=='视频号'||!record.creator.name||
        record.creator.name!==record.wechatSeed?.author)throw Error('请重新识别视频号博主');
      if(pending?.record.id===id&&pending.record.creator.name===record.creator.name&&
        pending.record.wechatView.creatorId===record.wechatView.creatorId)return pending.result;
      pending?.controller.abort();
      const probe={record,controller:new AbortController()};
      pending=probe;
      probe.result=run(record,probe.controller).finally(()=>{if(pending===probe)pending=null;});
      return probe.result;
    },
    close(){closed=true;pending?.controller.abort();}
  };
}
