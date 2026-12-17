// Cascade, specificity, inheritance and computed styles.

import { QDocument, QElement, QNode, walkElements, ELEMENT_NODE } from '../dom';
import { compareSpecificity, matchSpecificity, SelectorList } from './selectors';
import {
  CSSDeclaration,
  CSSRule,
  MediaEnv,
  mediaMatches,
  parseCSS,
  parseDeclarationList,
} from './parser';
import { INHERITED_PROPERTIES, INITIAL_VALUES, KNOWN_PROPERTIES } from './properties';
import { evaluateLength, LengthContext, parseColor, RGBA, colorToCss, BLACK } from './values';

/** Baseline user-agent stylesheet. */
export const UA_STYLESHEET = `
html, body, div, p, h1, h2, h3, h4, h5, h6, ul, ol, li, dl, dt, dd, blockquote, pre, table,
thead, tbody, tfoot, tr, td, th, caption, figure, figcaption, section, article, aside, header,
footer, nav, main, form, fieldset, legend, address, hr, menu, details, summary, center, dialog { display: block; }
head, title, meta, link, style, script, noscript, template, base, param, source, track, datalist, option, optgroup { display: none; }
li { display: list-item; }
table { display: table; border-spacing: 0; }
thead { display: table-header-group; }
tbody { display: table-row-group; }
tfoot { display: table-footer-group; }
tr { display: table-row; }
td, th { display: table-cell; }
caption { display: table-caption; }
col { display: table-column; }
colgroup { display: table-column-group; }
span, a, em, strong, b, i, u, s, del, ins, code, kbd, samp, var, small, big, sub, sup, mark, abbr, cite, dfn, q, time, label, br, wbr, bdi, bdo, ruby, rt, rp, data, font { display: inline; }
img, svg, canvas, video, audio, iframe, input, select, textarea, button, meter, progress { display: inline-block; }
[hidden] { display: none; }
body { margin: 8px; }
h1 { font-size: 2em; margin: 0.67em 0; font-weight: bold; }
h2 { font-size: 1.5em; margin: 0.83em 0; font-weight: bold; }
h3 { font-size: 1.17em; margin: 1em 0; font-weight: bold; }
h4 { margin: 1.33em 0; font-weight: bold; }
h5 { font-size: 0.83em; margin: 1.67em 0; font-weight: bold; }
h6 { font-size: 0.67em; margin: 2.33em 0; font-weight: bold; }
p { margin: 1em 0; }
blockquote { margin: 1em 40px; }
ul, ol, menu { margin: 1em 0; padding-left: 40px; }
ul { list-style-type: disc; }
ol { list-style-type: decimal; }
dl { margin: 1em 0; }
dd { margin-left: 40px; }
pre { font-family: monospace; white-space: pre; margin: 1em 0; }
code, kbd, samp, tt { font-family: monospace; }
b, strong, th { font-weight: bold; }
i, em, cite, dfn, var, address { font-style: italic; }
small { font-size: smaller; }
big { font-size: larger; }
u, ins { text-decoration-line: underline; }
s, strike, del { text-decoration-line: line-through; }
a:any-link { color: #0b57d0; text-decoration-line: underline; }
th { text-align: center; }
td, th { padding: 1px; vertical-align: middle; }
hr { border: 1px solid #808080; margin: 0.5em auto; height: 0; }
mark { background-color: #ffff00; color: #000000; }
center { text-align: center; }
input, button, select, textarea { font-family: sans-serif; font-size: 13.33px; color: #000000; background-color: #ffffff; }
button, input[type="submit"], input[type="button"], input[type="reset"] { display: inline-block; background-color: #efefef; border: 1px solid #767676; border-radius: 3px; padding: 2px 8px; text-align: center; }
input { border: 1px solid #767676; border-radius: 3px; padding: 2px 4px; }
textarea { border: 1px solid #767676; padding: 2px 4px; white-space: pre-wrap; }
select { border: 1px solid #767676; border-radius: 3px; padding: 2px 4px; background-color: #ffffff; }
img { max-width: none; }
figure { margin: 1em 40px; }
`;

