// CSS value parsing: colours, lengths, calc()/min()/max()/clamp().

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export const NAMED_COLORS: Record<string, string> = {
  transparent: '#00000000', aliceblue: '#f0f8ff', antiquewhite: '#faebd7', aqua: '#00ffff', aquamarine: '#7fffd4',
  azure: '#f0ffff', beige: '#f5f5dc', bisque: '#ffe4c4', black: '#000000', blanchedalmond: '#ffebcd',
  blue: '#0000ff', blueviolet: '#8a2be2', brown: '#a52a2a', burlywood: '#deb887', cadetblue: '#5f9ea0',
  chartreuse: '#7fff00', chocolate: '#d2691e', coral: '#ff7f50', cornflowerblue: '#6495ed', cornsilk: '#fff8dc',
  crimson: '#dc143c', cyan: '#00ffff', darkblue: '#00008b', darkcyan: '#008b8b', darkgoldenrod: '#b8860b',
  darkgray: '#a9a9a9', darkgreen: '#006400', darkgrey: '#a9a9a9', darkkhaki: '#bdb76b', darkmagenta: '#8b008b',
  darkolivegreen: '#556b2f', darkorange: '#ff8c00', darkorchid: '#9932cc', darkred: '#8b0000', darksalmon: '#e9967a',
  darkseagreen: '#8fbc8f', darkslateblue: '#483d8b', darkslategray: '#2f4f4f', darkslategrey: '#2f4f4f',
  darkturquoise: '#00ced1', darkviolet: '#9400d3', deeppink: '#ff1493', deepskyblue: '#00bfff', dimgray: '#696969',
  dimgrey: '#696969', dodgerblue: '#1e90ff', firebrick: '#b22222', floralwhite: '#fffaf0', forestgreen: '#228b22',
  fuchsia: '#ff00ff', gainsboro: '#dcdcdc', ghostwhite: '#f8f8ff', gold: '#ffd700', goldenrod: '#daa520',
  gray: '#808080', green: '#008000', greenyellow: '#adff2f', grey: '#808080', honeydew: '#f0fff0',
  hotpink: '#ff69b4', indianred: '#cd5c5c', indigo: '#4b0082', ivory: '#fffff0', khaki: '#f0e68c',
  lavender: '#e6e6fa', lavenderblush: '#fff0f5', lawngreen: '#7cfc00', lemonchiffon: '#fffacd', lightblue: '#add8e6',
  lightcoral: '#f08080', lightcyan: '#e0ffff', lightgoldenrodyellow: '#fafad2', lightgray: '#d3d3d3', lightgreen: '#90ee90',
  lightgrey: '#d3d3d3', lightpink: '#ffb6c1', lightsalmon: '#ffa07a', lightseagreen: '#20b2aa', lightskyblue: '#87cefa',
  lightslategray: '#778899', lightslategrey: '#778899', lightsteelblue: '#b0c4de', lightyellow: '#ffffe0', lime: '#00ff00',
  limegreen: '#32cd32', linen: '#faf0e6', magenta: '#ff00ff', maroon: '#800000', mediumaquamarine: '#66cdaa',
  mediumblue: '#0000cd', mediumorchid: '#ba55d3', mediumpurple: '#9370db', mediumseagreen: '#3cb371', mediumslateblue: '#7b68ee',
  mediumspringgreen: '#00fa9a', mediumturquoise: '#48d1cc', mediumvioletred: '#c71585', midnightblue: '#191970',
  mintcream: '#f5fffa', mistyrose: '#ffe4e1', moccasin: '#ffe4b5', navajowhite: '#ffdead', navy: '#000080',
  oldlace: '#fdf5e6', olive: '#808000', olivedrab: '#6b8e23', orange: '#ffa500', orangered: '#ff4500',
  orchid: '#da70d6', palegoldenrod: '#eee8aa', palegreen: '#98fb98', paleturquoise: '#afeeee', palevioletred: '#db7093',
  papayawhip: '#ffefd5', peachpuff: '#ffdab9', peru: '#cd853f', pink: '#ffc0cb', plum: '#dda0dd',
  powderblue: '#b0e0e6', purple: '#800080', rebeccapurple: '#663399', red: '#ff0000', rosybrown: '#bc8f8f',
  royalblue: '#4169e1', saddlebrown: '#8b4513', salmon: '#fa8072', sandybrown: '#f4a460', seagreen: '#2e8b57',
  seashell: '#fff5ee', sienna: '#a0522d', silver: '#c0c0c0', skyblue: '#87ceeb', slateblue: '#6a5acd',
  slategray: '#708090', slategrey: '#708090', snow: '#fffafa', springgreen: '#00ff7f', steelblue: '#4682b4',
  tan: '#d2b48c', teal: '#008080', thistle: '#d8bfd8', tomato: '#ff6347', turquoise: '#40e0d0',
  violet: '#ee82ee', wheat: '#f5deb3', white: '#ffffff', whitesmoke: '#f5f5f5', yellow: '#ffff00', yellowgreen: '#9acd32',
  currentcolor: 'currentcolor',
};

