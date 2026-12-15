import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { marked } from 'marked';
import { agentInstructions, manualImage, manualSections, findChapter } from '../src/manual-sections.js';

const read = name => fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
const pkg = JSON.parse(read('package.json'));
const manual = read('docs/使用说明.md');


test('CLI 指令、界面及安装包共用一份手册，每个内部跳转和配图都有效',()=>{
  assert.ok(manual.startsWith('# 风沙全平台视频下载器 '+pkg.version));
  const chapters = manualSections(manual);
  assert.equal(chapters[1].title,'CLI 与 Agent');
  const prompt=agentInstructions(chapters);
  assert.ok(prompt.includes('CliPath') && prompt.includes('快捷方式'));
  assert.doesNotMatch(prompt,/[a-z]:[\\/]|CLI_PATH|node_modules|process\.cwd|fengsha\.mjs/i);
  assert.match(prompt,/默认复用/);
  const installer=read(pkg.build.nsis.include);
  const registryKey='Software\\Fengsha\\VideoDownloader';
  assert.ok(installer.includes(registryKey) && prompt.includes(registryKey));
  assert.ok(installer.includes('WriteRegStr HKCU') && installer.includes('DeleteRegValue HKCU'));
  assert.ok(manual.includes('function Find-FengshaVideoCli') && manual.includes('$cli = Find-FengshaVideoCli'));
  assert.doesNotMatch(manual,/[a-z]:\\(?:用户|视频|文章|离线|9005)|\.\x5cfengsha-cli\.cmd /i);
  assert.match(prompt,/fetch --input -/);
  assert.match(prompt,/data\.ready/);
  assert.ok(!prompt.includes('--guest'));
  assert.ok(chapters.some(c=>c.search.includes('--guest')));
  assert.ok(chapters.some(c=>c.search.includes('youtube 登录')));
  const images=new Set();
  marked.walkTokens(marked.lexer(manual),token=>{
    if (token.type==='link' && token.href.startsWith('#')) assert.ok(findChapter(chapters,token.href),token.href);
    if (token.type==='image') {
      assert.ok(manualImage('file:///images/',token.href));
      assert.ok(fs.statSync(new URL('../docs/'+token.href,import.meta.url)).size>0);
      images.add(token.href.slice(7));
    }
  });
  const resources=pkg.build.extraResources;
  assert.deepEqual(resources.filter(r=>r.from.startsWith('docs/')&&r.from.endsWith('.md')).map(r=>r.to),['使用说明.md']);
  assert.deepEqual(resources.find(r=>r.to==='images').filter,[...images].sort());
});

test('手册禁用远程图片与目录穿越，遇到损坏的章节链接不会崩溃',()=>{
  const base='file:///images/';
  for(const href of ['https://example.invalid/a.png','images/../a.jpg','images/a.png?file=x','images/%2e%2e.png','images/x.html'])
    assert.equal(manualImage(base,href),null);
  assert.equal(findChapter([], '#%FA'),null);
  assert.throws(()=>manualSections('missing chapters'));
});