export interface ComputedStyle {
  readonly values: Record<string, string>;
  readonly custom: Record<string, string>;
}

export class Style {
  constructor(
    public readonly values: Record<string, string>,
    public readonly custom: Record<string, string> = {},
  ) {}
  get(prop: string): string {
    return this.values[prop] ?? INITIAL_VALUES[prop] ?? '';
  }
  getColor(prop: string): RGBA {
    return parseColor(this.values[prop] ?? '') ?? BLACK;
  }
  getNumber(prop: string, fallback = 0): number {
    const v = parseFloat(this.values[prop] ?? '');
    return Number.isFinite(v) ? v : fallback;
  }
  is(prop: string, value: string): boolean {
    return (this.values[prop] ?? '').toLowerCase() === value;
  }
}

export interface StyleOptions {
  viewportWidth?: number;
  viewportHeight?: number;
  prefersColorScheme?: 'light' | 'dark';
  /** Contents of linked stylesheets, keyed by the href used in <link>. */
  stylesheets?: Record<string, string>;
  /** Extra author CSS appended after document styles. */
  extraCss?: string[];
  /** Replace the built-in UA stylesheet (mostly for tests). */
  uaStylesheet?: string;
}

interface CompiledRule {
  origin: 0 | 1; // 0 = UA, 1 = author
  selectors: SelectorList;
  declarations: CSSDeclaration[];
  order: number;
}

type Priority = [number, number, number, number, number, number, number];

function comparePriority(a: Priority, b: Priority): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function originWeight(origin: 0 | 1, important: boolean): number {
  if (origin === 0) return important ? 3 : 0;
  return important ? 2 : 1;
}

const ROOT_FONT_SIZE = 16;
const FONT_SIZE_KEYWORDS: Record<string, number> = {
  'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32,
};

const COLOR_PROPERTIES = new Set([
  'color', 'background-color', 'border-top-color', 'border-right-color', 'border-bottom-color',
  'border-left-color', 'outline-color', 'text-decoration-color',
]);

const LENGTH_PROPERTIES = new Set([
  'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'top', 'right', 'bottom', 'left',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right',
  'padding-bottom', 'padding-left', 'text-indent', 'row-gap', 'column-gap', 'flex-basis',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
]);

