import path from 'node:path';
import fs from 'node:fs';
import {execFile} from 'node:child_process';

// The native helper accepts fixed action names only, never URLs, PIDs, scripts or keys.
export class WeChatWindowHelper {
  constructor(bin,{execute=execFile,platform=process.platform,exists=fs.existsSync}={}){this.executable=path.join(bin,'collector','wechat-window-helper.exe');Object.assign(this,{execute,platform,exists});}
  inspect(signal){return this.run('inspect',signal);}
  refresh(signal){return this.run('refresh',signal);}
  profile(name,signal){return this.run('profile',signal,name);}
  openProfile(name,signal){return this.run('profile-open',signal,name);}
  nextProfile(name,id,signal){return this.run('profile-next',signal,name,id);}
  async copyProfileLink(name,id,card,signal) {
    signal?.throwIfAborted();
    const fail=message=>Object.assign(Error(message),{code:'WECHAT_COPY_UNAVAILABLE'});
    if(this.platform!=='win32'||!this.exists(this.executable)||typeof name!=='string'||!name.trim()||
      name.length>128||/[\x00-\x1f]|:\/\//.test(name)||typeof id!=='string'||!/^[A-Za-z0-9_-]{1,280}@finder$/.test(id)||
      typeof card!=='string'||card.length>512||!card.startsWith('封面 ')||/[\x00-\x1f]/.test(card))
      throw fail('请重新打开微信作者主页后再试。');
    return new Promise((resolve,reject)=>{
      const child=this.execute(this.executable,['profile-link'],{windowsHide:true,timeout:39000,maxBuffer:4096,signal},(error,stdout)=>{
        if(signal?.aborted)return reject(signal.reason);
        let result;
        try{if(!error)result=JSON.parse(String(stdout).trim());}catch{}
        if(result?.ok===true&&result.status==='copied'&&result.action==='profile-link'&&
           typeof result.link==='string'&&/^https:\/\/weixin\.qq\.com\/sph\/[A-Za-z0-9_-]{1,100}\/?$/.test(result.link))
          return resolve(result.link);
        reject(fail('没有取得可核验的链接。请保持电脑微信打开该作者主页，关闭播放页后重试，或使用「补充分享链接」。'));
      });
      child?.stdin?.on('error',()=>{});
      child?.stdin?.end([name,id,card,''].join('\n'),'utf8');
    });
  }
  async run(action,signal,name,id){
    signal?.throwIfAborted();if(!['inspect','refresh','profile','profile-open','profile-next'].includes(action))throw Error('视频号窗口操作无效');
    const profileAction=action==='profile'||action==='profile-next'||action==='profile-open';
    if(profileAction&&(typeof name!=='string'||!name||name.length>128||name.trim()!==name||/[\x00-\x1f]|:\/\//.test(name)||name==='未知作者'))return {ok:false,status:'invalid-author',matched:0};
    if(action==='profile-next'&&(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,280}@finder$/.test(id)))return {ok:false,status:'invalid-author',matched:0};
    if(this.platform!=='win32'||!this.exists(this.executable))return {ok:false,status:'unavailable',matched:0,refreshAttempted:false,refreshed:false};
    return new Promise((resolve,reject)=>{
      const child=this.execute(this.executable,[action],{windowsHide:true,timeout:action==='profile-open'?13000:10000,maxBuffer:action==='profile'?1024*1024:65536,signal},(error,stdout)=>{
      if(signal?.aborted){reject(signal.reason||Error('CANCELLED'));return;}
      if(error){resolve({ok:false,status:error.killed?'timeout':'unavailable',matched:0,refreshAttempted:false,refreshed:false});return;}
      try{const value=JSON.parse(String(stdout).replace(/^\uFEFF/,''));
        if(action==='profile-open'&&value?.status==='opened'){
          if(value.action!==action||value.ok!==true||value.matched!==1||value.refreshed||value.refreshAttempted)throw Error('Invalid profile open');
          return resolve({ok:true,status:'opened',matched:1});
        }
        if(action==='profile-next'&&value?.status==='scrolled'){
          if(value.action!==action||value.ok!==true||value.matched!==1||value.refreshed||value.refreshAttempted)throw Error('Invalid scroll');
          return resolve({ok:true,status:'scrolled',matched:1});
        }
        if(action==='profile-next'&&value?.status==='scroll-unavailable')return resolve({ok:false,status:'scroll-unavailable'});
        if(action==='profile'&&value?.status==='profile'){
          if(value.action!=='profile'||value.ok!==true||value.matched!==1||value.refreshed||value.refreshAttempted||value.name!==name||typeof value.creatorId!=='string'||!/^[A-Za-z0-9_-]{1,280}@finder$/.test(value.creatorId)||!Array.isArray(value.cards)||value.cards.length>500||value.cards.some(card=>typeof card!=='string'||card.length>512||!/^封面\s+(?:\d{1,2}:)?\d{1,2}:\d{2}\s/.test(card)))throw Error('Invalid profile');
          return resolve({ok:true,status:'profile',matched:1,name,creatorId:value.creatorId,cards:value.cards});
        }
        const statuses=['feed','minimized','liteapp','found','not-found','ambiguous','changed','unsupported-document-query','unsupported-document-url','unsupported-document-owner','unsupported-toolbar','unsupported-menu','ambiguous-menu','unsupported-invoke','invoked','unavailable','invalid-action','timeout','scan-limited'];if(!value||typeof value.ok!=='boolean'||!statuses.includes(value.status)||!Number.isInteger(value.matched??0)||(value.matched??0)<0||value.refreshed===true&&(value.status!=='invoked'||value.matched!==1||value.refreshAttempted!==true))throw Error('Invalid native result');
        // Return only whitelisted fields; never forward unexpected native output.
        const result={ok:value.ok,status:value.status,matched:value.matched??0,refreshAttempted:value.refreshAttempted===true,refreshed:value.refreshed===true};
        for(const key of ['toolbarAvailable','menuOpened'])if(typeof value[key]==='boolean')result[key]=value[key];
        if(Number.isInteger(value.candidateDocuments)&&value.candidateDocuments>=0)result.candidateDocuments=value.candidateDocuments;
        if(Number.isInteger(value.nodesVisited)&&value.nodesVisited>=0)result.nodesVisited=value.nodesVisited;
        for(const key of ['toolbarAncestors','toolbarCandidates','moreCandidates','toolbarOwnerRejected'])if(Number.isInteger(value[key])&&value[key]>=0&&value[key]<=256)result[key]=value[key];
        if(['starting','process-filter','process-owner','process-signature','window-filter','window-properties','document-query','children','document-url','toolbar','menu','refresh-invoke'].includes(value.stage))result.stage=value.stage;
        if(value.url){const u=new URL(value.url);if(u.protocol!=='https:'||u.hostname!=='channels.weixin.qq.com'||u.username||u.password||u.port||!u.pathname.startsWith('/web/pages/'))throw Error('Unexpected window URL');result.url=u.origin+u.pathname;}
        resolve(result);
      }catch{resolve({ok:false,status:'invalid-result',matched:0,refreshAttempted:false,refreshed:false});}
      });
      if(profileAction&&child?.stdin){child.stdin.on('error',()=>{});child.stdin.end(name+'\n'+(action==='profile-next'?id+'\n':''),'utf8');}
    });
  }
}
