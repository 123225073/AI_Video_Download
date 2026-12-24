import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const LIBPAG_URL_RE = /https:\/\/res\.wx\.qq\.com\/t\/wx_fed\/cdn_libs\/res\/libpag\/[^/\s"'<>]+\/libpag(?:\.min)?\.js/i;
const SIMPLE_CACHE_RE = /^[0-9a-f]{16}_0$/;
// A standalone mini app can keep WeChatAppEx alive for days. The primary
// client and the actual cache lock must both be gone before any backup.
export function hasWeChatMainProcess(stdout) {
  const rows=String(stdout||'').split(/\r?\n/).map(line=>/^"([^"]+)","\d+"/.exec(line.trim())).filter(Boolean);
  return !rows.length || rows.some(row=>/^(weixin|wechat)\.exe$/i.test(row[1]));
}

export function defaultLiteAppProfilesRoot(appData = process.env.APPDATA || '') {
  if (!appData) return '';
  return path.join(appData, 'Tencent', 'xwechat', 'radium', 'web', 'profiles');
}

export function isWeChatProcessRunning() {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise(resolve => {
    execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 4000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(true); // Fail safe: assume running so we never touch locked cache.
      resolve(hasWeChatMainProcess(stdout));
    });
  });
}

// FileShare.None is a read-only occupancy test. Only a sharing violation
// counts as a lock; permission failures and missing indexes are inconclusive.
export function cacheFilesBusy(dir) {
  if(process.platform!=='win32')return Promise.resolve(null);
  const script=[
    '$ErrorActionPreference="Stop"',
    'foreach($name in "index","data_0","data_1","data_2","data_3"){',
    '  $file=Join-Path $env:FENGSHA_CACHE_CHECK $name',
    '  if($name -ne "index" -and ![IO.File]::Exists($file)){continue}',
    '  try{$probe=[IO.File]::Open($file,"Open","Read","None");$probe.Dispose()}',
    '  catch{if(($_.Exception.GetBaseException().HResult -band 65535) -eq 32){exit 32};exit 2}',
    '};exit 0'
  ].join('\n');
  return new Promise(resolve=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:4000,env:{...process.env,FENGSHA_CACHE_CHECK:dir}},
    error=>resolve(!error?false:error.code===32?true:null)));
}

function safeDirectory(dir) {
  try {
    const st = fs.lstatSync(dir);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch { return false; }
}

function fileContainsLibpagUrl(filePath, maxBytes = 16 * 1024 * 1024) {
  try {
    const st = fs.lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size < 24 || st.size > maxBytes) return false;
    const text = fs.readFileSync(filePath).toString('latin1');
    return LIBPAG_URL_RE.test(text);
  } catch { return false; }
}

export function cacheDirHasLibpag(cacheDir) {
  if (!safeDirectory(cacheDir)) return false;
  let entries;
  try { entries = fs.readdirSync(cacheDir); } catch { return false; }
  // 1. Chromium Blockfile layout on Windows (index + data_0..data_3)
  if (entries.includes('index')) {
    for (const name of entries) {
      if (/^data_[0-9]+$/.test(name) && fileContainsLibpagUrl(path.join(cacheDir, name))) return true;
    }
  }
  // 2. Chromium Simple Cache layout (*_0 header carries key URL)
  for (const name of entries) {
    if (!SIMPLE_CACHE_RE.test(name)) continue;
    try {
      const fp = path.join(cacheDir, name);
      const st = fs.lstatSync(fp);
      if (!st.isFile() || st.isSymbolicLink() || st.size < 24) continue;
      const fd = fs.openSync(fp, 'r');
      try {
        const buf = Buffer.alloc(Math.min(st.size, 4096));
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        if (LIBPAG_URL_RE.test(buf.subarray(0, n).toString('latin1'))) return true;
      } finally { fs.closeSync(fd); }
    } catch {}
  }
  return false;
}

