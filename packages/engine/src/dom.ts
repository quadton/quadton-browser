// Minimal DOM tree API. Pure data structures: no browser globals.

export const ELEMENT_NODE = 1;
export const TEXT_NODE = 3;
export const COMMENT_NODE = 8;
export const DOCUMENT_NODE = 9;
export const DOCUMENT_TYPE_NODE = 10;

export type NodeType =
  | typeof ELEMENT_NODE
  | typeof TEXT_NODE
  | typeof COMMENT_NODE
  | typeof DOCUMENT_NODE
  | typeof DOCUMENT_TYPE_NODE;

export class QNode {
  readonly nodeType: NodeType;
  parentNode: QNode | null = null;
  childNodes: QNode[] = [];
  ownerDocument: QDocument | null = null;

  constructor(nodeType: NodeType) {
    this.nodeType = nodeType;
  }

  get firstChild(): QNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): QNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  private _siblingIndex: number | undefined;
  private siblingIndex(): number {
    const p = this.parentNode;
    if (!p) return -1;
    const arr = p.childNodes;
    let i = this._siblingIndex;
    if (i === undefined || arr[i] !== this) {
      i = arr.indexOf(this);
      this._siblingIndex = i >= 0 ? i : undefined;
    }
    return i;
  }
  get previousSibling(): QNode | null {
    const i = this.siblingIndex();
    return i > 0 ? this.parentNode!.childNodes[i - 1] : null;
  }
  get nextSibling(): QNode | null {
    const i = this.siblingIndex();
    return i >= 0 ? this.parentNode!.childNodes[i + 1] ?? null : null;
  }
  get children(): QElement[] {
    return this.childNodes.filter((n): n is QElement => n.nodeType === ELEMENT_NODE);
  }
  get previousElementSibling(): QElement | null {
    let n = this.previousSibling;
    while (n && n.nodeType !== ELEMENT_NODE) n = n.previousSibling;
    return n as QElement | null;
  }
  get nextElementSibling(): QElement | null {
    let n = this.nextSibling;
    while (n && n.nodeType !== ELEMENT_NODE) n = n.nextSibling;
    return n as QElement | null;
  }
  get isConnected(): boolean {
    let n: QNode | null = this;
    while (n.parentNode) n = n.parentNode;
    return n.nodeType === DOCUMENT_NODE;
  }

  appendChild<T extends QNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    this.adopt(child);
    return child;
  }

  insertBefore<T extends QNode>(child: T, ref: QNode | null): T {
    if (!ref) return this.appendChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) throw new Error('Reference node is not a child of this node');
    if (child.parentNode) child.parentNode.removeChild(child);
    const at = this.childNodes.indexOf(ref);
    child.parentNode = this;
    this.childNodes.splice(at, 0, child);
    this.adopt(child);
    return child;
  }

  removeChild<T extends QNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx === -1) throw new Error('Node is not a child of this node');
    this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  replaceChild<T extends QNode>(newChild: QNode, oldChild: T): T {
    this.insertBefore(newChild, oldChild);
    return this.removeChild(oldChild);
  }

  contains(other: QNode | null): boolean {
    let n: QNode | null = other;
    while (n) {
      if (n === this) return true;
      n = n.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.nodeType === TEXT_NODE || this.nodeType === COMMENT_NODE) {
      return (this as unknown as { data: string }).data;
    }
    let out = '';
    for (const c of this.childNodes) {
      if (c.nodeType === COMMENT_NODE) continue;
      out += c.textContent;
    }
    return out;
  }

  set textContent(value: string) {
    if (this.nodeType === TEXT_NODE || this.nodeType === COMMENT_NODE) {
      (this as unknown as { data: string }).data = value;
      return;
    }
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (value) {
      const text = new QText(value);
      this.appendChild(text);
    }
  }

  private adopt(child: QNode): void {
    const doc = this.nodeType === DOCUMENT_NODE ? (this as unknown as QDocument) : this.ownerDocument;
    const walk = (n: QNode) => {
      n.ownerDocument = doc;
      for (const c of n.childNodes) walk(c);
    };
    if (doc) walk(child);
  }
}

export class QText extends QNode {
  data: string;
  constructor(data: string) {
    super(TEXT_NODE);
    this.data = data;
  }
  cloneNode(): QText {
    return new QText(this.data);
  }
}

export class QComment extends QNode {
  data: string;
  constructor(data: string) {
    super(COMMENT_NODE);
    this.data = data;
  }
}

export class QDocumentType extends QNode {
  name: string;
  publicId: string;
  systemId: string;
  constructor(name: string, publicId = '', systemId = '') {
    super(DOCUMENT_TYPE_NODE);
    this.name = name;
    this.publicId = publicId;
    this.systemId = systemId;
  }
}

export class QElement extends QNode {
  readonly tagName: string;
  readonly attributes: Record<string, string> = Object.create(null) as Record<string, string>;