const BORDER_WIDTH_PROPERTIES = new Set(['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'outline-width']);
const BORDER_WIDTH_KEYWORDS: Record<string, string> = { thin: '1px', medium: '3px', thick: '5px' };

function substituteVars(value: string, custom: Record<string, string>, depth = 0): string {
  if (depth > 12 || !value.includes('var(')) return value;
  let out = '';
  let i = 0;
  while (i < value.length) {
    const idx = value.indexOf('var(', i);
    if (idx === -1) {
      out += value.slice(i);
      break;
    }
    out += value.slice(i, idx);
    // Find matching close paren.
    let depthParen = 0;
    let j = idx + 3;
    let comma = -1;
    for (; j < value.length; j++) {
      const ch = value[j];
      if (ch === '(') depthParen++;
      else if (ch === ')') {
        depthParen--;
        if (depthParen === 0) break;
      } else if (ch === ',' && depthParen === 1 && comma === -1) comma = j;
    }
    if (j >= value.length) {
      out += value.slice(idx);
      break;
    }
    const name = value.slice(idx + 4, comma === -1 ? j : comma).trim();
    const fallback = comma === -1 ? '' : value.slice(comma + 1, j).trim();
    let replacement: string | undefined;
    if (name.startsWith('--') && name in custom) {
      replacement = substituteVars(custom[name], custom, depth + 1);
    }
    if (replacement === undefined || replacement === '') replacement = fallback ? substituteVars(fallback, custom, depth + 1) : '';
    out += replacement;
    i = j + 1;
  }
  return out;
}

function flattenRules(rules: CSSRule[], env: MediaEnv, out: CompiledRule[], origin: 0 | 1): void {
  for (const r of rules) {
    if (r.type === 'style') out.push({ origin, selectors: r.selectors, declarations: r.declarations, order: r.order });
    else if (r.type === 'media' && mediaMatches(r.query, env)) flattenRules(r.rules, env, out, origin);
  }
}

function collectAuthorCss(doc: QDocument, opts: StyleOptions): string[] {
  const sheets: string[] = [];
  const seenLinks = new Set<string>();
  walkElements(doc, (el) => {
    if (el.tagName === 'style') {
      sheets.push(el.textContent);
    } else if (el.tagName === 'link') {
      const rel = (el.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
      if (!rel.includes('stylesheet')) return;
      const href = el.getAttribute('href');
      if (!href) return;
      const css = opts.stylesheets?.[href] ?? opts.stylesheets?.[href.trim()];
      if (css !== undefined && !seenLinks.has(href)) {
        seenLinks.add(href);
        sheets.push(css);
      }
    }
  });
  if (opts.extraCss) sheets.push(...opts.extraCss);
  return sheets;
}

/**
 * Compute styles for every element in the document.
 * Returns a map from element to its computed style.
 */
export function computeStyleTree(doc: QDocument, options: StyleOptions = {}): Map<QElement, Style> {
  const vw = options.viewportWidth ?? 1280;
  const vh = options.viewportHeight ?? 800;
  const env: MediaEnv = { width: vw, height: vh, prefersColorScheme: options.prefersColorScheme ?? 'light' };
  const uaRules: CompiledRule[] = [];
  const uaParsed = parseCSS(options.uaStylesheet ?? UA_STYLESHEET);
  flattenRules(uaParsed.rules, env, uaRules, 0);

  const authorRules: CompiledRule[] = [];
  let order = uaParsed.nextOrder + 1;
  for (const sheet of collectAuthorCss(doc, options)) {
    const parsed = parseCSS(sheet, order);
    order = parsed.nextOrder + 1;
    flattenRules(parsed.rules, env, authorRules, 1);
  }

  const result = new Map<QElement, Style>();
  let rootFontSize = ROOT_FONT_SIZE;

  const computeElement = (el: QElement, parentStyle: Style | null, isRoot: boolean): Style => {
    // 1. Cascade declared values.
    const winners = new Map<string, { value: string; priority: Priority }>();
    const declare = (decl: CSSDeclaration, origin: 0 | 1, spec: readonly number[], ruleOrder: number, declIndex: number) => {
      if (!decl.property.startsWith('--') && !KNOWN_PROPERTIES.has(decl.property)) return;
      const weight = originWeight(origin, decl.important);
      const priority: Priority = [weight, spec[0] ?? 0, spec[1] ?? 0, spec[2] ?? 0, spec[3] ?? 0, ruleOrder, declIndex];
      const existing = winners.get(decl.property);
      if (!existing || comparePriority(priority, existing.priority) >= 0) {
        winners.set(decl.property, { value: decl.value, priority });
      }
    };
    for (const rule of uaRules) {
      const spec = matchSpecificity(el, rule.selectors);
      if (!spec) continue;
      rule.declarations.forEach((d, i) => declare(d, 0, spec, rule.order, i));
    }
    for (const rule of authorRules) {
      const spec = matchSpecificity(el, rule.selectors);
      if (!spec) continue;
      rule.declarations.forEach((d, i) => declare(d, 1, spec, rule.order, i));
    }
    const inline = el.getAttribute('style');
    if (inline) {
      parseDeclarationList(inline).forEach((d, i) => declare(d, 1, [1, 0, 0, 0], Number.MAX_SAFE_INTEGER - 1, i));
    }

    // 2. Custom properties (inherited).
    const custom: Record<string, string> = { ...(parentStyle?.custom ?? {}) };
    for (const [prop, win] of winners) {
      if (prop.startsWith('--')) custom[prop] = win.value;
    }

    const parentFontSize = parentStyle ? parseFloat(parentStyle.get('font-size')) || ROOT_FONT_SIZE : ROOT_FONT_SIZE;
    const remBase = isRoot ? ROOT_FONT_SIZE : rootFontSize;
    const values: Record<string, string> = {};

    const declared = (prop: string): string | undefined => {
      const win = winners.get(prop);
      if (!win) return undefined;
      return substituteVars(win.value, custom).trim();
    };

    // 3. font-size first (em units depend on it).
    let fontSize = parentFontSize;
    const fsRaw = declared('font-size');
    if (fsRaw !== undefined) {
      const fs = fsRaw.toLowerCase();
      if (fs === 'inherit') fontSize = parentFontSize;
      else if (fs === 'initial' || fs === 'unset' || fs === 'revert') fontSize = ROOT_FONT_SIZE;
      else if (fs in FONT_SIZE_KEYWORDS) fontSize = FONT_SIZE_KEYWORDS[fs];
      else if (fs === 'smaller') fontSize = parentFontSize * 0.8333;
      else if (fs === 'larger') fontSize = parentFontSize * 1.2;
      else {
        const ctx: LengthContext = { fontSize: parentFontSize, rootFontSize: remBase, viewportWidth: vw, viewportHeight: vh, percentBase: parentFontSize };
        const px = evaluateLength(fs, ctx);
        if (px !== null) fontSize = Math.max(0, px);
      }
    }
    fontSize = Math.round(fontSize * 100) / 100;
    values['font-size'] = `${fontSize}px`;
    if (isRoot) rootFontSize = fontSize;

    const ctx: LengthContext = { fontSize, rootFontSize: isRoot ? fontSize : rootFontSize, viewportWidth: vw, viewportHeight: vh, percentBase: null };

    // Resolve `color` first: border colours and text decorations use currentColor.
    const propOrder = ['color', ...Object.keys(INITIAL_VALUES).filter((p) => p !== 'color')];
    for (const prop of propOrder) {
      if (prop === 'font-size' || prop === 'z-index-auto' || prop === 'margin' || prop === 'padding' || prop === 'overflow') continue;
      let raw = declared(prop);
      const inherited = INHERITED_PROPERTIES.has(prop);
      if (raw === undefined) {
        if (inherited && parentStyle) values[prop] = parentStyle.get(prop);
        else values[prop] = INITIAL_VALUES[prop] ?? '';
        continue;
      }
      let lower = raw.toLowerCase();
      if (lower === 'inherit' || lower === 'unset') {
        if (inherited && parentStyle) {
          values[prop] = parentStyle.get(prop);
          continue;
        }
        if (lower === 'unset') {
          values[prop] = INITIAL_VALUES[prop] ?? '';
          continue;
        }
        raw = parentStyle ? parentStyle.get(prop) : INITIAL_VALUES[prop] ?? '';
        lower = raw.toLowerCase();
      } else if (lower === 'initial' || lower === 'revert') {
        values[prop] = INITIAL_VALUES[prop] ?? '';
        continue;
      }

      // Font-relative keywords.
      if (prop === 'font-weight') {
        const pWeight = parseFloat(parentStyle?.get('font-weight') ?? '400') || 400;
        if (lower === 'normal') raw = '400';
        else if (lower === 'bold') raw = '700';
        else if (lower === 'bolder') raw = String(pWeight < 600 ? 700 : 900);
        else if (lower === 'lighter') raw = String(pWeight > 500 ? 400 : 100);
        else if (/^[1-9]00$/.test(lower)) raw = lower;
        else raw = parentStyle?.get('font-weight') ?? '400';
        values[prop] = raw;
        continue;
      }
      if (prop === 'line-height') {
        if (lower === 'normal') values[prop] = 'normal';
        else if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(lower)) {
          const n = parseFloat(lower);
          values[prop] = n > 0 ? lower : 'normal';
        } else {
          const lctx: LengthContext = { ...ctx, percentBase: fontSize };
          const px = evaluateLength(lower, lctx);
          if (px !== null && px >= 0) values[prop] = `${px}px`;
          else values[prop] = 'normal';
        }
        continue;
      }
      if (COLOR_PROPERTIES.has(prop)) {
        const current = parseColor(values['color'] ?? '#000000') ?? BLACK;
        const parsed = parseColor(raw, prop === 'color' && inherited && parentStyle ? parentStyle.getColor('color') : current);
        if (parsed) values[prop] = colorToCss(parsed);
        else values[prop] = inherited && parentStyle ? parentStyle.get('color') : INITIAL_VALUES[prop] ?? '';
        continue;
      }
      if (BORDER_WIDTH_PROPERTIES.has(prop)) {
        if (lower in BORDER_WIDTH_KEYWORDS) values[prop] = BORDER_WIDTH_KEYWORDS[lower];
        else {
          const px = evaluateLength(lower, ctx);
          values[prop] = px !== null && px >= 0 ? `${px}px` : INITIAL_VALUES[prop] ?? '0px';
        }
        continue;
      }
      if (LENGTH_PROPERTIES.has(prop)) {
        if (lower === 'auto' || lower === 'none' || lower === 'content' || lower === 'min-content' || lower === 'max-content') {
          values[prop] = lower;
          continue;
        }
        const px = evaluateLength(lower, ctx);
        if (px !== null) values[prop] = `${Math.round(px * 1000) / 1000}px`;
        else if (/^[+-]?(\d+\.?\d*|\.\d+)%$/.test(lower) && prop !== 'flex-basis') values[prop] = lower;
        else if (prop === 'flex-basis' && /^[+-]?(\d+\.?\d*|\.\d+)%$/.test(lower)) values[prop] = lower;
        else values[prop] = prop === 'width' || prop === 'height' ? 'auto' : INITIAL_VALUES[prop] ?? '';
        continue;
      }
      if (prop === 'letter-spacing' || prop === 'word-spacing') {
        if (lower === 'normal') values[prop] = 'normal';
        else {
          const px = evaluateLength(lower, ctx);
          values[prop] = px !== null ? `${px}px` : 'normal';
        }
        continue;
      }
      if (prop === 'vertical-align') {
        const kw = ['baseline', 'middle', 'top', 'bottom', 'text-top', 'text-bottom', 'sub', 'super'];
        if (kw.includes(lower)) values[prop] = lower;
        else {
          const px = evaluateLength(lower, { ...ctx, percentBase: fontSize });
          values[prop] = px !== null ? `${px}px` : 'baseline';
        }
        continue;
      }
      if (prop === 'font-family') {
        values[prop] = raw.replace(/\s+/g, ' ').trim();
        continue;
      }
      if (prop === 'opacity') {
        const n = parseFloat(lower);
        values[prop] = Number.isFinite(n) ? String(Math.max(0, Math.min(1, n))) : '1';
        continue;
      }
      if (prop === 'z-index') {
        values[prop] = /^[+-]?\d+$/.test(lower) ? String(parseInt(lower, 10)) : 'auto';
        continue;
      }
      if (prop === 'border-spacing') {
        const parts = lower.split(/\s+/);
        const resolved = parts.map((part) => {
          const px = evaluateLength(part, ctx);
          return px !== null ? `${px}px` : part;
        });
        values[prop] = resolved.join(' ');
        continue;
      }
      values[prop] = lower;
    }

    // Borders with style none/hidden have zero width in computed styles.
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const bs = values[`border-${side}-style`];
      if (!bs || bs === 'none' || bs === 'hidden') values[`border-${side}-width`] = '0px';
    }
    // Normalize some keywords.
    if (values['background-image'] && values['background-image'] !== 'none') values['background-image'] = rawPreserve(declared('background-image') ?? values['background-image']);
    if (values['font-family'] && /^["']/.test(values['font-family'])) values['font-family'] = values['font-family'].replace(/^["']|["']$/g, '');

    const style = new Style(values, custom);
    result.set(el, style);
    return style;
  };

  const walk = (node: QNode, parentStyle: Style | null, root: boolean): void => {
    for (const child of node.childNodes) {
      if (child.nodeType !== ELEMENT_NODE) continue;
      const el = child as QElement;
      const style = computeElement(el, parentStyle, root);
      walk(el, style, false);
    }
  };

  // The root html element uses initial values as its parent.
  const rootEl = doc.documentElement;
  if (rootEl) {
    const rootStyle = computeElement(rootEl, null, true);
    walk(rootEl, rootStyle, false);
  }
  return result;
}

function rawPreserve(v: string): string {
  return v;
}

/** Helper for layout/tests: compute styles for a single element tree. */
export function computeStyles(doc: QDocument, options: StyleOptions = {}): Map<QElement, Style> {
  return computeStyleTree(doc, options);
}
