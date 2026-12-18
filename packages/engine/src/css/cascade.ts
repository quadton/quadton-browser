// Cascade, specificity, inheritance and computed styles.

import { QDocument, QElement, QNode, walkElements, ELEMENT_NODE } from '../dom';
import { compareSpecificity, matchSpecificity, SelectorList, CompoundSelector } from './selectors';
import {
  CSSDeclaration,
  CSSRule,
  MediaEnv,
  mediaMatches,
  parseCSS,
  parseDeclarationList,
} from './parser';
import { INHERITED_PROPERTIES, INITIAL_VALUES, KNOWN_PROPERTIES, expandDeclaration } from './properties';
import { evaluateLength, LengthContext, parseColor, RGBA, colorToCss, BLACK } from './values';

/** Baseline user-agent stylesheet. */
export const UA_STYLESHEET = `
html, body, div, p, h1, h2, h3, h4, h5, h6, ul, ol, li, dl, dt, dd, blockquote, pre, table,
thead, tbody, tfoot, tr, td, th, caption, figure, figcaption, section, article, aside, header,
footer, nav, main, form, fieldset, legend, address, hr, menu, details, summary, center, dialog, noscript { display: block; }
head, title, meta, link, style, script, template, base, param, source, track, datalist, option, optgroup { display: none; }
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
h1 { font-size: 2em; margin: 0.67em 0; font-weight: bold; line-height: 1.2; }
h2 { font-size: 1.5em; margin: 0.83em 0; font-weight: bold; line-height: 1.25; }
h3 { font-size: 1.17em; margin: 1em 0; font-weight: bold; }
h4 { font-size: 1em; margin: 1.33em 0; font-weight: bold; }
h5 { font-size: 0.83em; margin: 1.67em 0; font-weight: bold; }
h6 { font-size: 0.67em; margin: 2.33em 0; font-weight: bold; }
p { margin: 1em 0; }
blockquote { margin: 1em 40px; }
ul, ol, menu { margin: 1em 0; padding-left: 40px; }
ul { list-style-type: disc; }
ol { list-style-type: decimal; }
ul ul, ol ul { list-style-type: circle; }
dl { margin: 1em 0; }
dt { font-weight: bold; }
dd { margin-left: 40px; }
pre { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; white-space: pre; margin: 1em 0; padding: 8px 10px; background-color: #f6f8fa; border-radius: 4px; overflow-x: auto; }
code, kbd, samp, tt { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
code { background-color: #f3f4f6; padding: 1px 3px; border-radius: 3px; }
pre code { background-color: transparent; padding: 0; }
b, strong, th { font-weight: bold; }
i, em, cite, dfn, var, address { font-style: italic; }
small { font-size: smaller; }
big { font-size: larger; }
u, ins { text-decoration-line: underline; }
s, strike, del { text-decoration-line: line-through; }
a:any-link { color: #0b57d0; text-decoration-line: underline; cursor: pointer; }
th { text-align: center; }
td, th { padding: 1px; vertical-align: middle; }
td[align="right"] { padding-right: 4px; }
td.votelinks { padding-right: 4px; }
hr { border: 1px solid #d0d7de; margin: 0.5em auto; height: 0; }
mark { background-color: #ffff00; color: #000000; }
center { text-align: -webkit-center; }
input, button, select, textarea { font-family: sans-serif; font-size: 13.33px; color: #000000; background-color: #ffffff; }
button, input[type="submit"], input[type="button"], input[type="reset"] { display: inline-block; background-color: #efefef; border: 1px solid #767676; border-radius: 3px; padding: 2px 8px; text-align: center; }
input { border: 1px solid #767676; border-radius: 3px; padding: 2px 4px; }
textarea { border: 1px solid #767676; padding: 2px 4px; white-space: pre-wrap; }
select { border: 1px solid #767676; border-radius: 3px; padding: 2px 4px; background-color: #ffffff; }
img { max-width: 100%; }
figure { margin: 1em 40px; }
figcaption { font-size: smaller; }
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
  /** Base URL of the document, used to resolve relative stylesheet links and @import. */
  baseUrl?: string;
}

interface CompiledRule {
  origin: 0 | 1; // 0 = UA, 1 = author
  selectors: SelectorList;
  declarations: CSSDeclaration[];
  order: number;
}

/** Index rules by their rightmost selector key so real pages do not test every rule on every element. */
interface RuleIndex {
  byId: Map<string, CompiledRule[]>;
  byClass: Map<string, CompiledRule[]>;
  byTag: Map<string, CompiledRule[]>;
  byAttr: Map<string, CompiledRule[]>;
  universal: CompiledRule[];
}

/** Return false when the compound cannot be keyed (it must be tested for every element). */
function indexKeysForCompound(compound: CompoundSelector, keys: string[], depth = 0): boolean {
  if (depth > 3) return false;
  if (compound.ids?.length) {
    for (const id of compound.ids) keys.push(`#${id}`);
    return true;
  }
  if (compound.id) {
    keys.push(`#${compound.id}`);
    return true;
  }
  if (compound.classes.length) {
    for (const cls of compound.classes) keys.push(`.${cls}`);
    return true;
  }
  if (compound.tag && compound.tag !== '*') {
    keys.push(compound.tag);
    return true;
  }
  let keyed = false;
  for (const attr of compound.attrs) {
    keys.push(`@${attr.name}`);
    keyed = true;
  }
  for (const p of compound.pseudos) {
    if (p.name === 'root') {
      // In HTML documents :root only matches the html element.
      keys.push('html');
      keyed = true;
    } else if (p.name === 'is' || p.name === 'where' || p.name === 'matches' || p.name === 'any') {
      if (p.selectors) {
        for (const sub of p.selectors) {
          const last = sub.compounds[sub.compounds.length - 1];
          if (!last) return false;
          if (!indexKeysForCompound(last, keys, depth + 1)) return false;
          keyed = true;
        }
      }
    } else if (p.name === 'not' || p.name === 'has') {
      // These match by absence or by descendants, so the element itself may not carry any key.
      return false;
    }
  }
  return keyed;
}

