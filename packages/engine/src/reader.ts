// Reader mode: extract the main article from a parsed document.

import { QDocument, QElement, QNode, walkElements, ELEMENT_NODE, TEXT_NODE } from './dom';

export interface ReaderArticle {
  title: string;
  byline: string;
  siteName: string;
  contentHTML: string;
  text: string;
  wordCount: number;
  excerpt: string;
}

const UNLIKELY = /(^|[\s_-])(nav|menu|footer|header|sidebar|comment|comments|share|social|related|recommend|advert|ads|promo|banner|cookie|popup|modal|subscribe|newsletter|breadcrumb|pagination|widget|sponsor)([\s_-]|$)/i;
const POSITIVE = /(^|[\s_-])(article|content|post|entry|story|main|body|text)([\s_-]|$)/i;

const ALLOWED_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'em', 'strong', 'b', 'i',
  'a', 'img', 'figure', 'figcaption', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'mark', 'sup', 'sub', 'small', 'del', 'ins', 'q', 'cite', 'abbr',
]);
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'nav', 'aside', 'footer', 'form', 'button', 'input', 'select', 'textarea', 'iframe', 'svg', 'canvas', 'video', 'audio', 'object', 'embed']);

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, '&#39;');
}

function classAndId(el: QElement): string {
  return `${el.id} ${el.className}`;
}

function isHidden(el: QElement): boolean {
  if (el.hasAttribute('hidden')) return true;
  if ((el.getAttribute('aria-hidden') ?? '') === 'true') return true;
  const style = (el.getAttribute('style') ?? '').toLowerCase().replace(/\s+/g, '');
  return style.includes('display:none') || style.includes('visibility:hidden');
}

function scoreCandidate(el: QElement): number {
  let score = 0;
  let paragraphText = 0;
  let linkText = 0;
  let totalText = 0;
  walkElements(el, (d) => {
    if (d.tagName === 'p' || d.tagName === 'pre' || d.tagName === 'blockquote') paragraphText += d.textContent.trim().length;
    if (d.tagName === 'a') linkText += d.textContent.trim().length;
    totalText += d.textContent.trim().length;
  });
  if (paragraphText < 80) return 0;
  score += paragraphText;
  const linkDensity = totalText > 0 ? linkText / totalText : 1;
  score *= 1 - Math.min(0.9, linkDensity);
  const tag = el.tagName;
  if (tag === 'article') score *= 1.6;
  else if (tag === 'main') score *= 1.4;
  else if (tag === 'section' || tag === 'div') score *= 1;
  else score *= 0.3;
  const ci = classAndId(el);
  if (POSITIVE.test(ci)) score *= 1.25;
  if (UNLIKELY.test(ci)) score *= 0.2;
  // Prefer candidates that actually contain several paragraphs.
  const paragraphs = el.getElementsByTagName('p').length;
  score *= 1 + Math.min(0.5, paragraphs * 0.05);
  return score;
}

function serializeNode(node: QNode, baseUrl: string): string {
  if (node.nodeType === TEXT_NODE) {
    return escapeHtml((node as unknown as { data: string }).data.replace(/\s+/g, ' '));
  }
  if (node.nodeType !== ELEMENT_NODE) return '';
  const el = node as QElement;
  if (SKIP_TAGS.has(el.tagName) || isHidden(el)) return '';
  if (el.tagName === 'br') return '<br>';
  if (el.tagName === 'hr') return '<hr>';
  const inner = el.childNodes.map((c) => serializeNode(c, baseUrl)).join('');
  if (!ALLOWED_TAGS.has(el.tagName)) return inner;
  let attrs = '';
  if (el.tagName === 'a') {
    const href = el.getAttribute('href') ?? '';
    if (href) attrs += ` href="${escapeAttr(resolveMaybe(href, baseUrl))}"`;
  } else if (el.tagName === 'img') {
    const src = el.getAttribute('src') ?? '';
    attrs += ` src="${escapeAttr(resolveMaybe(src, baseUrl))}" alt="${escapeAttr(el.getAttribute('alt') ?? '')}"`;
    if (el.getAttribute('width')) attrs += ` width="${escapeAttr(el.getAttribute('width')!)}"`;
    if (el.getAttribute('height')) attrs += ` height="${escapeAttr(el.getAttribute('height')!)}"`;
    return `<img${attrs}>`;
  }
  return `<${el.tagName}${attrs}>${inner}</${el.tagName}>`;
}

type URLLike = new (input: string, base?: string) => { hostname: string; toString(): string };
function getURL(): URLLike | null {
  return (globalThis as { URL?: URLLike }).URL ?? null;
}

function resolveMaybe(url: string, base: string): string {
  if (!base) return url;
  const U = getURL();
  if (!U) return url;
  try {
    return new U(url, base).toString();
  } catch {
    return url;
  }
}

