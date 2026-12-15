// Public page indicators only. Never return cookie, password or storage values.
export function externalLoginState(platform){
  const visible=e=>!!e?.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).opacity!=='0';
  const has=selector=>[...document.querySelectorAll(selector)].some(visible);
  const on=domain=>location.protocol==='https:'&&(location.hostname===domain||location.hostname.endsWith('.'+domain));
  if(platform==='YouTube'){
    if(!['www.youtube.com','youtube.com'].includes(location.hostname))return {authenticated:false,message:'请在 Chrome 官方页面完成 Google 登录后返回 YouTube，再检测。'};
    if(has('ytd-masthead a[href*="/signin"],#end a[href*="accounts.google.com/ServiceLogin"],#end a[href*="/signin"]'))return {authenticated:false,guest:true};
    if(has('button#avatar-btn,ytd-topbar-menu-button-renderer #avatar-btn'))return {authenticated:true};
    return {authenticated:false,message:'Chrome 已接入，但当前 YouTube 页面尚未确认登录；公开内容仍以实际读取结果为准。'};
  }
  if(platform==='小红书'&&on('xiaohongshu.com')){
    if(has('.login-modal,[class*="login-container"],[class*="login-modal"]'))return {authenticated:false,message:'请先在小红书官方页完成登录或验证。'};
    const mine=document.querySelectorAll('.side-bar a,nav a,aside a,a.bottom-channel,.bottom-menu-component a');
    if([...mine].some(e=>visible(e)&&e.origin===location.origin&&/^\/user\/profile\/[a-z0-9_-]{12,}\/?$/i.test(e.pathname)&&e.innerText.trim()==='我'))return {authenticated:true};
  }
  if(platform==='抖音'&&on('douyin.com')){
    if(has('[data-e2e="login-dialog"],.login-modal,.douyin_login_new_class')||/验证码中间页|安全验证/.test(document.title))return {authenticated:false,message:'请在抖音官网完成登录或验证。'};
    // A guest also has a "我的" link. A creator's avatar in the feed is not the viewer.
    const avatars=document.querySelectorAll('a[href*="/user/self"] .avatar-component-avatar-container img,a[href*="/user/self"] .semi-avatar img,[data-e2e="top-avatar"] img');
    if([...avatars].some(img=>{
      const link=img.closest('a');
      return visible(img)&&img.naturalWidth>0&&(!link||link.origin===location.origin&&link.pathname==='/user/self');
    }))return {authenticated:true};
  }
  if(platform==='视频号'&&location.origin==='https://yuanbao.tencent.com'){
    const user=[...document.querySelectorAll('.yb-nav__user,.yb-common-nav__ft__avatar')].find(visible);
    if(has('.hyc-login__dialog,.hyc-login__content,.agent-dialogue__tool__login')||/登录|登陆/.test(user?.innerText||''))return {authenticated:false,message:'请先在腾讯元宝完成登录。'};
    const image=user?.querySelector('img[src^="https://avatar.yuanbao.tencent.com/"]');
    if(user?.innerText.trim()&&visible(image)&&image.naturalWidth>0)return {authenticated:true};
  }
  if(platform==='B站'&&has('.header-avatar-wrap.header-avatar-wrap--container,.header-avatar-wrap.header-avatar-wrap--login'))return {authenticated:true};
  return {authenticated:null,message:'官网暂未显示可确认的登录标志，请等待页面加载后再检测。'};
}