function buildRuleIndex(rules: CompiledRule[]): RuleIndex {
  const index: RuleIndex = { byId: new Map(), byClass: new Map(), byTag: new Map(), byAttr: new Map(), universal: [] };
  const add = (map: Map<string, CompiledRule[]>, key: string, rule: CompiledRule) => {
    const list = map.get(key);
    if (!list) map.set(key, [rule]);
    else if (list[list.length - 1] !== rule) list.push(rule);
  };
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      const last = sel.compounds[sel.compounds.length - 1];
      if (!last) continue;
      const keys: string[] = [];
      const keyed = indexKeysForCompound(last, keys);
      if (!keyed || !keys.length) {
        if (index.universal[index.universal.length - 1] !== rule) index.universal.push(rule);
        continue;
      }
      const seen = new Set<string>();
      for (const k of keys) {
        if (seen.has(k)) continue;
        seen.add(k);
        const kind = k[0];
        if (kind === '#') add(index.byId, k.slice(1), rule);
        else if (kind === '.') add(index.byClass, k.slice(1), rule);
        else if (kind === '@') add(index.byAttr, k.slice(1), rule);
        else add(index.byTag, k, rule);
      }
    }
  }
  return index;
}

function candidatesFor(index: RuleIndex, el: QElement): CompiledRule[] {
  const out: CompiledRule[] = [...index.universal];
  const seen = new Set<CompiledRule>(out);
  const push = (list: CompiledRule[] | undefined) => {
    if (!list) return;
    for (const r of list) {
      if (!seen.has(r)) {
        seen.add(r);
        out.push(r);
      }
    }
  };
  if (el.id) push(index.byId.get(el.id));
  const classes = el.classList;
  if (classes.length) for (const c of classes) push(index.byClass.get(c));
  push(index.byTag.get(el.tagName));
  for (const name of Object.keys(el.attributes)) push(index.byAttr.get(name));
  return out;
}

