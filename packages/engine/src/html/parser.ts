// HTML tree builder with error recovery. Builds a QDocument incrementally.

import { QComment, QDocument, QDocumentType, QElement, QNode, QText, isElement } from '../dom';
import { HTMLToken, HTMLTokenizer, VOID_ELEMENTS } from './tokenizer';

const HEAD_TAGS = new Set(['base', 'basefont', 'bgsound', 'link', 'meta', 'title', 'noscript', 'noframes', 'style', 'script', 'template']);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const P_CLOSERS = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'dialog', 'div', 'dl', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu',
  'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);
const LIST_SCOPE = new Set(['ul', 'ol', 'menu', 'table', 'td', 'th', 'body', 'html']);
const TABLE_SECTIONS = new Set(['thead', 'tbody', 'tfoot']);
const FORMATTING = new Set(['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u']);
const TABLE_SCOPE = new Set(['table', 'html', 'template']);

type InsertionMode = 'beforeHtml' | 'beforeHead' | 'inHead' | 'afterHead' | 'inBody';

export interface ParseOptions {
  /** Called after each push() so callers can stream-render. */
  onProgress?: (doc: QDocument) => void;
}

export class HTMLParser {
  readonly document = new QDocument();
  readonly tokenizer = new HTMLTokenizer();
  private stack: QElement[] = [];
  private mode: InsertionMode = 'beforeHtml';
  private htmlEl: QElement | null = null;
  private headEl: QElement | null = null;
  private bodyEl: QElement | null = null;
  private opts: ParseOptions;

  constructor(opts: ParseOptions = {}) {
    this.opts = opts;
  }

  /** Feed a chunk of HTML. Returns the current document. */
  push(chunk: string): QDocument {
    this.process(this.tokenizer.write(chunk));
    this.opts.onProgress?.(this.document);
    return this.document;
  }

  /** Signal end of input. Returns the finished document. */
  end(): QDocument {
    this.process(this.tokenizer.end());
    this.finish();
    this.opts.onProgress?.(this.document);
    return this.document;
  }

  private process(tokens: HTMLToken[]): void {
    for (const token of tokens) {
      let guard = 0;
      let current: HTMLToken | null = token;
      // Reprocessing happens at most a few times per token.
      while (current && guard++ < 8) {
        current = this.handle(current);
      }
    }
  }

  // ---- tree helpers -------------------------------------------------------

  private currentParent(): QNode {
    return this.stack.length ? this.stack[this.stack.length - 1] : this.document;
  }

  private ensureHtml(): QElement {
    if (!this.htmlEl) {
      this.htmlEl = new QElement('html');
      this.document.appendChild(this.htmlEl);
    }
    return this.htmlEl;
  }

  private ensureHead(): QElement {
    const html = this.ensureHtml();
    if (!this.headEl) {
      this.headEl = new QElement('head');
      html.appendChild(this.headEl);
    }
    return this.headEl;
  }

  private ensureBody(): QElement {
    const html = this.ensureHtml();
    if (!this.headEl) {
      this.headEl = new QElement('head');
      html.insertBefore(this.headEl, null);
    }
    if (!this.bodyEl) {
      this.bodyEl = new QElement('body');
      const firstOther = html.children.find((c) => c !== this.headEl);
      if (firstOther) html.insertBefore(this.bodyEl, firstOther);
      else html.appendChild(this.bodyEl);
    }
    return this.bodyEl;
  }

  private mergeAttrs(el: QElement, attrs: [string, string][]): void {
    for (const [k, v] of attrs) {
      if (!(k in el.attributes)) el.attributes[k] = v;
    }
  }

  private insertElement(tag: string, attrs: [string, string][], push: boolean): QElement {
    const el = new QElement(tag, Object.fromEntries(attrs));
    this.currentParent().appendChild(el);
    if (push) this.stack.push(el);
    return el;
  }