export const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };
export const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 };

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function hueToRgb(p: number, q: number, t: number): number {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hh = (((h % 360) + 360) % 360) / 360;
  const ss = clamp(s, 0, 1);
  const ll = clamp(l, 0, 1);
  if (ss === 0) {
    const v = Math.round(ll * 255);
    return [v, v, v];
  }
  const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
  const p = 2 * ll - q;
  return [
    Math.round(hueToRgb(p, q, hh + 1 / 3) * 255),
    Math.round(hueToRgb(p, q, hh) * 255),
    Math.round(hueToRgb(p, q, hh - 1 / 3) * 255),
  ];
}

function parseHex(hex: string): RGBA | null {
  const h = hex.replace(/^#/, '');
  if (!/^[0-9a-fA-F]+$/.test(h)) return null;
  let r: number, g: number, b: number, a = 1;
  if (h.length === 3 || h.length === 4) {
    r = parseInt(h[0] + h[0], 16);
    g = parseInt(h[1] + h[1], 16);
    b = parseInt(h[2] + h[2], 16);
    if (h.length === 4) a = parseInt(h[3] + h[3], 16) / 255;
  } else if (h.length === 6 || h.length === 8) {
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
    if (h.length === 8) a = parseInt(h.slice(6, 8), 16) / 255;
  } else return null;
  return { r, g, b, a };
}

function splitArgs(inner: string): { parts: string[]; alpha: string | null } {
  // Supports both comma syntax and space syntax with "/" alpha.
  const trimmed = inner.trim();
  if (trimmed.includes(',')) {
    const parts = trimmed.split(',').map((s) => s.trim());
    return { parts: parts.slice(0, 3), alpha: parts.length > 3 ? parts[3] : null };
  }
  const [main, alpha] = trimmed.split('/').map((s) => s.trim());
  // Split on whitespace outside parentheses.
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of main) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  return { parts: parts.slice(0, 3), alpha: alpha ?? null };
}

function parseAlpha(raw: string | null | undefined): number {
  if (!raw) return 1;
  const t = raw.trim();
  if (t.endsWith('%')) return clamp(parseFloat(t) / 100, 0, 1);
  const v = parseFloat(t);
  return Number.isNaN(v) ? 1 : clamp(v, 0, 1);
}

function parseHue(raw: string): number {
  const t = raw.trim().toLowerCase();
  const v = parseFloat(t);
  if (t.endsWith('rad')) return (v * 180) / Math.PI;
  if (t.endsWith('grad')) return v * 0.9;
  if (t.endsWith('turn')) return v * 360;
  return v;
}

function parseChannel(raw: string): number {
  const t = raw.trim();
  if (t.endsWith('%')) return clamp(Math.round((parseFloat(t) / 100) * 255), 0, 255);
  return clamp(Math.round(parseFloat(t)), 0, 255);
}

/** Parse a CSS color. Returns null when the value is not a colour. */
export function parseColor(input: string, currentColor?: RGBA, scheme: 'light' | 'dark' = 'light'): RGBA | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (s === 'currentcolor') return currentColor ?? BLACK;
  if (s.startsWith('light-dark(') && s.endsWith(')')) {
    const args = splitTopLevel(s.slice(11, -1), ',');
    if (args.length < 2) return parseColor(args[0] ?? '', currentColor, scheme);
    return parseColor(scheme === 'dark' ? args[1] : args[0], currentColor, scheme);
  }
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (s.startsWith('#')) return parseHex(s);
  const named = NAMED_COLORS[s];
  if (named && named !== 'currentcolor') return parseHex(named);
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(s);
  if (fn) {
    const { parts, alpha } = splitArgs(fn[2]);
    if (parts.length < 3) return null;
    if (fn[1].startsWith('rgb')) {
      return { r: parseChannel(parts[0]), g: parseChannel(parts[1]), b: parseChannel(parts[2]), a: parseAlpha(alpha) };
    }
    const h = parseHue(parts[0]);
    const sat = parts[1].endsWith('%') ? parseFloat(parts[1]) / 100 : parseFloat(parts[1]) / 100;
    const l = parts[2].endsWith('%') ? parseFloat(parts[2]) / 100 : parseFloat(parts[2]) / 100;
    const [r, g, b] = hslToRgb(h, sat, l);
    return { r, g, b, a: parseAlpha(alpha) };
  }
  return null;
}

