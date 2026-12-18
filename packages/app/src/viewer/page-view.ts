// PageView: one canvas-backed page per tab. Streams pages through the proxy,
// renders them with the Quadton engine, paints commands on a canvas and adds
// accessible DOM controls on top of engine-drawn buttons.

import {
  RenderSession,
  extractReader,
  buildReaderPage,
  collectResourceRequests,
  collectStyleImageRequests,
  hitTest,
  findInLayout,
  walkElements,
  paintLayout,
  isElement,
  type LayoutResult,
  type ImageResource,
  type QElement,
  type QNode,
  type FindMatch,
  type RenderTimings,
  type ReaderArticle,
} from '@quadton/engine';
import type { Store, DownloadEntry } from '../state/store';
import { matchBlocklist, hostnameOf } from '../lib/blocklist';
import {
  QuadError,
  proxyFetch,
  fetchTextResource,
  fetchImage,
  decodeImageBlob,
} from '../lib/network';
import {
  isHttpUrl,
  httpsUpgrade,
  isInternalUrl,
  internalPath,
  internalUrl,
  originOf,
  resolveUrl,
  fileNameFromUrl,
  formatBytes,
} from '../lib/url';
import {
  buildInternalPage,
  errorInfo,
  errorPage,
  plainTextPage,
  imageViewerPage,
  type ErrorInfo,
} from '../pages/internal';
import { measureTextCanvas, executeCommands } from './renderer';

export type PageKind = 'newtab' | 'internal' | 'web' | 'reader' | 'error' | 'text' | 'image' | 'download' | 'bench';

export interface ViewStatus {
  url: string;
  title: string;
  kind: PageKind;
  loading: boolean;
  errorCode: string | null;
  progress: number;
  canReader: boolean;
  reader: boolean;
  blocked: number;
  interactive: boolean;
}

export interface PageViewHost {
  store: Store;
  theme(): 'light' | 'dark';
  isPrivate(view: PageView): boolean;
  onStatus(view: PageView): void;
  onAction(action: string): void;
  onNavigate(url: string): void;
  onNewTab(url: string): void;
  onDownload(entry: DownloadEntry, blob: Blob): void;
  onLoaded(view: PageView): void;
  /** Extra CSS from enabled extensions, applied after page stylesheets. */
  extensionCss(): string[];
}

type RenderInfo =
  | { type: 'internal'; url: string }
  | { type: 'error'; info: ErrorInfo }
  | { type: 'web' }
  | { type: 'reader'; article: ReaderArticle; originalUrl: string }
  | { type: 'text'; text: string; title: string }
  | { type: 'image'; src: string; title: string }
  | { type: 'download'; name: string; size: number; url: string };

interface OverlayBtn {
  action: string;
  el: QElement;
  btn: HTMLButtonElement;
}

const MAX_IMAGES = 48;
const MAX_CSS = 48;
const MAX_CSS_DEPTH = 3;
const MAX_DOWNLOAD = 12 * 1024 * 1024;

function makeStatus(url: string): ViewStatus {
  return { url, title: '', kind: 'internal', loading: false, errorCode: null, progress: 0, canReader: false, reader: false, blocked: 0, interactive: false };
}

export class PageView {
  readonly host: PageViewHost;
  readonly wrapper: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private overlay: HTMLDivElement;
  private scrollbar: HTMLDivElement;
  private thumb: HTMLDivElement;
  private overlayBtns: OverlayBtn[] = [];
  private scriptBanner: HTMLDivElement;

  status: ViewStatus = makeStatus(internalUrl('newtab'));
  timings: RenderTimings | null = null;

  private session: RenderSession | null = null;
  private layout: LayoutResult | null = null;
  private renderInfo: RenderInfo | null = null;
  private baseUrl = '';
  private extensionCss: string[] = [];
  private originalHtml = '';
  private originalTitle = '';
  private readerArticle: ReaderArticle | null = null;
  private imageCache = new Map<string, ImageResource>();
  private requestedImages = new Set<string>();
  private requestedCss = new Set<string>();
  private siteOrigin = '';
  private blockedHere = 0;

  private cssW = 800;
  private cssH = 600;
  private dpr = 1;
  private zoom = 1;
  private scrollY = 0;
  private seq = 0;
  private abort: AbortController | null = null;
  private renderTimer: number | null = null;
  private paintRaf = 0;
  private resizeTimer: number | null = null;
  private destroyed = false;

  private matches: FindMatch[] = [];
  private findIndex = -1;
  private findQuery = '';

