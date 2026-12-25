import {profileConfirmed} from '../electron/wechat-profile-state.js';

// The library already tracks whether the file exists and has its original
// size. Keep these matches local to the UI, separate from the download queue.
const normalize = value => String(value || '').normalize('NFC').replace(/\s+/gu,' ').trim();

export function profileMedia(view,accountId,media=[]) {
  const result=new Map();
  if(!accountId||!view?.creatorId||!profileConfirmed(view))return result;
  const byTitle=new Map(),suppressed=new Set();
  const links=new Map((view.positions ?? []).map((index,i)=>[index,view.links?.[i]]));
  view.cards.forEach(({title,duration},index)=>{
    if(!title)return;
    if(!byTitle.has(title))byTitle.set(title,[]);
    byTitle.get(title).push({index,duration});
  });
  for(const item of media){
    if(item.platform!=='视频号'||item.exists!==true||!item.id||item.id!==item.key||
       item.accountId!==accountId||item.author!==view.name||item.creatorId&&item.creatorId!==view.creatorId||
       !Number.isFinite(item.duration)||item.duration<=0||
       !/^https:\/\/weixin\.qq\.com\/sph\/[a-zA-Z0-9_-]{1,100}\/?$/.test(item.url))continue;
    const title=normalize(item.title);
    if(!item.creatorId&&title.length<6)continue;
    const candidates=byTitle.get(title)?.filter(c=>Math.abs(c.duration-item.duration)<=2);
    if(candidates?.length!==1)continue;
    const {index}=candidates[0],link=links.get(index);
    if(view.status==='selected'&&!link&&item.creatorId!==view.creatorId)continue;
    if(link&&link.key!==item.key&&link.url!==item.url)continue;
    if(result.has(index))suppressed.add(index);
    result.set(index,{id:item.id,url:item.url});
  }
  for(const index of suppressed)result.delete(index);
  return result;
}
