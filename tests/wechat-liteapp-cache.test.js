import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cacheDirHasLibpag, inspectLiteAppSdkCache, prepareLiteAppSdkCache } from '../electron/wechat-liteapp-cache.js';

function makeProfile(root, name, content) {
  const cacheDir = path.join(root, name, 'Cache', 'Cache_Data');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'index'), Buffer.alloc(64));
  fs.writeFileSync(path.join(cacheDir, 'data_1'), content);
  return cacheDir;
}

test('命中资源只作为线索，只在本次会话观察到当前缓存释放后备份，不改其他账号', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsha-liteapp-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cacheDir = makeProfile(root, 'multitab_user1', Buffer.from('...https://res.wx.qq.com/t/wx_fed/cdn_libs/res/libpag/4.3.48/libpag.min.js...'));
  assert.equal(cacheDirHasLibpag(cacheDir), true);

  const old = makeProfile(root, 'multitab_older', fs.readFileSync(path.join(cacheDir,'data_1')));
  let running=true, busy=true;
  const options={profilesRoot:root,isRunning:async()=>running,cacheBusy:async dir=>dir===cacheDir&&busy};
  const blocked = await prepareLiteAppSdkCache(options);
  assert.equal(blocked.status, 'in-use');
  assert.equal(blocked.cleaned, 0);
  assert.equal(fs.existsSync(cacheDir), true);
  running=false;
  const releasing=await prepareLiteAppSdkCache({...options,previous:blocked});
  assert.equal(releasing.status,'releasing');
  assert.equal(fs.existsSync(cacheDir),true);
  busy=false;
  const cleaned = await prepareLiteAppSdkCache({...options,previous:releasing});
  assert.equal(cleaned.status, 'cleaned');
  assert.equal(cleaned.cleaned, 1);
  assert.equal(fs.existsSync(cacheDir), false);
  assert.equal(fs.existsSync(path.join(cleaned.backupDirs[0], 'Cache_Data', 'data_1')), true);

  const after = await inspectLiteAppSdkCache({ profilesRoot: root, isRunning: async () => false });
  assert.deepEqual(after.matchedDirs,[old]);
  assert.equal(fs.existsSync(old),true);
});

test('未观察到占用、占用不明、同时存在两个活动账号或取消时不改缓存',async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsha-liteapp-safe-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const content='https://res.wx.qq.com/t/wx_fed/cdn_libs/res/libpag/4.3.48/libpag.min.js';
  const a=makeProfile(root,'multitab_one',content),b=makeProfile(root,'multitab_two',content);
  const options={profilesRoot:root,isRunning:async()=>true,cacheBusy:async dir=>dir===a};
  for(const state of [true,null,false]){
    const info=await prepareLiteAppSdkCache({...options,cacheBusy:async()=>state});
    assert.equal(info.status,'detected');assert.equal(info.cleaned,0);
  }
  const previous=await prepareLiteAppSdkCache(options);
  const idle={...options,cacheBusy:async()=>false,isRunning:async()=>false};
  assert.equal((await prepareLiteAppSdkCache(idle)).cleaned,0);
  const controller=new AbortController();
  await assert.rejects(prepareLiteAppSdkCache({...idle,previous,signal:controller.signal,cacheBusy:async()=>{controller.abort();return false;}}),/abort|CANCELLED/i);
  assert.equal(fs.existsSync(a)&&fs.existsSync(b),true);
});

test('已退出微信但独立小程序进程常驻时，主程序判断不再误报运行中', async()=>{
  const {hasWeChatMainProcess}=await import('../electron/wechat-liteapp-cache.js');
  assert.equal(hasWeChatMainProcess('"WeChatAppEx.exe","123"\n"WeixinAppEx.exe","456"'),false);
  assert.equal(hasWeChatMainProcess('"Weixin.exe","123"\n"WeChatAppEx.exe","456"'),true);
  assert.equal(hasWeChatMainProcess('"WeChat.exe","123"'),true);
  assert.equal(hasWeChatMainProcess(''),true);
});

test('不含 libpag 的微信缓存保持原样不被触碰', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsha-liteapp-clean-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cacheDir = makeProfile(root, 'webview_user1', Buffer.from('https://example.com/other.js'));
  const result = await prepareLiteAppSdkCache({ profilesRoot: root, isRunning: async () => false });
  assert.equal(result.status, 'clean');
  assert.equal(result.cleaned, 0);
  assert.equal(fs.existsSync(cacheDir), true);
});