  constructor(host: PageViewHost, wrapper: HTMLElement) {
    this.host = host;
    this.wrapper = wrapper;
    this.extensionCss = host.extensionCss();
    wrapper.classList.add('view-pane');
    wrapper.innerHTML = '';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'page-canvas';
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.overlay = document.createElement('div');
    this.overlay.className = 'page-overlay';
    this.scrollbar = document.createElement('div');
    this.scrollbar.className = 'page-scrollbar';
    this.thumb = document.createElement('div');
    this.thumb.className = 'page-thumb';
    this.scrollbar.appendChild(this.thumb);
    wrapper.appendChild(this.canvas);
    wrapper.appendChild(this.overlay);
    wrapper.appendChild(this.scrollbar);
    this.scriptBanner = document.createElement('div');
    this.scriptBanner.className = 'script-banner';
    this.scriptBanner.hidden = true;
    const bannerText = document.createElement('span');
    bannerText.textContent = 'This page needs scripts that Quadton Browser does not run yet. Showing static content only.';
    const bannerClose = document.createElement('button');
    bannerClose.type = 'button';
    bannerClose.className = 'script-banner-close';
    bannerClose.setAttribute('aria-label', 'Dismiss script notice');
    bannerClose.textContent = '\u00d7';
    bannerClose.addEventListener('click', () => {
      this.scriptBanner.hidden = true;
    });
    this.scriptBanner.appendChild(bannerText);
    this.scriptBanner.appendChild(bannerClose);
    wrapper.appendChild(this.scriptBanner);

    this.canvas.addEventListener('click', (e) => this.onCanvasClick(e));
    this.canvas.addEventListener('mousemove', (e) => this.onCanvasMove(e));
    wrapper.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.scrollbar.addEventListener('pointerdown', (e) => this.onScrollbarDown(e));

    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
        this.resizeTimer = window.setTimeout(() => {
          this.resizeTimer = null;
          if (this.destroyed) return;
          const changed = this.resize();
          if (changed && this.session) this.renderNow();
        }, 40);
      });
      ro.observe(wrapper);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.seq++;
    this.abort?.abort();
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
    if (this.paintRaf) cancelAnimationFrame(this.paintRaf);
    innerOverlayClear(this.overlay);
    this.session = null;
    this.layout = null;
  }

  // -------------------------------------------------------------------------
  // Geometry
  // -------------------------------------------------------------------------

  private resize(): boolean {
    const rect = this.wrapper.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width));
    const h = Math.max(160, Math.floor(rect.height));
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    if (w === this.cssW && h === this.cssH && dpr === this.dpr) return false;
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    return true;
  }

  private get viewW(): number {
    return Math.max(200, this.cssW / this.zoom);
  }

  private get viewH(): number {
    return Math.max(120, this.cssH / this.zoom);
  }

  get contentHeight(): number {
    return this.layout?.contentHeight ?? 0;
  }

  get visibleText(): string {
    if (!this.layout) return '';
    const out: string[] = [];
    const visit = (b: LayoutResult['root']): void => {
      for (const line of b.lines) for (const f of line.fragments) out.push(f.text);
      for (const c of b.children) visit(c);
    };
    visit(this.layout.root);
    return out.join(' ').slice(0, 4000);
  }

  /** Length of rendered text that is not inside links (navigation/menu text excluded). */
  get nonLinkTextLength(): number {
    if (!this.layout) return 0;
    let total = 0;
    const visit = (b: LayoutResult['root']): void => {
      for (const line of b.lines) {
        for (const f of line.fragments) {
          let node = f.element;
          let linked = false;
          while (node) {
            if (node.tagName?.toUpperCase() === 'A') { linked = true; break; }
            node = node.parentElement;
          }
          if (!linked) total += f.text.length;
        }
      }
      for (const c of b.children) visit(c);
    };
    visit(this.layout.root);
    return total;
  }

  // -------------------------------------------------------------------------
  // Loading
  // -------------------------------------------------------------------------

  async load(rawUrl: string): Promise<void> {
    if (this.destroyed) return;
    const seq = ++this.seq;
    this.abort?.abort();
    this.abort = null;
    this.clearFind();
    this.blockedHere = 0;
    this.scrollY = 0;
    this.originalHtml = '';
    this.readerArticle = null;
    this.lastTimingsReset();
    this.requestedImages.clear();
    this.requestedCss.clear();
    this.session = null;
    this.layout = null;

    let url = rawUrl.trim();
    if (url === '') url = internalUrl('newtab');
    this.zoom = this.host.store.getZoom(originOf(url));
    this.status = { ...makeStatus(url), loading: true };

    if (isInternalUrl(url)) {
      const path = internalPath(url);
      if (path === 'newtab' || path === 'bench') {
        this.clearCanvas();
        const bench = path === 'bench';
        this.status = { ...makeStatus(internalUrl(path)), title: bench ? 'Benchmark' : 'New tab', kind: bench ? 'bench' : 'newtab', loading: false };
        this.host.onStatus(this);
        return;
      }
      const theme = this.host.theme();
      const page = buildInternalPage(path, { theme, state: this.host.store.state, blocklistSize: this.host.store.compiledBlocklist().size });
      if (!page) {
        this.showError('bad_url', url, 'Unknown internal page.');
        return;
      }
      this.status.kind = 'internal';
      this.status.title = page.title;
      this.status.loading = false;
      this.renderStatic(page.html, internalUrl(path), { type: 'internal', url: internalUrl(path) }, page.title);
      this.host.onLoaded(this);
      this.host.onStatus(this);
      return;
    }

    const settings = this.host.store.state.settings;
    if (settings.httpsFirst) url = httpsUpgrade(url);
    if (!isHttpUrl(url)) {
      this.showError(/^[a-z][a-z0-9+.-]*:/i.test(url) ? 'blocked_scheme' : 'bad_url', url);
      return;
    }

    this.status.kind = 'web';
    this.baseUrl = url;
    this.siteOrigin = originOf(url);
    this.status.url = url;
    this.host.onStatus(this);
    this.abort = new AbortController();
    const signal = this.abort.signal;

    try {
      const res = await proxyFetch(url, signal);
      if (seq !== this.seq) return;
      this.countRequest();
      let finalUrl = url;
      const finalHeader = res.headers.get('x-quadton-final-url');
      if (finalHeader) {
        try {
          finalUrl = decodeURIComponent(finalHeader);
        } catch {
          finalUrl = url;
        }
      }
      this.baseUrl = finalUrl;
      this.siteOrigin = originOf(finalUrl);
      this.status.url = finalUrl;
      const contentType = (res.headers.get('content-type') || 'text/html').split(';')[0].trim().toLowerCase();

      if (contentType.startsWith('image/')) {
        await this.loadDirectImage(res, finalUrl, seq);
        return;
      }
      const isHtml = contentType === 'text/html' || contentType === 'application/xhtml+xml' || contentType === '';
      const isText = contentType === 'text/plain' || contentType === 'application/json' || contentType === 'text/css' || contentType === 'text/markdown' || contentType.endsWith('+json') || contentType === 'application/xml' || contentType === 'text/xml' || contentType.endsWith('+xml');
      if (!isHtml && !isText) {
        await this.startDownload(res, finalUrl, seq);
        return;
      }
      if (isText) {
        const text = await res.text();
        if (seq !== this.seq) return;
        const title = fileNameFromUrl(finalUrl);
        this.status.title = title;
        this.status.loading = false;
        this.status.kind = 'internal';
        this.renderStatic(plainTextPage(text, title, this.host.theme()), finalUrl, { type: 'text', text, title }, title, { remoteImages: false });
        this.status.kind = 'text';
        this.host.onLoaded(this);
        this.host.onStatus(this);
        return;
      }

      // HTML: create the session and stream it in.
      const session = new RenderSession({
        viewportWidth: this.viewW,
        viewportHeight: this.viewH,
        prefersColorScheme: this.host.theme(),
        measureText: measureTextCanvas,
        baseUrl: finalUrl,
        extraCss: this.extensionCss,
      });
      this.session = session;
      let rawHtml = '';
      const total = Number(res.headers.get('content-length') || '0');
      let firstPaint = true;
      try {
        if (res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder('utf-8');
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (seq !== this.seq) {
              try {
                await reader.cancel();
              } catch {
                // ignore
              }
              return;
            }
            if (!value) continue;
            const text = decoder.decode(value, { stream: true });
            if (!text) continue;
            rawHtml += text;
            session.push(text);
            this.status.progress = total > 0 ? Math.min(0.95, rawHtml.length / total) : 0.4;
            if (firstPaint) {
              firstPaint = false;
              this.renderNow();
              this.host.onStatus(this);
            } else {
              this.scheduleRender();
            }
          }
          const tail = decoder.decode();
          if (tail) {
            rawHtml += tail;
            session.push(tail);
          }
        } else {
          rawHtml = await res.text();
          session.push(rawHtml);
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError' || seq !== this.seq) return;
        if (!rawHtml.trim()) throw new QuadError('network_error', 'The connection was interrupted while loading the page.');
        // Render what arrived so far instead of losing the partial page.
      }
      if (seq !== this.seq) return;
      session.finish();
      this.originalHtml = rawHtml;
      const doc = session.document;
      const title = this.pickTitle(doc, finalUrl);
      this.originalTitle = title;
      this.readerArticle = this.tryReader();
      this.status.title = title;
      this.status.loading = false;
      this.status.progress = 1;
      this.status.canReader = !!this.readerArticle;
      this.status.kind = 'web';
      this.renderInfo = { type: 'web' };
      const hasScripts = doc.querySelector('script') !== null;
      const bodyEl = doc.querySelector('body');
      const textLen = (bodyEl?.textContent ?? '').trim().length;
      this.renderNow();
      // Pages that need scripts: a <noscript> warning, or a script shell with little rendered text.
      const renderedLen = this.visibleText.trim().length;
      // Menus/language pickers are often links; a shell with scripts and almost no
      // non-link text (e.g. fast.com) still depends on scripts to work.
      const nonLinkLen = this.nonLinkTextLength;
      const noscriptWarning = /<noscript[^>]*>[\s\S]{15,}?<\/noscript>/i.test(rawHtml);
      // Script-only shells (e.g. fast.com) often lack headings/articles and keep
      // hidden result panels in the DOM, so text length alone is not enough.
      const hasContentStructure = doc.querySelector('h1, article, main') !== null;
      this.scriptBanner.hidden = !(noscriptWarning || (hasScripts && (renderedLen < 500 || nonLinkLen < 200 || !hasContentStructure)));
      // Pages that build themselves with scripts send almost no text; say so clearly.
      if (textLen < 30 && hasScripts) {
        const info = errorInfo('script_required', finalUrl);
        this.status.kind = 'error';
        this.status.errorCode = 'script_required';
        this.status.title = info.title;
        this.status.canReader = false;
        this.renderStatic(errorPage(info, this.host.theme()), finalUrl, { type: 'error', info }, info.title);
        this.host.onLoaded(this);
        this.host.onStatus(this);
        return;
      }
      this.host.onLoaded(this);
      this.host.onStatus(this);
      void this.loadSubresources(seq, finalUrl);
    } catch (err) {
      if ((err as Error).name === 'AbortError' || seq !== this.seq) return;
      if (err instanceof QuadError) {
        if (err.code === 'network_error' && this.originalHtml) {
          // Partial content is already on screen; keep it.
        }
        this.showError(err.code, this.status.url || url, err.code === 'upstream_error' || err.code === 'bad_url' || err.code === 'blocked_host' ? err.message : undefined);
      } else {
        this.showError('network_error', this.status.url || url);
      }
    }
  }

  private lastTimingsReset(): void {
    this.timings = null;
  }

  private pickTitle(doc: ReturnType<RenderSession['render']>['document'], url: string): string {
    const t = (doc.title || '').trim();
    if (t) return t.replace(/\s+/g, ' ').slice(0, 140);
    const h1 = doc.querySelector('h1');
    const h1Text = h1?.textContent.trim().replace(/\s+/g, ' ');
    if (h1Text) return h1Text.slice(0, 140);
    try {
      const u = new URL(url);
      return u.hostname.replace(/^www\./, '') || url;
    } catch {
      return url;
    }
  }

  private tryReader(): ReaderArticle | null {
    if (!this.session) return null;
    try {
      return extractReader(this.session.document, this.baseUrl);
    } catch {
      return null;
    }
  }

  private clearCanvas(): void {
    this.session = null;
    this.layout = null;
    if (this.scriptBanner) this.scriptBanner.hidden = true;
    this.overlay.innerHTML = '';
    this.overlayBtns = [];
    this.scrollbar.style.display = 'none';
    const ctx = this.ctx;
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = this.host.theme() === 'dark' ? '#141416' : '#F5F5F7';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  // -------------------------------------------------------------------------
  // Static HTML rendering (internal pages, errors, plain text, image viewer)
  // -------------------------------------------------------------------------

  private renderStatic(html: string, baseUrl: string, info: RenderInfo, title: string, opts: { remoteImages?: boolean } = {}): void {
    const seq = this.seq;
    this.baseUrl = baseUrl;
    const session = new RenderSession({
      viewportWidth: this.viewW,
      viewportHeight: this.viewH,
      prefersColorScheme: this.host.theme(),
      measureText: measureTextCanvas,
      baseUrl,
      extraCss: this.extensionCss,
    });
    session.push(html);
    session.finish();
    this.session = session;
    this.renderInfo = info;
    this.status.title = title;
    this.renderNow();
    this.host.onStatus(this);
    void this.loadStaticImages(seq, opts.remoteImages === true);
  }

  private async loadStaticImages(seq: number, allowRemote: boolean): Promise<void> {
    if (!this.session) return;
    const srcs = new Set<string>();
    walkElements(this.session.document, (el) => {
      if (el.tagName === 'img') {
        const src = el.getAttribute('src');
        if (src) srcs.add(src);
      }
    });
    for (const src of srcs) {
      if (seq !== this.seq) return;
      try {
        await this.loadImageSrc(src, seq, allowRemote);
      } catch {
        // broken images stay as placeholders
      }
    }
  }

  private resolveImageUrl(raw: string): string {
    if (raw.startsWith('data:')) return raw;
    if (raw.startsWith('/') && !raw.startsWith('//')) {
      // Root-relative page assets belong to the page origin; internal pages use shell assets.
      if (/^https?:/i.test(this.baseUrl)) {
        try {
          return new URL(raw, this.baseUrl).href;
        } catch {
          return raw;
        }
      }
      return raw;
    }
    return resolveUrl(raw, this.baseUrl);
  }

  private isBlockedByList(absUrl: string): boolean {
    if (!this.host.store.state.settings.blockAds) return false;
    if (!isHttpUrl(absUrl)) return false;
    const host = hostnameOf(absUrl);
    if (!host) return false;
    const hit = matchBlocklist(host, this.host.store.compiledBlocklist());
    if (!hit) return false;
    if (!this.host.isPrivate(this)) {
      this.host.store.countBlocked(this.siteOrigin || 'quadton', host);
    }
    this.blockedHere++;
    this.status.blocked = this.blockedHere;
    this.host.onStatus(this);
    return true;
  }

  private isBlockedByPermission(absUrl: string): boolean {
    if (!isHttpUrl(absUrl) || !this.siteOrigin) return false;
    const perms = this.host.store.getPermissions(this.siteOrigin);
    if (perms.images !== 'block') return false;
    const host = hostnameOf(absUrl);
    if (!this.host.isPrivate(this)) this.host.store.countBlocked(this.siteOrigin, host);
    this.blockedHere++;
    this.status.blocked = this.blockedHere;
    this.host.onStatus(this);
    return true;
  }

  private countRequest(): void {
    if (this.host.isPrivate(this)) return;
    this.host.store.countRequest(this.siteOrigin || 'quadton');
  }

  private async loadImageSrc(raw: string, seq: number, allowRemote: boolean): Promise<void> {
    if (!this.session || this.requestedImages.has(raw)) return;
    const session = this.session;
    const abs = this.resolveImageUrl(raw);
    const cached = this.imageCache.get(abs);
    if (cached) {
      session.addImage(raw, cached);
      this.scheduleRender();
      return;
    }
    if (raw.startsWith('data:')) {
      this.requestedImages.add(raw);
      const img = await fetchImage(raw);
      if (seq !== this.seq) return;
      this.imageCache.set(abs, img);
      session.addImage(raw, img);
      this.scheduleRender();
      return;
    }
    if (abs.startsWith('/') && !abs.startsWith('//')) {
      // Same-origin asset of the browser shell (brand icon).
      this.requestedImages.add(raw);
      const r = await fetch(abs);
      if (!r.ok) return;
      const blob = await r.blob();
      const img = await decodeImageBlob(blob);
      if (seq !== this.seq) return;
      this.imageCache.set(abs, img);
      session.addImage(raw, img);
      this.scheduleRender();
      return;
    }
    if (!isHttpUrl(abs) || !allowRemote) return;
    this.requestedImages.add(raw);
    if (this.isBlockedByList(abs) || this.isBlockedByPermission(abs)) return;
    this.countRequest();
    try {
      const img = await fetchImage(abs, { signal: this.abort?.signal });
      if (seq !== this.seq) return;
      this.imageCache.set(abs, img);
      session.addImage(raw, img);
      this.scheduleRender();
    } catch {
      // broken or blocked image: keep the placeholder
    }
  }

  // -------------------------------------------------------------------------
  // Web subresources
  // -------------------------------------------------------------------------

  private async loadSubresources(seq: number, base: string): Promise<void> {
    const session = this.session;
    if (!session) return;
    let reqs: { stylesheets: string[]; images: string[] };
    try {
      reqs = collectResourceRequests(session.document);
    } catch {
      return;
    }
    // Stylesheets first so the layout settles as early as possible. Fetch every linked sheet,
    // dedupe by absolute URL and expand @import chains (keyed by absolute URL for the cascade).
    const fetched = new Set<string>();
    let cssBudget = MAX_CSS;
    const fetchSheet = async (abs: string, rawKey: string | null, depth: number): Promise<void> => {
      if (seq !== this.seq || fetched.has(abs) || cssBudget <= 0) return;
      if (!isHttpUrl(abs) || this.isBlockedByList(abs)) return;
      fetched.add(abs);
      cssBudget--;
      this.countRequest();
      let css = '';
      try {
        css = await fetchTextResource(abs, this.abort?.signal);
      } catch {
        css = '';
      }
      if (!css || seq !== this.seq || !this.session) return;
      this.session.addStylesheet(abs, css);
      if (rawKey) this.session.addStylesheet(rawKey, css);
      if (depth >= MAX_CSS_DEPTH || !/@import/i.test(css)) return;
      const imports: string[] = [];
      const re = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)|"([^"]*)"|'([^']*)')/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(css))) {
        const u = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
        if (!u || /^(data|javascript):/i.test(u)) continue;
        try {
          const next = new URL(u, abs).href;
          if (!imports.includes(next)) imports.push(next);
        } catch {
          // ignore malformed import URLs
        }
      }
      if (imports.length) await Promise.all(imports.slice(0, 16).map((u) => fetchSheet(u, null, depth + 1)));
    };
    const cssItems = [...new Set(reqs.stylesheets)].slice(0, MAX_CSS).map((raw) => ({ raw, abs: resolveUrl(raw, base) }));
    let cssCursor = 0;
    const cssWorkers = Array.from({ length: Math.min(8, cssItems.length) }, async () => {
      for (;;) {
        const idx = cssCursor++;
        if (idx >= cssItems.length || seq !== this.seq) return;
        const item = cssItems[idx];
        if (!isHttpUrl(item.abs)) continue;
        if (this.requestedCss.has(item.abs)) {
          // Already loaded earlier (for example after reader mode); keep the sheet in the session.
          continue;
        }
        this.requestedCss.add(item.abs);
        try {
          await fetchSheet(item.abs, item.raw, 0);
        } catch {
          // ignore stylesheet failures
        }
      }
    });
    await Promise.all(cssWorkers);
    if (seq !== this.seq || !this.session) return;
    // Collect image sources in document order with their laid-out priority.
    const rendered = this.session.render();
    const layout = rendered.layout;
    if (fetched.size > 0) this.renderNow();
    const seen = new Set<string>();
    const queue: { raw: string; y: number }[] = [];
    walkElements(this.session.document, (el) => {
      if (el.tagName !== 'img') return;
      const src = el.getAttribute('src');
      if (!src || seen.has(src)) return;
      seen.add(src);
      let y = 0;
      if (layout) {
        const box = layout.boxForElement.get(el);
        if (box) y = box.y;
      }
      queue.push({ raw: src, y });
    });
    // CSS background and mask icons (for example Wikipedia's header icons).
    for (const item of collectStyleImageRequests(this.session.document, rendered.styles, layout)) {
      if (seen.has(item.raw)) continue;
      seen.add(item.raw);
      queue.push({ raw: item.raw, y: item.y });
    }
    // Load the images nearest the top of the page first (header icons and hero art).
    queue.sort((a, b) => a.y - b.y);
    const list = queue.slice(0, MAX_IMAGES);
    const lazy = this.host.store.state.settings.lazyImages;
    const above = lazy ? list.filter((q) => q.y <= this.viewH * 1.6) : list;
    const below = lazy ? list.filter((q) => q.y > this.viewH * 1.6) : [];
    const run = async (items: { raw: string }[], concurrency: number): Promise<void> => {
      let i = 0;
      const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        for (;;) {
          const idx = i++;
          if (idx >= items.length || seq !== this.seq) return;
          try {
            await this.loadImageSrc(items[idx].raw, seq, true);
          } catch {
            // ignore single image failure
          }
        }
      });
      await Promise.all(workers);
    };
    await run(above, 4);
    if (below.length && seq === this.seq) {
      await new Promise<void>((resolve) => {
        const start = (): void => resolve();
        if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: 400 });
        else window.setTimeout(start, 60);
      });
      if (seq === this.seq) await run(below, 2);
    }
  }

  // -------------------------------------------------------------------------
  // Direct image and download handling
  // -------------------------------------------------------------------------

  private async loadDirectImage(res: Response, finalUrl: string, seq: number): Promise<void> {
    let img;
    try {
      const blob = await res.blob();
      img = await decodeImageBlob(blob);
    } catch {
      if (seq === this.seq) this.showError('unsupported_type', finalUrl);
      return;
    }
    if (seq !== this.seq) return;
    this.imageCache.set(finalUrl, img);
    const title = fileNameFromUrl(finalUrl);
    this.status.title = title;
    this.status.loading = false;
    this.status.kind = 'image';
    this.renderStatic(imageViewerPage(finalUrl, title, this.host.theme()), finalUrl, { type: 'image', src: finalUrl, title }, title);
    this.host.onLoaded(this);
    this.host.onStatus(this);
  }

  private async startDownload(res: Response, finalUrl: string, seq: number): Promise<void> {
    const type = res.headers.get('content-type') || 'application/octet-stream';
    let filename = fileNameFromUrl(finalUrl);
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
    if (m && m[1]) {
      try {
        filename = decodeURIComponent(m[1].trim());
      } catch {
        filename = m[1].trim();
      }
    }
    let blob: Blob;
    try {
      const buf = await res.arrayBuffer();
      if (seq !== this.seq) return;
      if (buf.byteLength > MAX_DOWNLOAD) {
        this.showError('too_large', finalUrl);
        return;
      }
      blob = new Blob([buf], { type: type.split(';')[0].trim() });
    } catch {
      if (seq === this.seq) this.showError('network_error', finalUrl);
      return;
    }
    const entry = this.host.store.addDownload({
      url: finalUrl,
      filename,
      size: blob.size,
      type: blob.type,
      time: Date.now(),
      status: 'done',
    });
    this.host.onDownload(entry, blob);
    const html = downloadPage(entry.filename, entry.size, entry.url, this.host.theme());
    this.status.title = entry.filename;
    this.status.loading = false;
    this.status.kind = 'download';
    this.renderStatic(html, finalUrl, { type: 'download', name: entry.filename, size: entry.size, url: entry.url }, entry.filename);
    this.host.onLoaded(this);
    this.host.onStatus(this);
  }

  // -------------------------------------------------------------------------
  // Rendering and painting
  // -------------------------------------------------------------------------

  private scheduleRender(): void {
    if (this.destroyed || this.renderTimer !== null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (!this.destroyed && this.session) this.renderNow();
    }, 120);
  }

  /** Full engine pass: style + layout + paint. */
  private renderNow(): void {
    if (this.renderTimer !== null) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    const session = this.session;
    if (!session) return;
    session.options.viewportWidth = this.viewW;
    session.options.viewportHeight = this.viewH;
    let out;
    try {
      out = session.render({ scrollY: this.scrollY, highlights: this.highlights() });
    } catch (err) {
      console.error('Engine render failed', err);
      return;
    }
    this.layout = out.layout;
    this.timings = out.timings;
    this.clampScroll();
    // Re-run paint with clamped scroll.
    this.paint();
    this.buildOverlay();
    this.updateScrollbar();
    if (this.findQuery) this.recomputeFind();
  }

  private highlights(): { x: number; y: number; width: number; height: number; active?: boolean }[] {
    return this.matches.map((m, i) => ({ x: m.x, y: m.y, width: m.width, height: m.height, active: i === this.findIndex }));
  }

  private paint(): void {
    if (this.paintRaf) {
      cancelAnimationFrame(this.paintRaf);
      this.paintRaf = 0;
    }
    const ctx = this.ctx;
    const layout = this.layout;
    if (!ctx || !layout || !this.session) return;
    const zoom = this.zoom * this.dpr;
    ctx.setTransform(zoom, 0, 0, zoom, 0, 0);
    ctx.fillStyle = this.host.theme() === 'dark' ? '#141416' : '#F5F5F7';
    ctx.fillRect(0, 0, this.viewW, this.viewH);
    let commands;
    try {
      commands = paintLayout(layout, { scrollY: this.scrollY, highlights: this.highlights(), images: this.session.images });
    } catch (err) {
      console.error('Paint failed', err);
      return;
    }
    ctx.save();
    ctx.translate(0, -this.scrollY);
    executeCommands(ctx, commands, this.session.images);
    ctx.restore();
    this.positionOverlay();
    this.updateScrollbar();
  }

  private requestPaint(): void {
    if (this.paintRaf) return;
    this.paintRaf = requestAnimationFrame(() => {
      this.paintRaf = 0;
      this.paint();
    });
  }

  // -------------------------------------------------------------------------
  // Scrolling
  // -------------------------------------------------------------------------

  scrollTo(y: number): void {
    const max = Math.max(0, this.contentHeight - this.viewH);
    const next = Math.max(0, Math.min(max, y));
    if (Math.abs(next - this.scrollY) < 0.5) return;
    this.scrollY = next;
    this.requestPaint();
  }

  scrollBy(dy: number): void {
    this.scrollTo(this.scrollY + dy);
  }

  private clampScroll(): void {
    const max = Math.max(0, this.contentHeight - this.viewH);
    if (this.scrollY > max) this.scrollY = max;
    if (this.scrollY < 0) this.scrollY = 0;
  }

  private onWheel(e: WheelEvent): void {
    if (!this.layout) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      this.setZoom(this.zoom + (e.deltaY < 0 ? 0.1 : -0.1));
      return;
    }
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 18;
    else if (e.deltaMode === 2) dy *= this.viewH;
    this.scrollBy(dy);
  }

  private updateScrollbar(): void {
    const contentH = this.contentHeight;
    const visible = contentH > this.viewH + 1 && this.layout !== null;
    this.scrollbar.style.display = visible ? 'block' : 'none';
    if (!visible) return;
    const trackH = Math.max(40, this.cssH - 8);
    const thumbH = Math.max(36, (this.viewH / contentH) * trackH);
    const max = Math.max(1, contentH - this.viewH);
    const top = 4 + (this.scrollY / max) * (trackH - thumbH);
    this.thumb.style.height = `${thumbH}px`;
    this.thumb.style.top = `${top}px`;
  }

  private onScrollbarDown(e: PointerEvent): void {
    if (!this.layout) return;
    e.preventDefault();
    const rect = this.scrollbar.getBoundingClientRect();
    const trackH = Math.max(40, this.cssH - 8);
    const contentH = this.contentHeight;
    const max = Math.max(1, contentH - this.viewH);
    if (e.target === this.thumb) {
      const startY = e.clientY;
      const startScroll = this.scrollY;
      const thumbH = Math.max(36, (this.viewH / contentH) * trackH);
      const usable = Math.max(1, trackH - thumbH);
      const move = (ev: PointerEvent): void => {
        const dy = ev.clientY - startY;
        this.scrollTo(startScroll + (dy / usable) * max);
      };
      const up = (): void => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    } else {
      const y = e.clientY - rect.top - 4;
      this.scrollTo((y / trackH) * max - this.viewH / 2);
      // Let the user drag after a track click.
      const move = (ev: PointerEvent): void => {
        const yy = ev.clientY - rect.top - 4;
        this.scrollTo((yy / trackH) * max);
      };
      const up = (): void => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    }
  }

  pageDown(): void {
    this.scrollBy(this.viewH * 0.88);
  }

  pageUp(): void {
    this.scrollBy(-this.viewH * 0.88);
  }

  scrollTop(): void {
    this.scrollTo(0);
  }

  scrollBottom(): void {
    this.scrollTo(this.contentHeight);
  }

  // -------------------------------------------------------------------------
  // Zoom
  // -------------------------------------------------------------------------

  getZoom(): number {
    return this.zoom;
  }

  setZoom(z: number): void {
    const next = Math.round(Math.max(0.5, Math.min(2.5, z)) * 100) / 100;
    if (next === this.zoom) return;
    const ratio = next / this.zoom;
    this.zoom = next;
    const origin = this.status.kind === 'newtab' ? 'quadton://newtab' : this.status.url;
    this.host.store.setZoom(originOf(origin), next);
    this.scrollY = this.scrollY * ratio;
    if (this.status.kind === 'newtab') {
      this.host.onStatus(this);
      return;
    }
    if (this.session) {
      this.renderNow();
    }
    this.host.onStatus(this);
  }

  zoomIn(): void {
    this.setZoom(this.zoom + 0.1);
  }

  zoomOut(): void {
    this.setZoom(this.zoom - 0.1);
  }

  zoomReset(): void {
    this.setZoom(1);
  }

  // -------------------------------------------------------------------------
  // Theme and reader mode
  // -------------------------------------------------------------------------

  /** Apply new extension CSS to this view and repaint without reparsing HTML. */
  setExtensionCss(css: string[]): void {
    const next = [...css];
    if (this.destroyed) return;
    this.extensionCss = next;
    if (this.session) {
      this.session.options.extraCss = next;
      this.renderNow();
    }
  }

  refreshTheme(): void {
    const info = this.renderInfo;
    const theme = this.host.theme();
    this.canvas.style.backgroundColor = theme === 'dark' ? '#141416' : '#F5F5F7';
    if (!info) {
      if (this.status.kind === 'newtab') this.clearCanvas();
      return;
    }
    if (info.type === 'internal') {
      const page = buildInternalPage(internalPath(info.url), {
        theme,
        state: this.host.store.state,
        blocklistSize: this.host.store.compiledBlocklist().size,
      });
      if (page) this.renderStatic(page.html, info.url, info, page.title);
    } else if (info.type === 'error') {
      this.renderStatic(errorPage(info.info, theme), this.baseUrl, info, info.info.title);
    } else if (info.type === 'web') {
      if (this.session) {
        this.session.options.prefersColorScheme = theme;
        this.renderNow();
      }
    } else if (info.type === 'reader') {
      const html = buildReaderPage(info.article, { dark: theme === 'dark', originalUrl: info.originalUrl });
      this.renderStatic(html, this.baseUrl, info, info.article.title || this.status.title, { remoteImages: true });
    } else if (info.type === 'text') {
      this.renderStatic(plainTextPage(info.text, info.title, theme), this.baseUrl, info, info.title);
    } else if (info.type === 'image') {
      this.renderStatic(imageViewerPage(info.src, info.title, theme), this.baseUrl, info, info.title);
    } else if (info.type === 'download') {
      this.renderStatic(downloadPage(info.name, info.size, info.url, theme), this.baseUrl, info, info.name);
    }
  }

  setReader(on: boolean): boolean {
    if (on === this.status.reader) return true;
    if (on) {
      if (!this.session || this.originalHtml === '') return false;
      if (!this.readerArticle) this.readerArticle = this.tryReader();
      const article = this.readerArticle;
      if (!article) return false;
      // Capture the original document before replacing the session.
      this.status.reader = true;
      this.status.kind = 'reader';
      this.renderStatic(
        buildReaderPage(article, { dark: this.host.theme() === 'dark', originalUrl: this.baseUrl }),
        this.baseUrl,
        { type: 'reader', article, originalUrl: this.baseUrl },
        article.title || this.status.title,
        { remoteImages: true },
      );
      this.requestedCss.clear();
      this.host.onStatus(this);
      return true;
    }
    if (!this.originalHtml) return false;
    this.seq++; // invalidate pending reader image loads
    const seq = this.seq;
    this.abort = new AbortController();
    this.status.reader = false;
    this.status.kind = 'web';
    this.requestedImages.clear();
    this.requestedCss.clear();
    this.renderStatic(this.originalHtml, this.baseUrl, { type: 'web' }, this.originalTitle || this.status.title, { remoteImages: false });
    void this.loadSubresources(seq, this.baseUrl);
    this.host.onStatus(this);
    return true;
  }

  // -------------------------------------------------------------------------
  // Find in page
  // -------------------------------------------------------------------------

  startFind(query: string): number {
    this.findQuery = query;
    this.recomputeFind();
    return this.matches.length;
  }

  hasFindQuery(): boolean {
    return this.findQuery.length > 0;
  }

  private recomputeFind(): void {
    if (!this.layout || !this.findQuery) {
      this.matches = [];
      this.findIndex = -1;
      return;
    }
    this.matches = findInLayout(this.layout, this.findQuery, false);
    if (this.findIndex >= this.matches.length) this.findIndex = this.matches.length ? 0 : -1;
    if (this.findIndex < 0 && this.matches.length) this.findIndex = 0;
    if (this.matches.length) this.scrollToMatch();
    this.requestPaint();
  }

  private scrollToMatch(): void {
    const m = this.matches[this.findIndex];
    if (!m) return;
    const margin = 60;
    if (m.y < this.scrollY + margin) this.scrollTo(m.y - margin);
    else if (m.y + m.height > this.scrollY + this.viewH - margin) this.scrollTo(m.y + m.height - this.viewH + margin);
  }

  findCount(): number {
    return this.matches.length;
  }

  findPosition(): number {
    return this.findIndex + 1;
  }

  findStep(dir: 1 | -1): void {
    if (!this.matches.length) return;
    this.findIndex = (this.findIndex + dir + this.matches.length) % this.matches.length;
    this.scrollToMatch();
    this.requestPaint();
  }

  clearFind(): void {
    if (!this.findQuery && !this.matches.length) return;
    this.findQuery = '';
    this.matches = [];
    this.findIndex = -1;
    this.requestPaint();
  }

  // -------------------------------------------------------------------------
  // Interaction: links, overlays and actions
  // -------------------------------------------------------------------------

  private pagePoint(e: MouseEvent): { x: number; y: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    // The canvas can be CSS-scaled if the window was resized between frames.
    const sx = this.cssW / rect.width;
    const sy = this.cssH / rect.height;
    const px = (e.clientX - rect.left) * sx;
    const py = (e.clientY - rect.top) * sy;
    return { x: px / this.zoom, y: py / this.zoom + this.scrollY };
  }

  private anchorAt(el: QNode | null): QElement | null {
    let node: QNode | null = el;
    while (node) {
      if (isElement(node) && node.tagName === 'a' && node.getAttribute('href')) return node;
      node = node.parentNode;
    }
    return null;
  }

  private onCanvasMove(e: MouseEvent): void {
    if (!this.layout) return;
    const pt = this.pagePoint(e);
    if (!pt) return;
    let el: QNode | null = null;
    try {
      el = hitTest(this.layout, pt.x, pt.y);
    } catch {
      el = null;
    }
    const anchor = this.anchorAt(el);
    this.canvas.style.cursor = anchor ? 'pointer' : 'default';
  }

  private onCanvasClick(e: MouseEvent): void {
    if (!this.layout) return;
    const pt = this.pagePoint(e);
    if (!pt) return;
    let el: QElement | null = null;
    try {
      el = hitTest(this.layout, pt.x, pt.y);
    } catch {
      return;
    }
    // Elements with data-action get DOM overlay buttons; this is a fallback.
    let node: QNode | null = el;
    while (node) {
      if (isElement(node)) {
        const action = node.getAttribute('data-action');
        if (action) {
          this.host.onAction(action);
          return;
        }
      }
      node = node.parentNode;
    }
    const anchor = this.anchorAt(el);
    if (!anchor) return;
    const href = anchor.getAttribute('href') ?? '';
    if (!href || /^javascript:/i.test(href)) return;
    const target = resolveUrl(href, this.baseUrl);
    if ((anchor.getAttribute('target') ?? '') === '_blank') this.host.onNewTab(target);
    else this.host.onNavigate(target);
  }

  private buildOverlay(): void {
    innerOverlayClear(this.overlay);
    this.overlayBtns = [];
    const layout = this.layout;
    const session = this.session;
    if (!layout || !session) return;
    walkElements(session.document, (el) => {
      const action = el.getAttribute('data-action');
      if (!action) return;
      const box = layout.boxForElement.get(el);
      if (!box || box.width <= 0 || box.height <= 0) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hit-btn';
      btn.tabIndex = 0;
      const label = el.getAttribute('aria-label') || el.textContent.trim().replace(/\s+/g, ' ').slice(0, 80) || action;
      btn.setAttribute('aria-label', label);
      const role = el.getAttribute('role');
      if (role === 'switch') btn.setAttribute('aria-pressed', el.getAttribute('aria-checked') === 'true' ? 'true' : 'false');
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const current = el.getAttribute('data-action');
        if (current) this.host.onAction(current);
      });
      this.overlay.appendChild(btn);
      this.overlayBtns.push({ action, el, btn });
    });
    this.positionOverlay();
  }

  private positionOverlay(): void {
    const layout = this.layout;
    if (!layout) return;
    for (const item of this.overlayBtns) {
      const box = layout.boxForElement.get(item.el);
      if (!box) continue;
      const s = item.btn.style;
      s.left = `${box.x * this.zoom}px`;
      s.top = `${(box.y - this.scrollY) * this.zoom}px`;
      s.width = `${box.width * this.zoom}px`;
      s.height = `${box.height * this.zoom}px`;
      const visible = box.y + box.height > this.scrollY && box.y < this.scrollY + this.viewH;
      s.display = visible ? 'block' : 'none';
    }
  }

  // -------------------------------------------------------------------------
  // Errors and benchmarks
  // -------------------------------------------------------------------------

  /** Stop a running load (Escape or the stop button). */
  stop(): void {
    if (!this.status.loading) return;
    this.seq++;
    this.abort?.abort();
    this.abort = null;
    this.status.loading = false;
    if (!this.layout && !this.session) {
      this.showError('network_error', this.status.url || '', 'Loading was stopped.');
      return;
    }
    this.host.onStatus(this);
  }

  showError(code: string, url: string, detail?: string): void {
    const info = errorInfo(code, url, detail);
    const theme = this.host.theme();
    this.session = null;
    this.layout = null;
    this.status = {
      ...makeStatus(url),
      title: info.title,
      kind: 'error',
      loading: false,
      errorCode: code,
    };
    this.baseUrl = url;
    this.renderStatic(errorPage(info, theme), url, { type: 'error', info }, info.title);
    this.host.onStatus(this);
  }

  /** Run a micro benchmark on the current document, or a built-in stress page. */
  benchmark(): { parseMs: number; styleMs: number; layoutMs: number; paintMs: number; totalMs: number; commands: number; contentHeight: number; nodes: number } | null {
    const session = this.session;
    if (!session) return null;
    try {
      const out = session.render({ scrollY: 0 });
      let nodes = 0;
      walkElements(out.document, () => {
        nodes++;
      });
      return {
        parseMs: out.timings.parseMs,
        styleMs: out.timings.styleMs,
        layoutMs: out.timings.layoutMs,
        paintMs: out.timings.paintMs,
        totalMs: out.timings.totalMs,
        commands: out.commands.length,
        contentHeight: out.layout.contentHeight,
        nodes,
      };
    } catch {
      return null;
    }
  }

  /** Timings from the last full render. */
  getTimings(): RenderTimings | null {
    return this.timings;
  }

}