export async function inspectLiteAppSdkCache({ profilesRoot = defaultLiteAppProfilesRoot(), isRunning = isWeChatProcessRunning } = {}) {
  const matchedDirs = [];
  if (profilesRoot && safeDirectory(profilesRoot)) {
    let profiles = [];
    try { profiles = fs.readdirSync(profilesRoot); } catch {}
    for (const profile of profiles) {
      const profileDir = path.join(profilesRoot, profile);
      if (!safeDirectory(profileDir) || !safeDirectory(path.join(profileDir,'Cache'))) continue;
      const cacheDir = path.join(profileDir, 'Cache', 'Cache_Data');
      if (cacheDirHasLibpag(cacheDir)) matchedDirs.push(cacheDir);
    }
  }
  const wechatRunning = matchedDirs.length ? await isRunning() : false;
  return { matchedDirs, wechatRunning };
}

function cacheIdentity(root,dir) {
  const profile=path.dirname(path.dirname(dir));
  if(!root || !/^multitab_[^\\/]+$/i.test(path.basename(profile)) ||
    path.dirname(profile)!==root || dir!==path.join(profile,'Cache','Cache_Data') ||
    ![root,profile,path.dirname(dir),dir].every(safeDirectory))return null;
  try {
    const index=fs.lstatSync(path.join(dir,'index'),{bigint:true});
    if(!index.isFile()||index.isSymbolicLink())return null;
    const stat=fs.lstatSync(dir,{bigint:true});
    return [stat.dev,stat.ino,stat.birthtimeNs,index.ino,index.birthtimeNs].join(':');
  } catch {return null;}
}

export async function prepareLiteAppSdkCache({
  profilesRoot=defaultLiteAppProfilesRoot(), isRunning=isWeChatProcessRunning,
  cacheBusy=cacheFilesBusy, previous=null, signal
}={}) {
  const result=(status,extra={})=>({status,cleaned:0,backupDirs:[],...extra});
  signal?.throwIfAborted();
  if(!previous){
    const {matchedDirs,wechatRunning}=await inspectLiteAppSdkCache({profilesRoot,isRunning});
    if(!matchedDirs.length)return result('clean');
    if(!wechatRunning)return result('detected');
    const active=[];
    for(const dir of matchedDirs){
      signal?.throwIfAborted();
      const key=cacheIdentity(profilesRoot,dir);
      if(!key)continue;
      const locked=await cacheBusy(dir);
      if(locked===null)return result('detected');
      if(locked===true)active.push({dir,key});
    }
    return active.length===1?result('in-use',active[0]):result('detected');
  }
  // Never re-scan all profiles on a timer. Only handle a single profile
  // observed in use during this lease, after a voluntary desktop client exit.
  if(!['in-use','releasing'].includes(previous.status)||await isRunning())return previous;
  const {dir,key}=previous;
  if(!key||cacheIdentity(profilesRoot,dir)!==key)return result('unavailable');
  const busy=await cacheBusy(dir);
  signal?.throwIfAborted();
  if(busy!==false)return busy===true?{...previous,status:'releasing'}:result('unavailable');
  if(await isRunning())return previous;
  signal?.throwIfAborted();
  if(cacheIdentity(profilesRoot,dir)!==key||!cacheDirHasLibpag(dir))return result('unavailable');
  const backupRoot=path.join(path.dirname(path.dirname(dir)),'wxchannels-liteapp-sdk-backup');
  try {
    if(!fs.existsSync(backupRoot))fs.mkdirSync(backupRoot);
    if(!safeDirectory(backupRoot))return result('unavailable');
    const targetDir=fs.mkdtempSync(path.join(backupRoot,'fengsha-'+Date.now()+'-'));
    if(!safeDirectory(targetDir)||cacheIdentity(profilesRoot,dir)!==key)return result('unavailable');
    fs.renameSync(dir,path.join(targetDir,'Cache_Data'));
    return result('cleaned',{cleaned:1,backupDirs:[targetDir]});
  } catch {return result('unavailable');}
}