  constructor(tagName: string, attrs?: Record<string, string>) {
    super(ELEMENT_NODE);
    this.tagName = tagName.toLowerCase();
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) this.attributes[k.toLowerCase()] = v;
    }
  }

  override get children(): QElement[] {
    return super.children;
  }

  get id(): string {
    return this.attributes['id'] ?? '';
  }
  set id(value: string) {
    this.attributes['id'] = value;
  }

  private _classCache: string[] | null = null;

  get className(): string {
    return this.attributes['class'] ?? '';
  }
  set className(value: string) {
    this.attributes['class'] = value;
    this._classCache = null;
  }

  get classList(): string[] {
    if (!this._classCache) this._classCache = this.className.split(/\s+/).filter(Boolean);
    return this._classCache;
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase();
    return key in this.attributes ? this.attributes[key] : null;
  }
  hasAttribute(name: string): boolean {
    return name.toLowerCase() in this.attributes;
  }
  setAttribute(name: string, value: string): void {
    const key = name.toLowerCase();
    this.attributes[key] = String(value);
    if (key === 'class') this._classCache = null;
  }
  removeAttribute(name: string): void {
    const key = name.toLowerCase();
    delete this.attributes[key];
    if (key === 'class') this._classCache = null;
  }

  get href(): string | null {
    return this.getAttribute('href');
  }
  get src(): string | null {
    return this.getAttribute('src');
  }
  get alt(): string {
    return this.getAttribute('alt') ?? '';
  }
  get title(): string {
    return this.getAttribute('title') ?? '';
  }

  matches(selector: string): boolean {
    // Lazy import-free lookup: the selector engine registers itself in dom-query.ts.
    return getSelectorApi().matches(this, selector);
  }
  closest(selector: string): QElement | null {
    let n: QElement | null = this;
    while (n) {
      if (n.matches(selector)) return n;
      n = n.parentElement;
    }
    return null;
  }
  get parentElement(): QElement | null {
    const p = this.parentNode;
    return p && p.nodeType === ELEMENT_NODE ? (p as QElement) : null;
  }
  querySelector(selector: string): QElement | null {
    return getSelectorApi().querySelector(this, selector);
  }
  querySelectorAll(selector: string): QElement[] {
    return getSelectorApi().querySelectorAll(this, selector);
  }
  getElementsByTagName(tag: string): QElement[] {
    const name = tag.toLowerCase();
    const out: QElement[] = [];
    walkElements(this, (el) => {
      if (name === '*' || el.tagName === name) out.push(el);
    });
    return out;
  }
  get innerText(): string {
    return this.textContent.replace(/\s+/g, ' ').trim();
  }
  cloneNode(deep = false): QElement {
    const el = new QElement(this.tagName, { ...this.attributes });
    if (deep) {
      for (const c of this.childNodes) {
        if (c.nodeType === ELEMENT_NODE) el.appendChild((c as QElement).cloneNode(true));
        else if (c.nodeType === TEXT_NODE) el.appendChild(new QText((c as QText).data));
      }
    }
    return el;
  }
}

export class QDocument extends QNode {
  constructor() {
    super(DOCUMENT_NODE);
    this.ownerDocument = this;
  }

  get documentElement(): QElement | null {
    for (const n of this.childNodes) {
      if (isElement(n) && n.tagName === 'html') return n;
    }
    return null;
  }
  get head(): QElement | null {
    return this.documentElement?.children.find((e) => e.tagName === 'head') ?? null;
  }
  get body(): QElement | null {
    return this.documentElement?.children.find((e) => e.tagName === 'body') ?? null;
  }
  get title(): string {
    const t = this.querySelector('title');
    return t ? t.textContent.replace(/\s+/g, ' ').trim() : '';
  }

  createElement(tag: string): QElement {
    return new QElement(tag);
  }
  createTextNode(data: string): QText {
    return new QText(data);
  }
  createComment(data: string): QComment {
    return new QComment(data);
  }
  getElementById(id: string): QElement | null {
    let found: QElement | null = null;
    walkElements(this, (el) => {
      if (!found && el.id === id) found = el;
    });
    return found;
  }
  getElementsByTagName(tag: string): QElement[] {
    const name = tag.toLowerCase();
    const out: QElement[] = [];
    walkElements(this, (el) => {
      if (name === '*' || el.tagName === name) out.push(el);
    });
    return out;
  }
  querySelector(selector: string): QElement | null {
    return getSelectorApi().querySelector(this, selector);
  }
  querySelectorAll(selector: string): QElement[] {
    return getSelectorApi().querySelectorAll(this, selector);
  }
}

/** Depth-first walk over descendant elements (not including the root). */
export function walkElements(root: QNode, visit: (el: QElement) => void): void {
  for (const c of root.childNodes) {
    if (c.nodeType === ELEMENT_NODE) {
      const el = c as QElement;
      visit(el);
      walkElements(el, visit);
    }
  }
}

// The selector engine binds itself here to avoid a hard runtime import cycle.
export interface SelectorApi {
  matches(el: QElement, selector: string): boolean;
  querySelector(root: QNode, selector: string): QElement | null;
  querySelectorAll(root: QNode, selector: string): QElement[];
}

let selectorApi: SelectorApi | null = null;
export function registerSelectorApi(api: SelectorApi): void {
  selectorApi = api;
}
function getSelectorApi(): SelectorApi {
  if (!selectorApi) throw new Error('Selector engine is not loaded. Import @quadton/engine/css/selectors first.');
  return selectorApi;
}

export function isElement(node: QNode | null | undefined): node is QElement {
  return !!node && node.nodeType === ELEMENT_NODE;
}