function innerOverlayClear(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function downloadPage(name: string, size: number, url: string, theme: 'light' | 'dark'): string {
  const dark = theme === 'dark';
  const bg = dark ? '#141416' : '#F5F5F7';
  const surface = dark ? '#1C1C1E' : '#FFFFFF';
  const ink = dark ? '#F5F5F7' : '#1D1D1F';
  const muted = dark ? '#A1A1AA' : '#6E6E73';
  const line = dark ? '#3A3A3C' : '#E3E3E8';
  const accent = dark ? '#FBD020' : '#5AC8FA';
  const accentInk = dark ? '#1C1C1E' : '#08283A';
  const safe = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${safe(name)}</title><style>
    html, body { margin: 0; padding: 0; background-color: ${bg}; }
    body { color: ${ink}; font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
    .wrap { max-width: 560px; margin: 0 auto; padding: 46px 24px; text-align: center; }
    .art { display: inline-block; width: 72px; height: 72px; border-radius: 24px; background-color: ${line}; margin-bottom: 18px; }
    h1 { font-size: 28px; font-weight: 800; letter-spacing: -0.02em; margin: 0 0 8px 0; }
    p { color: ${muted}; font-size: 15px; line-height: 1.55; margin: 0 0 8px 0; }
    .file { background-color: ${surface}; border: 1px solid ${line}; border-radius: 16px; padding: 16px 18px; margin: 20px 0; text-align: left; }
    .name { font-size: 15px; font-weight: 700; display: block; overflow-wrap: break-word; }
    .meta { font-size: 12.5px; color: ${muted}; display: block; margin-top: 3px; overflow-wrap: break-word; }
    .btn { display: inline-block; padding: 9px 16px; border-radius: 10px; background-color: ${accent}; color: ${accentInk}; font-weight: 700; font-size: 14px; margin: 4px 5px; }
    .btn.alt { background-color: ${surface}; color: ${ink}; border: 1px solid ${line}; }
  </style></head><body><div class="wrap">
    <span class="art"></span>
    <h1>Download started</h1>
    <p>Quadton fetched this file through the proxy and gave it to your browser's download manager. The file is listed on the downloads page.</p>
    <div class="file"><span class="name">${safe(name)}</span><span class="meta">${safe(formatBytes(size))} \u00b7 ${safe(url)}</span></div>
    <a class="btn" href="quadton://downloads">Open downloads</a><a class="btn alt" href="quadton://gallery">Gallery</a>
  </div></body></html>`;
}

