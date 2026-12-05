import fs from 'node:fs';
import path from 'node:path';
import {articleURL} from './article-data.js';

export function articleView(view, selected) {
  const d = view.discovery;
  const items = (d?.items || []).map(({id, title, author, status, savedId, error}) =>
    ({id, title, author, status, savedId, error}));
  const failed = new Set(['failed', 'partial', 'interrupted', 'cancelled']);
  const relevant = selected ? items.filter(i => selected.includes(i.id)) : items;
  return {busy: view.busy, directory: view.directory, recordId: d?.id, status: d?.status,
    message: d?.message, action: d?.action, complete: d?.complete, items,
    partial: !!d && (['needs-action', 'failed', 'interrupted'].includes(d.status) || relevant.some(i => failed.has(i.status))),
    library: view.library.map(({id, title, author, status, directory, savedImages, savedMedia}) =>
      ({id, title, author, status, directory, savedImages, savedMedia}))};
}

export function archiveResult(center, id, output) {
  const a = center.get(id);
  let directory = a.directory;
  const entries = [...new Set(['article.html','article.json','article.md','article.txt',
    ...(a.assets || []).map(x => x.file), ...(a.media || []).map(x => x.file).filter(Boolean)])];
  const missing = [];
  for (const file of entries) {
    const target = path.resolve(directory, file);
    const relative = path.relative(path.resolve(directory), target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('归档文件路径无效');
    if (!fs.statSync(target, {throwIfNoEntry:false})?.isFile()) missing.push(file);
  }
  if (missing.includes('article.html')) throw Error('离线网页已移动，请重新采集');
  if (output) {
    fs.mkdirSync(output, {recursive:true});
    const destination = fs.mkdtempSync(path.join(output, 'article-'));
    try {
      for (const file of entries.filter(f => !missing.includes(f))) {
        const target = path.join(destination, file);
        fs.mkdirSync(path.dirname(target), {recursive:true});
        fs.copyFileSync(path.join(directory,file), target, fs.constants.COPYFILE_EXCL);
      }
    } catch (error) {
      fs.rmSync(destination,{recursive:true, force:true});
      throw error;
    }
    directory = destination;
  }
  return {id, title:a.title, status:a.status, partial:a.status !== 'saved' || missing.length > 0,
    directory, html:path.join(directory,'article.html'), images:a.assets?.length || 0,
    media:(a.media || []).filter(x => x.file).length, failures:a.failures || [], missing};
}

export async function exportArticle(center, url, output) {
  const target = articleURL(url);
  const recognized = await center.start({mode:'links',platform:target.platform,input:target.url});
  const d = recognized.discovery, item = d.items.find(i => i.id === target.id);
  if (!item || item.status !== 'identified' || d.status !== 'ready') return {...articleView(recognized), partial:true};
  assertArticleRecord(center, d.id);
  const collected = await center.collect([item.id]);
  const saved = collected.discovery.items.find(i => i.id === item.id);
  if (!saved?.savedId || !['saved','partial'].includes(saved.status)) return {...articleView(collected), partial:true};
  return archiveResult(center, saved.savedId, output);
}

export function assertArticleRecord(center, recordId) {
  if (!recordId || center.record?.id !== recordId) throw Error('文章清单已切换，请重新查询 articles-list');
}
