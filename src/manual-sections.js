import { marked } from 'marked';

export function anchor(title) {
  return title.toLowerCase().trim().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g,'-');
}

export function manualSections(text) {
  const chapters = [];
  const slugs = new Set();
  let chapter;
  for (const token of marked.lexer(text)) {
    if (token.type === 'heading') {
      if (token.depth === 1) continue;
      const base = anchor(token.text);
      let slug = base, n = 1;
      while (slugs.has(slug)) slug = base + '-' + n++;
      token.slug = slug;
      slugs.add(slug);
      if (token.depth === 2) {
        chapter = { title:token.text, slug, blocks:[], search:token.text.toLowerCase(), index:chapters.length };
        chapters.push(chapter);
        continue;
      }
    }
    if (chapter) {
      chapter.blocks.push(token);
      chapter.search += '\n' + token.raw.toLowerCase();
    }
  }
  if (!chapters.length) throw Error('未找到可读章节');
  return chapters;
}

export function agentInstructions(chapters) {
  const chapter = chapters.find(c => c.title === 'CLI 与 Agent');
  return chapter?.blocks.find(t => t.type === 'code' && t.lang === 'text')?.text;
}

export function manualImage(folder, name) {
  if (!/^images\/[\p{L}\p{N}._ -]+\.(png|jpg|jpeg|webp|svg)$/iu.test(name)) return null;
  return folder + encodeURIComponent(name.slice('images/'.length));
}

export function findChapter(chapters, hash) {
  let slug;
  try { slug = decodeURIComponent(hash.split('#')[1] || '').toLowerCase(); } catch { return null; }
  const chapter = chapters.find(c => c.slug === slug || c.blocks.some(t => t.slug === slug));
  return chapter ? {chapter, slug} : null;
}
