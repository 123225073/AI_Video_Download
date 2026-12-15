import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {operations,operationArgs} from '../cli/operations.mjs';
import {parseArgs} from '../cli/options.mjs';
import {archiveResult,assertArticleRecord,exportArticle} from '../electron/cli-articles.js';
import {articleURL} from '../electron/article-data.js';
import {decodeTranscript} from '../electron/transcription.js';

test('导入文稿拒绝受保护文件头、二进制和错误编码，不把内容带入报错', () => {
  assert.equal(decodeTranscript(Buffer.from('\ufeff中文测试')),'中文测试');
  for(const bytes of [Buffer.from('%TSD-Header-fixture'),Buffer.from('\ufeff%TSD-Header-fixture'),Buffer.from('fixture\0'),Buffer.from([0xff])]) {
    assert.throws(()=>decodeTranscript(bytes),e=>e.message.includes('UTF-8')&&!e.message.includes('fixture'));
  }
});

test('Agent catalog checks named arguments before opening the desktop service', () => {
  assert.deepEqual(operationArgs('articles-collect',{recordId:'r',ids:['a']}),['r',['a']]);
  assert.deepEqual(operationArgs('transcription-search',{query:''}),['',undefined]);
  assert.throws(()=>operationArgs('toString',{}));
  assert.throws(()=>operationArgs('articles-collect',{recordId:'r',ids:'a'}));
  assert.throws(()=>operationArgs('transcription-archive',{id:'t'}));
  assert.deepEqual(operationArgs('transcription-archive',{id:'t',draft:{title:'文稿'}}),['t',{title:'文稿'}]);
  assert.throws(()=>operationArgs('content-publish-submit',{id:'d'}));
  assert.throws(()=>operationArgs('articles-more',{recordId:'r',extra:true}));
  assert.throws(()=>parseArgs(['articles','https://example.org','--id','a']));
  assert.ok(Object.keys(operations).length > 80);
});

test('Agent article export keeps relative paths and reports missing assets', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'fengsha-cli-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const article = path.join(root,'source');
  fs.mkdirSync(path.join(article,'images'),{recursive:true});
  for (const name of ['article.md','article.txt','article.json','images/1.png']) fs.writeFileSync(path.join(article,name),'sample');
  fs.writeFileSync(path.join(article,'article.html'),'<img src="images/1.png">');
  const item = {directory:article,id:'a',title:'样例',status:'saved',assets:[{file:'images/1.png'}]};
  const center = {get:()=>item,record:{id:'r'}};
  const a = archiveResult(center,'a',root), b = archiveResult(center,'a',root);
  assert.notEqual(a.directory,b.directory);
  assert.equal(a.partial,false);
  assert.equal(fs.readFileSync(path.join(a.directory,'images/1.png'),'utf8'),'sample');
  item.media = [{file:'media/missing.mp4'}];
  assert.deepEqual(archiveResult(center,'a').missing,['media/missing.mp4']);
  assert.equal(archiveResult(center,'a').partial,true);
  assert.throws(()=>assertArticleRecord(center,'stale'));
});

test('Failed article recognition preserves the action and never collects a different item',async()=>{
  const url='https://mp.weixin.qq.com/s/example', id=articleURL(url).id;
  const center={start:async()=>({library:[],discovery:{id:'r',status:'needs-action',items:[{id,status:'failed',error:'需要登录'}]}}),
    collect:()=>assert.fail('must not collect')};
  const r=await exportArticle(center,url);
  assert.equal(r.partial,true);
  assert.equal(r.items[0].error,'需要登录');
});
