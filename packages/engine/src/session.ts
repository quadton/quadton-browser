// High-level render pipeline and streaming session (SSR-free, synchronous render).

import { QDocument, QElement, walkElements } from './dom';
import { HTMLParser } from './html/parser';
import { computeStyleTree, Style, StyleOptions } from './css/cascade';
import { layoutDocument } from './layout/layout';
import { ImageResource, LayoutResult } from './layout/types';
import { paintLayout, PaintCommand, PaintOptions } from './paint/paint';

export interface RenderOptions {
  viewportWidth: number;
  viewportHeight: number;
  prefersColorScheme?: 'light' | 'dark';
  measureText?: (text: string, font: string) => number;
  images?: Record<string, ImageResource>;
  stylesheets?: Record<string, string>;
  baseUrl?: string;
  extraCss?: string[];
  uaStylesheet?: string;
}

export interface RenderTimings {
  parseMs: number;
  styleMs: number;
  layoutMs: number;
  paintMs: number;
  totalMs: number;
}

export interface RenderOutput {
  document: QDocument;
  styles: Map<QElement, Style>;
  layout: LayoutResult;
  commands: PaintCommand[];
  timings: RenderTimings;
}

function now(): number {
  const p = (globalThis as { performance?: { now?: () => number } }).performance;
  return p && typeof p.now === 'function' ? p.now() : Date.now();
}

/**
 * A streaming render session. Feed HTML chunks with push(), add fetched CSS and
 * images as they arrive, then call render() as often as needed. Every render is fast
 * enough for progressive updates while the document is still loading.
 */
export class RenderSession {
  readonly parser: HTMLParser;
  readonly options: RenderOptions;
  readonly stylesheets: Record<string, string> = {};
  readonly images: Record<string, ImageResource> = {};
  readonly extraCss: string[] = [];
  private lastParseMs = 0;
  private docDirty = true;
  private styleCache: { styles: Map<QElement, Style>; key: string } | null = null;

  constructor(options: RenderOptions) {
    this.options = { ...options };
    this.parser = new HTMLParser();
  }

  get document(): QDocument {
    return this.parser.document;
  }

  push(chunk: string): void {
    const t0 = now();
    this.parser.push(chunk);
    this.lastParseMs += now() - t0;
    this.docDirty = true;
  }

  finish(): void {
    const t0 = now();
    this.parser.end();
    this.lastParseMs += now() - t0;
    this.docDirty = true;
  }

  addStylesheet(href: string, css: string): void {
    this.stylesheets[href] = css;
    this.docDirty = true;
  }

  addImage(src: string, resource: ImageResource): void {
    this.images[src] = resource;
  }

  /** Compute styles, layout and paint for the current document state. */
  render(paintOpts: PaintOptions = {}): RenderOutput {
    const allSheets = { ...this.options.stylesheets, ...this.stylesheets };
    const allExtra = [...(this.options.extraCss ?? []), ...this.extraCss];
    const styleOpts: StyleOptions = {
      viewportWidth: this.options.viewportWidth,
      viewportHeight: this.options.viewportHeight,
      prefersColorScheme: this.options.prefersColorScheme,
      stylesheets: allSheets,
      baseUrl: this.options.baseUrl,
      extraCss: allExtra,
      uaStylesheet: this.options.uaStylesheet,
    };
    // Reuse computed styles when only images or scroll changed: real pages have several MB of CSS.
    let sheetKey = '';
    const keys = Object.keys(allSheets).sort();
    for (const k of keys) sheetKey += k.length + ':' + allSheets[k].length + ';';
    if (this.options.uaStylesheet !== undefined) sheetKey += '|ua:' + this.options.uaStylesheet.length;
    const cacheKey = `${styleOpts.viewportWidth}x${styleOpts.viewportHeight}|${styleOpts.prefersColorScheme ?? 'light'}|${styleOpts.baseUrl ?? ''}|${allExtra.length}|${sheetKey}`;
    const t0 = now();
    let styles: Map<QElement, Style>;
    if (!this.docDirty && this.styleCache && this.styleCache.key === cacheKey) {
      styles = this.styleCache.styles;
    } else {
      styles = computeStyleTree(this.document, styleOpts);
      this.styleCache = { styles, key: cacheKey };
      this.docDirty = false;
    }
    const t1 = now();
    const layout = layoutDocument(this.document, styles, {
      viewportWidth: this.options.viewportWidth,
      viewportHeight: this.options.viewportHeight,
      measureText: this.options.measureText,
      images: { ...(this.options.images ?? {}), ...this.images },
    });
    const t2 = now();
    const images = { ...(this.options.images ?? {}), ...this.images };
    const commands = paintLayout(layout, { ...paintOpts, images });
    const t3 = now();
    const parseMs = this.lastParseMs;
    this.lastParseMs = 0;
    return {
      document: this.document,
      styles,
      layout,
      commands,
      timings: { parseMs, styleMs: t1 - t0, layoutMs: t2 - t1, paintMs: t3 - t2, totalMs: t3 - t0 + parseMs },
    };
  }
}

/** Parse, style, lay out and paint a complete HTML string. */
export function renderHTML(html: string, options: RenderOptions, paintOpts: PaintOptions = {}): RenderOutput {
  const t0 = now();
  const session = new RenderSession(options);
  session.push(html);
  session.finish();
  const parseMs = now() - t0;
  const out = session.render(paintOpts);
  out.timings.parseMs = parseMs;
  out.timings.totalMs = parseMs + out.timings.styleMs + out.timings.layoutMs + out.timings.paintMs;
  return out;
}

/** CSS background/mask image URLs that the host should fetch for the current layout. */
export function collectStyleImageRequests(
  doc: QDocument,
  styles: Map<QElement, Style>,
  layout?: LayoutResult,
): { raw: string; y: number }[] {
  const out: { raw: string; y: number }[] = [];
  const seen = new Set<string>();
  walkElements(doc, (el) => {
    const style = styles.get(el);
    if (!style) return;
    const box = layout?.boxForElement.get(el);
    const y = box ? box.y : 0;
    for (const prop of ['background-image', 'mask-image', '-webkit-mask-image', 'list-style-image']) {
      const value = style.get(prop) || '';
      if (!value || value === 'none') continue;
      for (const m of value.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
        const raw = (m[1] ?? m[2] ?? m[3] ?? '').trim();
        if (!raw || seen.has(raw)) continue;
        seen.add(raw);
        out.push({ raw, y });
      }
    }
  });
  return out;
}

/** URLs that the host should fetch before/while rendering. */
export function collectResourceRequests(doc: QDocument): { stylesheets: string[]; images: string[] } {
  const stylesheets: string[] = [];
  const images: string[] = [];
  walkElements(doc, (el) => {
    if (el.tagName === 'link') {
      const rel = (el.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
      const href = el.getAttribute('href');
      if (rel.includes('stylesheet') && href) stylesheets.push(href);
    } else if (el.tagName === 'img') {
      const src = el.getAttribute('src');
      if (src) images.push(src);
    } else if (el.tagName === 'source') {
      const src = el.getAttribute('src');
      if (src) images.push(src);
    }
    const style = el.getAttribute('style');
    if (style) {
      for (const m of style.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
        const u = (m[1] ?? m[2] ?? m[3] ?? '').trim();
        if (u) images.push(u);
      }
    }
  });
  return { stylesheets, images };
}