export function colorToCss(c: RGBA): string {
  if (c.a >= 1) return `rgb(${c.r}, ${c.g}, ${c.b})`;
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${Math.round(c.a * 1000) / 1000})`;
}

export interface LengthContext {
  fontSize: number;
  rootFontSize: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Base for percentages. null means percentages cannot resolve (treated as auto / 0). */
  percentBase?: number | null;
  /** Size of the nearest query container for cqw/cqh/cqi/cqb units. */
  containerWidth?: number | null;
  containerHeight?: number | null;
}

export const ABSOLUTE_UNITS: Record<string, number> = {
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
};

/** Resolve a single length token (no calc) to px, or null if not a length. */
export function resolveLength(raw: string, ctx: LengthContext): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === '0') return 0;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt|pc|in|cm|mm|q|em|rem|%|vw|vh|vmin|vmax|ch|ex|cqw|cqh|cqi|cqb|cqmin|cqmax)$/.exec(s);
  if (!m) return null;
  const value = parseFloat(m[1]);
  const unit = m[2];
  if (unit in ABSOLUTE_UNITS) return value * ABSOLUTE_UNITS[unit];
  switch (unit) {
    case 'em':
      return value * ctx.fontSize;
    case 'rem':
      return value * ctx.rootFontSize;
    case 'ch':
      // Advance width of the '0' glyph. Most sans-serif faces are close to 0.6em.
      return value * ctx.fontSize * 0.6;
    case 'ex':
      return value * ctx.fontSize * 0.52;
    case '%':
      return ctx.percentBase == null ? null : (value / 100) * ctx.percentBase;
    case 'vw':
      return (value / 100) * ctx.viewportWidth;
    case 'vh':
      return (value / 100) * ctx.viewportHeight;
    case 'vmin':
      return (value / 100) * Math.min(ctx.viewportWidth, ctx.viewportHeight);
    case 'vmax':
      return (value / 100) * Math.max(ctx.viewportWidth, ctx.viewportHeight);
    case 'cqw':
    case 'cqi':
      return (value / 100) * (ctx.containerWidth ?? ctx.viewportWidth);
    case 'cqh':
    case 'cqb':
      return (value / 100) * (ctx.containerHeight ?? ctx.viewportHeight);
    case 'cqmin':
      return (value / 100) * Math.min(ctx.containerWidth ?? ctx.viewportWidth, ctx.containerHeight ?? ctx.viewportHeight);
    case 'cqmax':
      return (value / 100) * Math.max(ctx.containerWidth ?? ctx.viewportWidth, ctx.containerHeight ?? ctx.viewportHeight);
  }
  return null;
}

/** True when a length is expressed as a percentage. */
export function isPercent(raw: string): boolean {
  return /^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(raw.trim());
}

function splitTopLevel(input: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of input) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Evaluate a length expression that may contain calc(), min(), max() or clamp(). */
export function evaluateLength(raw: string, ctx: LengthContext): number | null {
  const s = raw.trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower.startsWith('calc(') && s.endsWith(')')) return evalCalc(s.slice(5, -1), ctx);
  if ((lower.startsWith('min(') || lower.startsWith('max(')) && s.endsWith(')')) {
    const args = splitTopLevel(s.slice(4, -1), ',').map((a) => evaluateLength(a, ctx));
    if (args.some((a) => a === null)) return null;
    return lower.startsWith('min(') ? Math.min(...(args as number[])) : Math.max(...(args as number[]));
  }
  if (lower.startsWith('clamp(') && s.endsWith(')')) {
    const args = splitTopLevel(s.slice(6, -1), ',').map((a) => evaluateLength(a, ctx));
    if (args.some((a) => a === null)) return null;
    const [lo, val, hi] = args as number[];
    return Math.max(lo, Math.min(val, hi));
  }
  return resolveLength(s, ctx);
}

function evalCalc(expr: string, ctx: LengthContext): number | null {
  let i = 0;
  const s = expr;
  const skipWs = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    for (;;) {
      skipWs();
      const ch = s[i];
      if (ch === '+' || ch === '-') {
        i++;
        const right = parseTerm();
        if (right === null) return null;
        left = ch === '+' ? left + right : left - right;
      } else break;
    }
    return left;
  };
  const parseTerm = (): number | null => {
    let left = parseFactor();
    if (left === null) return null;
    for (;;) {
      skipWs();
      const ch = s[i];
      if (ch === '*' || ch === '/') {
        i++;
        const right = parseFactor();
        if (right === null) return null;
        if (ch === '/' && right === 0) return null;
        left = ch === '*' ? left * right : left / right;
      } else break;
    }
    return left;
  };
  const parseFactor = (): number | null => {
    skipWs();
    if (s[i] === '(') {
      i++;
      const v = parseExpr();
      skipWs();
      if (s[i] !== ')') return null;
      i++;
      return v;
    }
    // Try a nested function (calc/min/max/clamp).
    const fnMatch = /^(calc|min|max|clamp)\(/i.exec(s.slice(i));
    if (fnMatch) {
      let depth = 0;
      let j = i + fnMatch[0].length - 1;
      const start = i;
      for (; j < s.length; j++) {
        if (s[j] === '(') depth++;
        else if (s[j] === ')') {
          depth--;
          if (depth === 0) break;
        }
      }
      if (j >= s.length) return null;
      const sub = s.slice(start, j + 1);
      i = j + 1;
      return evaluateLength(sub, ctx);
    }
    // Number with optional unit.
    const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(px|pt|pc|in|cm|mm|q|em|rem|%|vw|vh|vmin|vmax|ch|ex|cqw|cqh|cqi|cqb|cqmin|cqmax)?/i.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    if (m[1]) return resolveLength(m[0], ctx);
    return parseFloat(m[0]);
  };
  const result = parseExpr();
  skipWs();
  return i === s.length ? result : null;
}