const EMPTY_CUSTOM: Record<string, string> = Object.create(null);
const INLINE_SPEC: readonly number[] = [1, 0, 0, 0];
const INITIAL_PROPS = Object.keys(INITIAL_VALUES).filter((p) => p !== 'color');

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

function substituteVars(value: string, custom: Record<string, string>, depth = 0, resolving: Set<string> = new Set()): string {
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
    if (name.startsWith('--') && name in custom && !resolving.has(name)) {
      resolving.add(name);
      replacement = substituteVars(custom[name], custom, depth + 1, resolving);
      resolving.delete(name);
    }
    if (replacement === undefined || replacement === '') replacement = fallback ? substituteVars(fallback, custom, depth + 1, resolving) : '';
    out += replacement;
    i = j + 1;
  }
  return out;
}

function flattenRules(rules: CSSRule[], env: MediaEnv, out: CompiledRule[], origin: 0 | 1, baseOrder: number): void {
  for (const r of rules) {
    if (r.type === 'style') out.push({ origin, selectors: r.selectors, declarations: r.declarations, order: baseOrder + r.order });
    else if (r.type === 'media' && mediaMatches(r.query, env)) flattenRules(r.rules, env, out, origin, baseOrder);
  }
}

interface ParsedSheet {
  rules: CSSRule[];
  nextOrder: number;
}

/** Parsed stylesheets are cached by text so repeated renders do not re-parse real-site CSS. */
const parseCache = new Map<string, ParsedSheet>();
function parseCached(css: string): ParsedSheet {
  let parsed = parseCache.get(css);
  if (!parsed) {
    parsed = parseCSS(css, 0);
    if (parseCache.size > 80) parseCache.clear();
    parseCache.set(css, parsed);
  }
  return parsed;
}

function resolveCssUrl(raw: string, base: string): string {
  const href = raw.trim();
  if (!href) return href;
  // Avoid depending on the DOM URL global at runtime; take it from globalThis when present.
  const U = (globalThis as unknown as { URL?: new (input: string, base?: string) => { href: string } }).URL;
  if (!U) return href;
  try {
    return new U(href, base || undefined).href;
  } catch {
    return href;
  }
}

/** Replace leading @import rules with the imported stylesheet text (resolved relative to the sheet URL). */
function expandCssImports(css: string, sheetUrl: string, sheets: Record<string, string>, seen: Set<string>, depth: number): string {
  if (depth > 6 || !css.includes('@import')) return css;
  let out = '';
  let i = 0;
  const re = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)|(?:"([^"]*)"|'([^']*)'))[^;]*;?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    out += css.slice(i, m.index);
    i = m.index + m[0].length;
    const raw = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
    if (!raw || /^(data|javascript):/i.test(raw)) continue;
    const abs = resolveCssUrl(raw, sheetUrl);
    const imported = sheets[abs] ?? sheets[raw];
    if (imported === undefined || seen.has(abs)) continue;
    seen.add(abs);
    out += expandCssImports(imported, abs, sheets, seen, depth + 1) + '\n';
  }
  out += css.slice(i);
  return out;
}

