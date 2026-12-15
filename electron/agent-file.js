import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const problem = (code, message) => Object.assign(Error(message), { code });

export function localOutput(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || dir.includes('\0') ||
      (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(dir) || dir.slice(2).includes(':')))) {
    throw problem('OUTPUT_INVALID', '请指定本机保存目录');
  }
  return path.resolve(dir);
}

export function localDirectory(dir) {
  const resolved = localOutput(dir);
  for (let parent = resolved; ; parent = path.dirname(parent)) {
    const stat = fs.lstatSync(parent, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw problem('OUTPUT_INVALID', '请指定本机文件夹，不能使用文件或目录链接');
    if (parent === path.dirname(parent)) return resolved;
  }
}

function unchanged(before, after) {
  return after.isFile() && before.size === after.size && before.mtimeMs === after.mtimeMs &&
    before.ino === after.ino && before.dev === after.dev && before.ctimeMs === after.ctimeMs;
}

async function checksum(file, before, signal) {
  const hash = createHash('sha256');
  const reader = fs.createReadStream(file, { signal });
  for await (const chunk of reader) hash.update(chunk);
  if (!unchanged(before, await fs.promises.lstat(file))) throw problem('FILE_CHANGED', '文件在校验过程中发生变化，请稍后重新查询');
  return hash.digest('hex');
}

// Remember the exact file written by the download engine. On a later poll
// another valid video with the same byte count must never be handed off.
export async function downloadedDigest(record, signal) {
  const stat = await fs.promises.lstat(record.filePath);
  if (!stat.isFile() || stat.size !== record.size) throw Error('INVALID_MEDIA 下载文件已变化');
  return checksum(record.filePath, stat, signal);
}

async function copyForAgent(source, directory, digest, size, signal) {
  // A request can join an existing download which saved to a different
  // folder. Materialize a predictable local copy, never overwrite a file.
  localDirectory(directory);
  const dest = path.join(directory, 'fengsha-' + digest + path.extname(source).toLowerCase());
  signal.throwIfAborted();
  await fs.promises.mkdir(directory, { recursive: true });
  try { await fs.promises.copyFile(source, dest, fs.constants.COPYFILE_EXCL); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = await fs.promises.lstat(dest);
  if (!stat.isFile() || stat.size !== size || await checksum(dest, stat, signal) !== digest) {
    throw problem('OUTPUT_CONFLICT', '目标目录存在不同内容或文件仍在写入，已保留原文件，请重新查询或更换目录');
  }
  return dest;
}

export async function verifiedVideo(record, engine, output, deadline) {
  const source = record?.filePath;
  if (!source || !path.isAbsolute(source) || !/\.(mp4|webm|mkv|mov|m4v|flv|ts|m2ts|avi|mpg|mpeg|3gp)$/i.test(source)) {
    throw problem('FILE_INVALID', '当前记录没有可交接的本地视频，请检查媒体库');
  }
  localOutput(source);
  localDirectory(path.dirname(source));
  const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
  const stat = await fs.promises.lstat(source);
  if (!stat.isFile() || !stat.size || (record.size && stat.size !== record.size)) {
    throw problem('FILE_CHANGED', '视频大小已变化或文件不可用，请核对媒体库');
  }
  let info;
  try { info = await engine.verify(source, signal); }
  catch (error) {
    if (!unchanged(stat, await fs.promises.lstat(source))) throw problem('FILE_CHANGED', '视频在检查时被其他程序改写，请稍后重新查询');
    throw error;
  }
  if (info.size !== stat.size) throw problem('FILE_CHANGED', '视频校验结果发生变化');
  const sha256 = await checksum(source, stat, signal);
  if (record.sha256 && sha256 !== record.sha256) throw problem('FILE_CHANGED', '文件内容与下载时不符，请核对媒体库');
  const filePath = output && path.relative(path.dirname(source), output) !== ''
    ? await copyForAgent(source, output, sha256, stat.size, signal) : source;
  signal.throwIfAborted();
  return { filePath, sha256, size: stat.size, duration: info.duration, height: info.height };
}