/** Extract the main article from a document. Returns null for non-article pages. */
export function extractReader(doc: QDocument, url = ''): ReaderArticle | null {
  if (!doc.body) return null;
  const root = doc.body;
  let best: QElement | null = null;
  let bestScore = 0;
  const consider = (el: QElement) => {
    if (isHidden(el) || SKIP_TAGS.has(el.tagName)) return;
    const s = scoreCandidate(el);
    if (s > bestScore) {
      bestScore = s;
      best = el;
    }
  };
  walkElements(root, (el) => {
    if (['article', 'main', 'section', 'div', 'td'].includes(el.tagName)) consider(el);
  });
  if (!best) {
    if (root.textContent.trim().length < 400) return null;
    best = root;
  }
  const chosen = best as QElement;
  // Trim link-heavy blocks and navigation inside the chosen container.
  const cleanedHTML = chosen.childNodes
    .map((c) => serializeNode(c, url))
    .join('')
    .trim();
  if (!cleanedHTML) return null;
  const text = chosen.textContent.replace(/\s+/g, ' ').trim();
  const wordCount = text ? text.split(/\s+/).length : 0;
  if (wordCount < 40) return null;
  const title = doc.title || chosen.querySelector('h1')?.innerText || '';
  let byline = '';
  for (const sel of ['[rel="author"]', '[class*="byline"]', '[class*="author"]', '[class*="meta"]']) {
    const b = chosen.querySelector(sel) ?? doc.querySelector(sel);
    if (b) {
      const t = b.innerText;
      if (t && t.length <= 120) {
        byline = t;
        break;
      }
    }
  }
  let siteName = '';
  const U = getURL();
  if (url && U) {
    try {
      siteName = new U(url).hostname.replace(/^www\./, '');
    } catch {
      siteName = '';
    }
  }
  return {
    title,
    byline,
    siteName,
    contentHTML: cleanedHTML,
    text,
    wordCount,
    excerpt: text.slice(0, 180) + (text.length > 180 ? '\u2026' : ''),
  };
}

/** Wrap an extracted article into a styled HTML document rendered by our engine. */
export function buildReaderPage(article: ReaderArticle, opts: { dark?: boolean; originalUrl?: string } = {}): string {
  const c = opts.dark
    ? { bg: '#1c1c1e', fg: '#ececf0', muted: '#9a9aa5', card: '#2c2c2e', line: '#3a3a3c', link: '#fbd020', accent: '#fbd020' }
    : { bg: '#f5f5f7', fg: '#1d1d1f', muted: '#6e6e73', card: '#ffffff', line: '#e3e3e8', link: '#0a6ebd', accent: '#0a84d6' };
  const byline = article.byline ? `<span>${escapeHtml(article.byline)}</span>` : '';
  const site = article.siteName ? `<span>${escapeHtml(article.siteName)}</span>` : '';
  const meta = [site, byline, `${article.wordCount} words`].filter(Boolean).join(' \u00b7 ');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(article.title)}</title><style>
  html, body { margin: 0; padding: 0; background-color: ${c.bg}; }
  body { color: ${c.fg}; font-family: Georgia, "Times New Roman", serif; font-size: 19px; line-height: 1.7; }
  .wrap { max-width: 720px; margin: 0 auto; padding: 48px 28px 80px 28px; }
  .top { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 13px; color: ${c.muted}; margin-bottom: 18px; padding-bottom: 14px; border-bottom: 1px solid ${c.line}; }
  .badge { display: inline-block; color: ${c.accent}; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; font-size: 11px; margin-right: 10px; }
  h1 { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 38px; line-height: 1.15; margin: 0 0 12px 0; font-weight: 800; color: ${c.fg}; }
  .meta { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 14px; color: ${c.muted}; margin-bottom: 30px; }
  p { margin: 0 0 22px 0; }
  h2, h3 { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.25; margin: 34px 0 12px 0; }
  h2 { font-size: 28px; } h3 { font-size: 22px; }
  a { color: ${c.link}; text-decoration: underline; }
  img { max-width: 100%; height: auto; border-radius: 12px; margin: 10px 0 22px 0; display: block; }
  figure { margin: 24px 0; } figcaption { font-family: system-ui, sans-serif; font-size: 13px; color: ${c.muted}; margin-top: 6px; }
  blockquote { margin: 24px 0; padding: 4px 0 4px 22px; border-left: 4px solid ${c.accent}; color: ${c.fg}; font-style: italic; }
  pre { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 14px; line-height: 1.55; background-color: ${c.card}; border: 1px solid ${c.line}; border-radius: 10px; padding: 16px; white-space: pre-wrap; overflow-wrap: break-word; margin: 22px 0; }
  code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 15px; background-color: ${c.card}; border: 1px solid ${c.line}; border-radius: 5px; padding: 1px 5px; }
  pre code { border: none; padding: 0; background-color: transparent; font-size: 14px; }
  ul, ol { margin: 0 0 22px 0; padding-left: 28px; } li { margin-bottom: 8px; }
  hr { border: none; border-top: 1px solid ${c.line}; margin: 34px 0; }
  table { border-collapse: collapse; width: 100%; margin: 22px 0; font-family: system-ui, sans-serif; font-size: 15px; }
  th, td { border: 1px solid ${c.line}; padding: 8px 10px; text-align: left; vertical-align: top; } th { background-color: ${c.card}; }
  mark { background-color: ${c.accent}; color: #1c1c1e; }
  .kicker { color: ${c.muted}; font-family: system-ui, sans-serif; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 8px; }
  .divider { height: 1px; background-color: ${c.line}; margin: 30px 0; }
  </style></head><body><div class="wrap">
  <div class="top"><span class="badge">Reader mode</span><span>${escapeHtml(article.siteName || 'Quadton Browser')}</span></div>
  <div class="kicker">${escapeHtml(article.excerpt.slice(0, 64))}${article.excerpt.length > 64 ? '\u2026' : ''}</div>
  <h1>${escapeHtml(article.title)}</h1>
  <div class="meta">${meta}</div>
  <div class="divider"></div>
  <div class="article">${article.contentHTML}</div>
  </div></body></html>`;
}