  private closeTagInScope(tag: string, boundaries: Set<string>): boolean {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const t = this.stack[i].tagName;
      if (t === tag) {
        this.stack.length = i;
        return true;
      }
      if (boundaries.has(t)) return false;
    }
    return false;
  }

  private closeNearest(tag: string, boundaries: Set<string>): boolean {
    return this.closeTagInScope(tag, boundaries);
  }

  private generateImpliedEndTags(except: string): void {
    const implied = new Set(['dd', 'dt', 'li', 'option', 'optgroup', 'p', 'rb', 'rp', 'rt', 'rtc']);
    while (this.stack.length) {
      const t = this.stack[this.stack.length - 1].tagName;
      if (t !== except && implied.has(t)) this.stack.pop();
      else break;
    }
  }

  // ---- token handlers -----------------------------------------------------

  private handle(token: HTMLToken): HTMLToken | null {
    switch (this.mode) {
      case 'beforeHtml':
        return this.inBeforeHtml(token);
      case 'beforeHead':
        return this.inBeforeHead(token);
      case 'inHead':
        return this.inHead(token);
      case 'afterHead':
        return this.inAfterHead(token);
      case 'inBody':
        return this.inBody(token);
    }
  }

  private inBeforeHtml(token: HTMLToken): HTMLToken | null {
    if (token.type === 'doctype') {
      this.document.appendChild(new QDocumentType(token.name));
      return null;
    }
    if (token.type === 'comment') {
      this.document.appendChild(new QComment(token.data));
      return null;
    }
    if (token.type === 'text' && /^\s*$/.test(token.data)) return null;
    if (token.type === 'startTag' && token.name === 'html') {
      this.htmlEl = new QElement('html', Object.fromEntries(token.attrs));
      this.document.appendChild(this.htmlEl);
      this.stack.push(this.htmlEl);
      this.mode = 'beforeHead';
      return null;
    }
    this.ensureHtml();
    if (!this.stack.includes(this.htmlEl!)) this.stack.push(this.htmlEl!);
    this.mode = 'beforeHead';
    return token;
  }

  private inBeforeHead(token: HTMLToken): HTMLToken | null {
    if (token.type === 'text' && /^\s*$/.test(token.data)) return null;
    if (token.type === 'comment') {
      this.ensureHtml().appendChild(new QComment(token.data));
      return null;
    }
    if (token.type === 'startTag' && token.name === 'html') {
      this.mergeAttrs(this.ensureHtml(), token.attrs);
      return null;
    }
    if (token.type === 'startTag' && token.name === 'head') {
      this.headEl = new QElement('head', Object.fromEntries(token.attrs));
      this.ensureHtml().appendChild(this.headEl);
      this.stack.push(this.headEl);
      this.mode = 'inHead';
      return null;
    }
    if (token.type === 'endTag' && !['head', 'body', 'html', 'br'].includes(token.name)) return null;
    // Implied <head>
    this.headEl = new QElement('head');
    this.ensureHtml().appendChild(this.headEl);
    this.stack.push(this.headEl);
    this.mode = 'inHead';
    return token;
  }

  private inHead(token: HTMLToken): HTMLToken | null {
    // Text inside an open raw-text element (title, style, script) belongs to it.
    const top = this.stack[this.stack.length - 1];
    if (top && top.tagName !== 'head' && HEAD_TAGS.has(top.tagName)) {
      if (token.type === 'text') {
        top.appendChild(new QText(token.data));
      } else if (token.type === 'comment') {
        top.appendChild(new QComment(token.data));
      } else if (token.type === 'endTag') {
        this.stack.pop();
      }
      return null;
    }
    if (token.type === 'text') {
      if (/^\s*$/.test(token.data)) {
        this.headEl?.appendChild(new QText(token.data));
        return null;
      }
      // Non-whitespace text closes the head.
      this.stack.pop();
      this.mode = 'afterHead';
      return token;
    }
    if (token.type === 'comment') {
      this.currentParent().appendChild(new QComment(token.data));
      return null;
    }
    if (token.type === 'doctype') return null;
    if (token.type === 'startTag') {
      const name = token.name;
      if (name === 'html') {
        this.mergeAttrs(this.ensureHtml(), token.attrs);
        return null;
      }
      if (name === 'head') return null; // duplicate head tag ignored
      if (HEAD_TAGS.has(name)) {
        if (name === 'title' || name === 'style' || name === 'script' || name === 'noscript' || name === 'noframes' || name === 'template') {
          this.insertElement(name, token.attrs, true);
        } else {
          this.insertElement(name, token.attrs, false);
        }
        return null;
      }
    }
    if (token.type === 'endTag') {
      if (token.name === 'head') {
        const idx = this.stack.map((e) => e.tagName).lastIndexOf('head');
        if (idx >= 0) this.stack.length = idx;
        this.mode = 'afterHead';
        return null;
      }
      if (['body', 'html', 'br'].includes(token.name)) {
        this.stack.pop();
        this.mode = 'afterHead';
        return token;
      }
      // Stray end tag inside head: ignore.
      return null;
    }
    // Anything else closes the head.
    if (this.stack[this.stack.length - 1]?.tagName === 'head') this.stack.pop();
    this.mode = 'afterHead';
    return token;
  }

  private inAfterHead(token: HTMLToken): HTMLToken | null {
    if (token.type === 'text') {
      if (/^\s*$/.test(token.data)) {
        // Keep whitespace between </head> and <body> on the html element so it does
        // not create an empty body before the real <body> start tag arrives.
        this.ensureHtml().appendChild(new QText(token.data));
        return null;
      }
    }
    if (token.type === 'comment') {
      this.ensureHtml().appendChild(new QComment(token.data));
      return null;
    }
    if (token.type === 'doctype') return null;
    if (token.type === 'startTag') {
      if (token.name === 'html') {
        this.mergeAttrs(this.ensureHtml(), token.attrs);
        return null;
      }
      if (token.name === 'body') {
        if (this.bodyEl) {
          this.mergeAttrs(this.bodyEl, token.attrs);
        } else {
          this.bodyEl = new QElement('body', Object.fromEntries(token.attrs));
          this.ensureHtml().appendChild(this.bodyEl);
        }
        this.stack = [this.htmlEl!, this.bodyEl];
        this.mode = 'inBody';
        return null;
      }
      if (token.name === 'head') return null;
      if (HEAD_TAGS.has(token.name)) {
        // Head-only tags after </head> go back into the head.
        const el = new QElement(token.name, Object.fromEntries(token.attrs));
        this.headEl?.appendChild(el);
        if (['title', 'style', 'script', 'noscript', 'noframes', 'template'].includes(token.name)) this.stack.push(el);
        return null;
      }
    }
    if (token.type === 'endTag' && !['body', 'html', 'br'].includes(token.name)) return null;
    // Implied <body>
    const body = this.ensureBody();
    this.stack = [this.htmlEl!, body];
    this.mode = 'inBody';
    return token;
  }

  private inBody(token: HTMLToken): HTMLToken | null {
    switch (token.type) {
      case 'text':
        return this.handleText(token.data);
      case 'comment':
        this.currentParent().appendChild(new QComment(token.data));
        return null;
      case 'doctype':
        return null;
      case 'startTag':
        return this.handleStartTag(token);
      case 'endTag':
        return this.handleEndTag(token.name);
    }
  }

  private handleText(data: string): null {
    const parent = this.currentParent();
    const last = parent.lastChild;
    if (last && last.nodeType === 3) {
      (last as QText).data += data;
    } else if (data) {
      parent.appendChild(new QText(data));
    }
    return null;
  }

  private handleStartTag(token: Extract<HTMLToken, { type: 'startTag' }>): HTMLToken | null {
    const name = token.name;
    const attrs = token.attrs;
    if (name === 'html') {
      this.mergeAttrs(this.ensureHtml(), attrs);
      return null;
    }
    if (name === 'body' && this.bodyEl) {
      this.mergeAttrs(this.bodyEl, attrs);
      return null;
    }
    if (name === 'head') return null;
    if (HEAD_TAGS.has(name)) {
      // Insert into the body flow; UA styles hide non-rendered head elements.
      this.insertElement(name, attrs, ['title', 'style', 'script', 'noscript', 'noframes', 'template'].includes(name));
      return null;
    }
    // Auto-closing rules.
    if (P_CLOSERS.has(name)) this.closeNearest('p', new Set(['body', 'html', 'table', 'td', 'th', 'button']));
    if (name === 'li') {
      this.generateImpliedEndTags('li');
      this.closeNearest('li', LIST_SCOPE);
    } else if (name === 'dd' || name === 'dt') {
      this.closeNearest('dd', LIST_SCOPE);
      this.closeNearest('dt', LIST_SCOPE);
    } else if (name === 'option') {
      this.closeNearest('option', new Set(['select', 'body', 'html']));
    } else if (name === 'optgroup') {
      this.closeNearest('option', new Set(['select', 'body', 'html']));
      this.closeNearest('optgroup', new Set(['select', 'body', 'html']));
    } else if (name === 'tr') {
      this.closeNearest('td', TABLE_SCOPE);
      this.closeNearest('th', TABLE_SCOPE);
      this.closeNearest('tr', new Set(['table', 'tbody', 'thead', 'tfoot', 'html']));
    } else if (name === 'td' || name === 'th') {
      this.closeNearest('td', new Set(['tr', 'table', 'tbody', 'thead', 'tfoot', 'html']));
      this.closeNearest('th', new Set(['tr', 'table', 'tbody', 'thead', 'tfoot', 'html']));
    } else if (TABLE_SECTIONS.has(name)) {
      this.closeNearest('td', TABLE_SCOPE);
      this.closeNearest('th', TABLE_SCOPE);
      this.closeNearest('tr', new Set(['table', 'html']));
      this.closeNearest('tbody', new Set(['table', 'html']));
      this.closeNearest('thead', new Set(['table', 'html']));
      this.closeNearest('tfoot', new Set(['table', 'html']));
    } else if (HEADING_TAGS.has(name)) {
      const top = this.stack[this.stack.length - 1];
      if (top && HEADING_TAGS.has(top.tagName)) this.stack.pop();
    }
    if (name === 'a' && this.stack.some((e) => e.tagName === 'a')) {
      this.closeNearest('a', new Set(['body', 'html', 'table']));
    }
    if (name === 'button' && this.stack.some((e) => e.tagName === 'button')) {
      this.closeNearest('button', new Set(['body', 'html']));
    }
    if (name === 'form' && this.stack.some((e) => e.tagName === 'form')) return null;
    if (VOID_ELEMENTS.has(name)) {
      this.insertElement(name, attrs, false);
      return null;
    }
    this.insertElement(name, attrs, true);
    return null;
  }

  private handleEndTag(name: string): null {
    if (name === 'body' || name === 'html') return null;
    if (name === 'br') {
      this.insertElement('br', [], false);
      return null;
    }
    if (name === 'p') {
      if (!this.closeNearest('p', new Set(['body', 'html', 'table', 'td', 'th', 'button']))) {
        this.insertElement('p', [], false);
      }
      return null;
    }
    if (HEADING_TAGS.has(name)) {
      for (let i = this.stack.length - 1; i >= 0; i--) {
        const t = this.stack[i].tagName;
        if (HEADING_TAGS.has(t)) {
          this.stack.length = i;
          return null;
        }
        if (t === 'body' || t === 'html') break;
      }
      return null;
    }
    if (name === 'li') {
      this.closeNearest('li', LIST_SCOPE);
      return null;
    }
    if (name === 'dd' || name === 'dt') {
      this.closeNearest(name, LIST_SCOPE);
      return null;
    }
    if (name === 'table' || name === 'tr' || name === 'td' || name === 'th' || TABLE_SECTIONS.has(name) || name === 'caption' || name === 'colgroup') {
      // Table parts: do not let a stray end tag pop the table itself.
      for (let i = this.stack.length - 1; i >= 0; i--) {
        const t = this.stack[i].tagName;
        if (t === name) {
          this.stack.length = i;
          return null;
        }
        if (t === 'table' || t === 'html') break;
      }
      return null;
    }
    if (FORMATTING.has(name)) {
      this.closeNearest(name, new Set(['body', 'html', 'table', 'td', 'th']));
      return null;
    }
    // Generic end tag: close the nearest matching element; ignore if unmatched.
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const t = this.stack[i].tagName;
      if (t === name) {
        this.stack.length = i;
        return null;
      }
      if (t === 'body' || t === 'html') break;
    }
    return null;
  }

  private finish(): void {
    this.ensureBody();
    const html = this.htmlEl!;
    const head = this.headEl!;
    const body = this.bodyEl!;
    // Move any stray body-level elements that ended up at the document root or under html.
    for (const child of [...this.document.childNodes]) {
      if (child !== html && isElement(child)) body.appendChild(child);
    }
    for (const child of [...html.childNodes]) {
      if (child !== head && child !== body) body.appendChild(child);
    }
    this.stack = [];
  }
}

/** Parse a complete HTML string synchronously. */
export function parseHTML(html: string, opts: ParseOptions = {}): QDocument {
  const parser = new HTMLParser(opts);
  parser.push(html);
  return parser.end();
}

/** Parse an HTML fragment into a list of nodes owned by `doc`. */
export function parseFragment(html: string, doc?: QDocument): { nodes: QNode[]; document: QDocument } {
  const parsed = parseHTML(`<!doctype html><html><head></head><body>${html}</body></html>`);
  const target = doc ?? parsed;
  const nodes: QNode[] = [];
  const body = parsed.body;
  if (body) {
    for (const child of [...body.childNodes]) {
      child.remove();
      nodes.push(child);
      if (target !== parsed) adoptInto(child, target);
    }
  }
  return { nodes, document: target };
}

function adoptInto(node: QNode, doc: QDocument): void {
  const walk = (n: QNode) => {
    n.ownerDocument = doc;
    for (const c of n.childNodes) walk(c);
  };
  walk(node);
}