function collectAuthorCss(doc: QDocument, opts: StyleOptions): string[] {
  const sheets: string[] = [];
  const map = opts.stylesheets ?? {};
  const base = opts.baseUrl ?? '';
  const seenSheets = new Set<string>();
  const seenLinks = new Set<string>();
  walkElements(doc, (el) => {
    if (el.tagName === 'style') {
      sheets.push(expandCssImports(el.textContent, base, map, seenSheets, 0));
    } else if (el.tagName === 'link') {
      const rel = (el.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
      if (!rel.includes('stylesheet')) return;
      if (el.hasAttribute('disabled')) return;
      const media = (el.getAttribute('media') ?? '').trim();
      if (media) {
        if (!mediaMatches(media, { width: opts.viewportWidth ?? 1280, height: opts.viewportHeight ?? 800, prefersColorScheme: opts.prefersColorScheme ?? 'light' })) return;
      }
      // Honor common theme hint attributes so alternate theme sheets are not applied in the wrong theme.
      const themeHint = (el.getAttribute('data-color-theme') ?? '').toLowerCase();
      if (themeHint === 'dark' && (opts.prefersColorScheme ?? 'light') !== 'dark') return;
      if (themeHint === 'light' && (opts.prefersColorScheme ?? 'light') === 'dark') return;
      const href = el.getAttribute('href');
      if (!href) return;
      const abs = resolveCssUrl(href, base);
      const css = map[abs] ?? map[href] ?? map[href.trim()];
      if (css !== undefined && !seenLinks.has(abs)) {
        seenLinks.add(abs);
        seenSheets.add(abs);
        sheets.push(expandCssImports(css, abs, map, seenSheets, 0));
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
  const uaParsed = parseCached(options.uaStylesheet ?? UA_STYLESHEET);
  flattenRules(uaParsed.rules, env, uaRules, 0, 0);
  const uaIndex = buildRuleIndex(uaRules);

  const authorRules: CompiledRule[] = [];
  let order = uaParsed.nextOrder + 1;
  for (const sheet of collectAuthorCss(doc, options)) {
    const parsed = parseCached(sheet);
    flattenRules(parsed.rules, env, authorRules, 1, order);
    order += parsed.nextOrder + 1;
  }
  const authorIndex = buildRuleIndex(authorRules);
  const scheme = options.prefersColorScheme ?? 'light';

  const result = new Map<QElement, Style>();
  let rootFontSize = ROOT_FONT_SIZE;

  const computeElement = (el: QElement, parentStyle: Style | null, isRoot: boolean): Style => {
    // 1. Cascade declared values. Store priority fields inline to avoid an array per declaration.
    interface Win {
      value: string;
      w: number;
      a: number;
      b: number;
      c: number;
      d: number;
      o: number;
      i: number;
    }
    const winners = new Map<string, Win>();
    const declare = (decl: CSSDeclaration, origin: 0 | 1, spec: readonly number[], ruleOrder: number, declIndex: number) => {
      const prop = decl.property;
      const rawShorthand = prop === 'border' || prop === 'border-top' || prop === 'border-right' || prop === 'border-bottom' || prop === 'border-left';
      if (prop.charCodeAt(0) !== 45 && !KNOWN_PROPERTIES.has(prop) && !rawShorthand && prop !== 'word-wrap') return;
      const w = originWeight(origin, decl.important);
      const a = spec[0] ?? 0;
      const b = spec[1] ?? 0;
      const c = spec[2] ?? 0;
      const d = spec[3] ?? 0;
      const existing = winners.get(prop);
      if (existing) {
        if (
          w < existing.w ||
          (w === existing.w &&
            (a < existing.a ||
              (a === existing.a &&
                (b < existing.b ||
                  (b === existing.b &&
                    (c < existing.c ||
                      (c === existing.c &&
                        (d < existing.d ||
                          (d === existing.d && (ruleOrder < existing.o || (ruleOrder === existing.o && declIndex < existing.i)))))))))))
        ) {
          return;
        }
      }
      // Reveal animations start at opacity:0 and depend on script observers to add
      // data-can-animate-in. Without scripts that state would hide real content, so
      // ignore it for known scroll-reveal targets.
      if (prop === 'opacity' && parseFloat(decl.value) === 0) {
        const parentClass = el.parentElement?.getAttribute('class') ?? '';
        if (el.hasAttribute('data-animate-in') || parentClass.includes('FeatureGrid__heading')) return;
      }
      winners.set(prop, { value: decl.value, w, a, b, c, d, o: ruleOrder, i: declIndex });
    };
    // HTML presentational hints for legacy tables (width, bgcolor).
    const tagName = el.tagName;
    if (tagName === 'table' || tagName === 'td' || tagName === 'th') {
      const wAttr = (el.getAttribute('width') ?? '').trim();
      if (/^\d+(?:\.\d+)?%$/.test(wAttr)) declare({ property: 'width', value: wAttr, important: false }, 0, [0, 0, 0], -1, 0);
      else if (/^\d+(?:\.\d+)?$/.test(wAttr)) declare({ property: 'width', value: `${wAttr}px`, important: false }, 0, [0, 0, 0], -1, 0);
    }
    const bgAttr = (el.getAttribute('bgcolor') ?? '').trim();
    if (bgAttr) declare({ property: 'background-color', value: bgAttr, important: false }, 0, [0, 0, 0], -1, 1);
    for (const rule of candidatesFor(uaIndex, el)) {
      const spec = matchSpecificity(el, rule.selectors);
      if (!spec) continue;
      const decls = rule.declarations;
      for (let i = 0; i < decls.length; i++) declare(decls[i], 0, spec, rule.order, i);
    }
    for (const rule of candidatesFor(authorIndex, el)) {
      const spec = matchSpecificity(el, rule.selectors);
      if (!spec) continue;
      const decls = rule.declarations;
      for (let i = 0; i < decls.length; i++) declare(decls[i], 1, spec, rule.order, i);
    }
    const inline = el.getAttribute('style');
    if (inline) {
      const decls = parseDeclarationList(inline);
      for (let i = 0; i < decls.length; i++) {
        // Scripts often set inline opacity:0 as the start of a fade-in animation.
        // Without script support that state would hide real content forever, so ignore it.
        if (decls[i].property === 'opacity' && parseFloat(decls[i].value) === 0) continue;
        declare(decls[i], 1, INLINE_SPEC, Number.MAX_SAFE_INTEGER - 1, i);
      }
    }

    // 2. Custom properties (inherited). Use prototype inheritance instead of copying the whole map.
    let custom: Record<string, string> = parentStyle?.custom ?? EMPTY_CUSTOM;
    let customOwn = false;
    for (const [prop, win] of winners) {
      if (prop.startsWith('--')) {
        if (!customOwn) {
          custom = Object.create(custom) as Record<string, string>;
          customOwn = true;
        }
        custom[prop] = win.value;
      }
    }

    // Border shorthands left unexpanded at parse time because they use var().
    // Substitute the variables now and expand them into the longhand properties.
    for (const [prop, win] of [...winners]) {
      if (prop !== 'border' && prop !== 'border-top' && prop !== 'border-right' && prop !== 'border-bottom' && prop !== 'border-left') continue;
      const resolved = substituteVars(win.value, custom).trim();
      const expanded = expandDeclaration(prop, resolved);
      if (!expanded.length || (expanded.length === 1 && expanded[0].property === prop)) continue;
      const origin: 0 | 1 = win.w === 0 || win.w === 3 ? 0 : 1;
      const important = win.w === 2 || win.w === 3;
      for (const d of expanded) {
        declare({ property: d.property, value: d.value, important }, origin, [win.a, win.b, win.c, win.d], win.o, win.i);
      }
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
    const propOrder = ['color', ...INITIAL_PROPS];
    for (const prop of propOrder) {
      if (prop === 'font-size' || prop === 'z-index-auto' || prop === 'margin' || prop === 'padding' || prop === 'overflow') continue;
      let raw = declared(prop);
      if (raw === undefined && prop === 'overflow-wrap') raw = declared('word-wrap');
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
        const parsed = parseColor(raw, prop === 'color' && inherited && parentStyle ? parentStyle.getColor('color') : current, scheme);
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
        if (/\d(?:cqw|cqh|cqi|cqb|cqmin|cqmax)\b/.test(lower)) {
          // Container query units resolve during layout, not against the viewport.
          values[prop] = lower;
          continue;
        }
        const px = evaluateLength(lower, ctx);
        if (px !== null) values[prop] = `${Math.round(px * 1000) / 1000}px`;
        else if (/^[+-]?(\d+\.?\d*|\.\d+)%$/.test(lower)) values[prop] = lower;
        else if (/%(?![^(]*\))|%/.test(lower) && /(calc|min|max|clamp)\(/.test(lower)) values[prop] = lower;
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
    for (const mp of ['mask-image', '-webkit-mask-image']) {
      if (values[mp] && values[mp] !== 'none') values[mp] = rawPreserve(declared(mp) ?? values[mp]);
    }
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
