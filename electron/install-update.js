import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Keep the companion outside the directory NSIS replaces. It can only proceed
// after an explicit commit from the parent, followed by normal desktop exit.
export async function prepareInstall(file, release, executable, resources = process.resourcesPath) {
  if (process.platform !== 'win32' || path.basename(executable) !== 'FengshaVideoDownloader.exe')
    throw Error('请在已安装的 Windows 桌面版中更新');
  const folder = path.dirname(file);
  const directory = path.dirname(folder);
  const source = path.join(resources,'bin','collector','update-installer.exe');
  const helper = path.join(directory,'update-installer.exe');
  const temp = path.join(folder,'helper.tmp');
  fs.copyFileSync(source,temp,fs.constants.COPYFILE_EXCL);
  try {
    if (!fs.readFileSync(source).equals(fs.readFileSync(temp))) throw Error('更新组件复制失败');
    fs.renameSync(temp,helper);
  } finally { fs.rmSync(temp,{force:true}); }
  const child = spawn(helper,[executable,file,release.version,release.sha256,String(release.size),String(process.pid)],{
    cwd:directory, windowsHide:true, detached:true, stdio:'ignore'
  });
  let failed = false;
  child.on('error', () => { failed = true; });
  child.unref();
  const flag = path.join(folder,'install-' + child.pid);
  for (let i = 0; i < 150 && !failed && child.exitCode === null; i++) {
    if (fs.existsSync(flag + '.waiting')) {
      fs.unlinkSync(flag + '.waiting');
      return () => {
        if (failed || child.exitCode !== null) throw Error('更新进程已退出');
        fs.writeFileSync(flag + '.ready','',{flag:'wx'});
      };
    }
    await delay(100);
  }
  throw Error('无法启动更新，请用原快捷方式打开已安装的程序，或手动安装');
}

// NSIS replaces the program tree, so custom download locations inside it are unsafe.
export function unsafeLocation(executable, data, store) {
  const root = path.dirname(executable);
  const inside = location => {
    if (!location || !path.isAbsolute(location)) return false;
    const rel = path.relative(root,location);
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
  };
  return inside(data) || inside(store.settings().savePath) ||
    store.list('media').some(m => inside(m.filePath) && fs.existsSync(m.filePath)) ||
    store.list('task').some(t => inside(t.options?.savePath) || inside(t.filePath) && fs.existsSync(t.filePath));
}

export function backupDatabases(data, version) {
  const parent = path.join(path.dirname(data), '升级备份');
  fs.mkdirSync(parent,{recursive:true});
  const backup = fs.mkdtempSync(path.join(parent, version + '升级前-'));
  for (const relative of ['library.sqlite',path.join('文章中心','library.sqlite')]) {
    const source = path.join(data, relative);
    if (!fs.existsSync(source)) continue;
    const target = path.join(backup,relative);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);
    if (fs.statSync(target).size !== fs.statSync(source).size) throw Error('资料备份未完成');
  }
  return backup;
}
