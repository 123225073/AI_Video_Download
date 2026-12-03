// Runs in the article page. Only copy passive elements and their visual properties.
// Build nodes in a detached document so reading lazy images never starts a second load.
export function captureArticleLayout(root) {
  const doc = document.implementation.createHTMLDocument('');
  const images = [], media = [];
  const tags = new Set('section div article span p br hr h1 h2 h3 h4 h5 h6 a strong b em i u s sup sub small blockquote pre code ul ol li table caption thead tbody tfoot tr th td colgroup col figure figcaption img ruby rt details summary'.split(' '));
  const drop = new Set('script style noscript link base meta form input button object embed template'.split(' '));
  const svgTags = new Set('svg g path rect circle ellipse line polyline polygon text tspan foreignObject'.split(' '));
  const url = value => {
    if (!value) return '';
    try {
      const u = new URL(value, location.href);
      if (['https:', 'http:'].includes(u.protocol) && !u.username && !u.password) return u.href;
    } catch {}
    return '';
  };
  const asset = value => {
    const source = url(value);
    if (!source) return -1;
    let index = images.indexOf(source);
    if (index < 0) index = images.push(source) - 1;
    return index;
  };
  const visual = /^(?:display|position|top|bottom|left|right|float|clear|vertical-align|box-sizing|(?:min-|max-)?(?:width|height)|margin(?:-.+)?|padding(?:-.+)?|border(?:-.+)?|color|background-(?:color|size|position|repeat)|font(?:-.+)?|line-height|letter-spacing|text-(?:align|indent|decoration|shadow)|white-space|overflow(?:-[xy])?|word-break|transform(?:-origin)?|align-.+|justify-.+|flex(?:-.+)?|grid(?:-.+)?|gap|box-shadow|opacity|list-style-type|aspect-ratio|object-fit)$/;
  function copy(node) {
    if (node.nodeType === 3) return doc.createTextNode(node.textContent);
    if (node.nodeType !== 1 || drop.has(node.localName)) return null;
    const tag = node.localName, css = getComputedStyle(node);
    if (node !== root && (node.hidden || css.display === 'none')) return null;
    const vector = node.namespaceURI === 'http://www.w3.org/2000/svg';
    if (vector && !svgTags.has(tag)) return null;
    const kind = /^(video|iframe|mpvideo|mp-common-videosnap|mpvideosnap|mpvoice|audio|wxopen|mp-miniprogram)$/.test(tag);
    const out = vector ? doc.createElementNS(node.namespaceURI, tag)
      : doc.createElement(kind ? 'span' : tags.has(tag) ? tag : 'div');
    for (const prop of node.style || []) {
      const value = node.style.getPropertyValue(prop);
      if (visual.test(prop) && !/url\s*\(|var\s*\(|image-set\s*\(/i.test(value) && !(prop === 'position' && /fixed|sticky/.test(value))) out.style.setProperty(prop, value);
    }
    // A template may put layout on a CSS class instead of in the style attribute.
    if (node.classList.length && node !== root) {
      for (const prop of ['display','text-decoration-line','vertical-align','padding','margin','border','border-radius','box-sizing','align-items','justify-content','flex-direction','gap','background-size','background-position','background-repeat']) {
        if (!out.style.getPropertyValue(prop)) out.style.setProperty(prop, css.getPropertyValue(prop));
      }
      if (css.position === 'absolute' || css.position === 'relative') {
        out.style.position = css.position;
        for (const prop of ['top','right','bottom','left']) if (css[prop] !== 'auto') out.style.setProperty(prop, css[prop]);
      }
      if (!out.style.width && node.clientWidth && node.clientWidth < node.parentElement.clientWidth && css.width !== 'auto') {
        out.style.width = css.width;
        out.style.maxWidth ||= '100%';
      }
    }
    if (node === root) {
      out.style.removeProperty('visibility');
      out.style.removeProperty('opacity');
      out.style.removeProperty('display');
    }
    for (const prop of ['color','font-size','font-weight','text-align','line-height']) {
      if (!out.style.getPropertyValue(prop) && (node === root || css.getPropertyValue(prop) !== getComputedStyle(node.parentElement).getPropertyValue(prop))) out.style.setProperty(prop, css.getPropertyValue(prop));
    }
    if (css.backgroundColor !== 'rgba(0, 0, 0, 0)') out.style.backgroundColor = css.backgroundColor;
    const background = css.backgroundImage.match(/^url\(["']?(.*?)["']?\)$/i);
    if (background) {
      const index = asset(background[1]);
      if (index >= 0) out.setAttribute('data-local-bg', index);
    } else if (/^(?:repeating-)?(?:linear|radial)-gradient\(/.test(css.backgroundImage) && !/url\(/i.test(css.backgroundImage)) out.style.backgroundImage = css.backgroundImage;
    for (const name of ['width','height','colspan','rowspan','start']) {
      const value = node.getAttribute(name);
      if (value && /^\d+(?:\.\d+)?%?$/.test(value)) out.setAttribute(name, value);
    }
    if (vector) {
      for (const name of ['viewBox','preserveAspectRatio','d','x','y','x1','x2','y1','y2','cx','cy','r','rx','ry','points','fill','stroke','stroke-width','transform']) {
        const value = node.getAttribute(name);
        if (value && !/url\s*\(/i.test(value)) out.setAttribute(name, value);
      }
    }
    if (tag === 'a') {
      const href = url(node.getAttribute('href') || node.getAttribute('data-link'));
      if (href) out.setAttribute('href', href);
    }
    if (tag === 'img') {
      out.setAttribute('alt', node.alt || '文章图片');
      const index = asset(node.getAttribute('data-src') || node.currentSrc || node.getAttribute('src'));
      if (index >= 0) out.setAttribute('data-local-img', index);
      if (!out.style.width && !out.hasAttribute('width') && css.width.endsWith('px') && node.getBoundingClientRect().width > 0) out.style.width = css.width;
      return out;
    }
    if (kind) {
      let player = node.matches('video,audio') ? node : node.querySelector('video,audio');
      if (!player && tag === 'iframe') {
        try { player = node.contentDocument?.querySelector('video,audio'); } catch {}
      }
      const source = [player?.currentSrc, player?.getAttribute('src'), player?.querySelector('source')?.src, node.getAttribute('data-mp4-url'), node.getAttribute('data-video-url'), /\.(?:mp4|webm|mp3|m4a)(?:[?#]|$)/i.test(node.getAttribute('data-src') || node.getAttribute('src') || '') ? (node.getAttribute('data-src') || node.getAttribute('src')) : ''].map(url).find(Boolean) || '';
      const label = tag === 'audio' || tag === 'mpvoice' ? '音频' : /miniprogram|wxopen/.test(tag) ? '小程序' : '视频';
      const poster = asset(player?.poster || node.getAttribute('data-cover') || node.getAttribute('cover'));
      const index = media.push({source, label, poster}) - 1;
      // A known empty marker; source page attributes and scripts are never copied.
      const marker = doc.createElement('template');
      marker.setAttribute('data-local-media', index);
      return marker;
    }
    for (const child of node.childNodes) {
      const result = copy(child);
      if (result) out.append(result);
    }
    return out;
  }
  return {markup:copy(root).outerHTML, images, media};
}
