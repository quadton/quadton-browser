// CSS stylesheet and declaration parser with error recovery.

import { expandDeclaration } from './properties';
import { parseSelectorList, type SelectorList } from './selectors';

export interface CSSDeclaration {
  property: string;
  value: string;
  important: boolean;
}

export interface StyleRule {
  type: 'style';
  selectorText: string;
  selectors: SelectorList;
  declarations: CSSDeclaration[];
  order: number;
}

export interface MediaRule {
  type: 'media';
  query: string;
  rules: CSSRule[];
}

export interface OtherRule {
  type: 'other';
  name: string;
  prelude: string;
}

export type CSSRule = StyleRule | MediaRule | OtherRule;

export interface MediaEnv {
  width: number;
  height: number;
  prefersColorScheme?: 'light' | 'dark';
}

/** Remove comments while respecting strings. */
export function stripComments(css: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < css.length) {
    const ch = css[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < css.length) {
        out += css[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 2;
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Find the index of the matching close brace for the '{' at `open`. */
function findBlockEnd(css: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return css.length; // unclosed block runs to EOF
}

/** Split a declaration block into top-level ";" separated pieces. */
function splitDeclarations(block: string): string[] {
  const pieces: string[] = [];
  let cur = '';
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < block.length; i++) {
    const ch = block[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < block.length) {
        cur += block[++i];
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(' || ch === '{' || ch === '[') {
      depth++;
      cur += ch;
    } else if (ch === ')' || ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (ch === ';' && depth === 0) {
      pieces.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) pieces.push(cur);
  return pieces;
}

function findTopLevelColon(text: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ':' && depth === 0) return i;
  }
  return -1;
}

/** Parse a declaration list (used for rule blocks and inline style attributes). */
export function parseDeclarationList(block: string): CSSDeclaration[] {
  const out: CSSDeclaration[] = [];
  for (const piece of splitDeclarations(stripComments(block))) {
    const colon = findTopLevelColon(piece);
    if (colon === -1) continue;
    const name = piece.slice(0, colon).trim();
    let value = piece.slice(colon + 1).trim();
    if (!name || !value) continue;
    let important = false;
    const imp = /!\s*important\s*$/i.exec(value);
    if (imp) {
      important = true;
      value = value.slice(0, imp.index).trim();
    }
    if (value === '') continue;
    for (const d of expandDeclaration(name, value)) {
      if (d.property && d.value) out.push({ property: d.property, value: d.value, important });
    }
  }
  return out;
}

interface OrderCounter {
  n: number;
}

function parseRules(css: string, counter: OrderCounter, depth: number): CSSRule[] {
  const rules: CSSRule[] = [];
  let i = 0;
  const s = stripComments(css);
  while (i < s.length) {
    while (i < s.length && /[\s;]/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '}') {
      i++;
      continue;
    }
    if (s[i] === '@') {
      let j = i + 1;
      while (j < s.length && /[a-zA-Z0-9_-]/.test(s[j])) j++;
      const name = s.slice(i + 1, j).toLowerCase();
      // Read prelude until '{' or ';'
      let k = j;
      let quote: string | null = null;
      let paren = 0;
      while (k < s.length) {
        const ch = s[k];
        if (quote) {
          if (ch === '\\') k++;
          else if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '(') paren++;
        else if (ch === ')') paren = Math.max(0, paren - 1);
        else if (paren === 0 && (ch === '{' || ch === ';')) break;
        k++;
      }
      const prelude = s.slice(j, k).trim();
      if (k >= s.length || s[k] === ';') {
        rules.push({ type: 'other', name, prelude });
        i = k + 1;
        continue;
      }
      const close = findBlockEnd(s, k);
      const block = s.slice(k + 1, close);
      if (name === 'media' && depth < 6) {
        rules.push({ type: 'media', query: prelude, rules: parseRules(block, counter, depth + 1) });
      } else if ((name === 'supports' || name === 'layer') && depth < 6) {
        // Treat supported features and cascade layers as transparent groups.
        rules.push({ type: 'media', query: '', rules: parseRules(block, counter, depth + 1) });
      } else if (name === 'container' && depth < 6) {
        // Basic container queries: evaluate the size condition against the viewport
        // (close enough when the container spans the page, e.g. hero sections).
        const cond = prelude.replace(/^[a-zA-Z0-9_-]+\s+/, '');
        rules.push({ type: 'media', query: cond, rules: parseRules(block, counter, depth + 1) });
      } else {
        rules.push({ type: 'other', name, prelude });
      }
      i = close + 1;
      continue;
    }
    // Qualified rule: prelude up to '{'
    let k = i;
    let quote: string | null = null;
    while (k < s.length) {
      const ch = s[k];
      if (quote) {
        if (ch === '\\') k++;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '{') break;
      k++;
    }
    if (k >= s.length) {
      // Selector without block: stop.
      break;
    }
    const prelude = s.slice(i, k).trim();
    const close = findBlockEnd(s, k);
    const block = s.slice(k + 1, close);
    i = close + 1;
    const selectors = parseSelectorList(prelude);
    if (!selectors.length) continue;
    const declarations = parseDeclarationList(block);
    rules.push({ type: 'style', selectorText: prelude, selectors, declarations, order: counter.n++ });
  }
  return rules;
}

/** Parse a full stylesheet. */
export function parseCSS(css: string, startOrder = 0): { rules: CSSRule[]; nextOrder: number } {
  const counter: OrderCounter = { n: startOrder };
  const rules = parseRules(css, counter, 0);
  return { rules, nextOrder: counter.n };
}

/** Evaluate a media query list against the environment. */
export function mediaMatches(queryRaw: string, env: MediaEnv): boolean {
  const query = queryRaw.trim();
  if (!query) return true;
  const queries = query.split(',');
  for (const q of queries) {
    if (evalMediaQuery(q.trim(), env)) return true;
  }
  return false;
}

function evalMediaQuery(q: string, env: MediaEnv): boolean {
  if (!q) return false;
  let negate = false;
  let s = q.trim();
  if (/^not\s+/i.test(s)) {
    negate = true;
    s = s.replace(/^not\s+/i, '');
  } else if (/^only\s+/i.test(s)) {
    s = s.replace(/^only\s+/i, '');
  }
  // Remove a leading media type.
  const typeMatch = /^(all|screen|print|speech)\b/i.exec(s);
  let result = true;
  if (typeMatch) {
    const type = typeMatch[1].toLowerCase();
    result = type === 'all' || type === 'screen';
    s = s.slice(typeMatch[0].length).trim();
    s = s.replace(/^and\s+/i, '').trim();
  }
  // Feature expressions joined by "and".
  if (s) {
    const parts = s.split(/\s+and\s+/i);
    for (const part of parts) {
      const expr = part.trim().replace(/^\(/, '').replace(/\)$/, '').trim();
      if (!expr) continue;
      if (!evalFeature(expr, env)) {
        result = false;
        break;
      }
    }
  }
  return negate ? !result : result;
}

function parseMediaLength(raw: string, env: MediaEnv): number | null {
  let s = raw.trim();
  if (/^calc\s*\(/i.test(s) && s.endsWith(')')) s = s.slice(s.indexOf('(') + 1, -1);
  let i = 0;
  const skipWs = (): void => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  const parseFactor = (): number | null => {
    skipWs();
    if (i >= s.length) return null;
    if (s[i] === '(') {
      i++;
      const v = parseExpr();
      skipWs();
      if (s[i] !== ')') return null;
      i++;
      return v;
    }
    if (s[i] === '-') {
      i++;
      const v = parseFactor();
      return v == null ? null : -v;
    }
    const m = /^(\d*\.?\d+)(px|rem|em|vw|vh|vmin|vmax)?/i.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    const n = parseFloat(m[1]);
    const unit = (m[2] || '').toLowerCase();
    switch (unit) {
      case 'rem':
      case 'em': return n * 16;
      case 'vw': return (n / 100) * env.width;
      case 'vh': return (n / 100) * env.height;
      case 'vmin': return (n / 100) * Math.min(env.width, env.height);
      case 'vmax': return (n / 100) * Math.max(env.width, env.height);
      default: return n;
    }
  };
  const parseTerm = (): number | null => {
    let v = parseFactor();
    if (v == null) return null;
    for (;;) {
      skipWs();
      const op = s[i];
      if (op !== '*' && op !== '/') break;
      i++;
      const r = parseFactor();
      if (r == null) return null;
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  const parseExpr = (): number | null => {
    let v = parseTerm();
    if (v == null) return null;
    for (;;) {
      skipWs();
      const op = s[i];
      if (op !== '+' && op !== '-') break;
      i++;
      const r = parseTerm();
      if (r == null) return null;
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const v = parseExpr();
  skipWs();
  return v != null && i === s.length ? v : null;
}

function evalFeature(expr: string, env: MediaEnv): boolean {
  const range = /^(width|height)\s*(<=|>=|<|>)\s*(.+)$/i.exec(expr);
  if (range) {
    const val = evalDim(range[1].toLowerCase() as 'width' | 'height', env);
    const target = parseMediaLength(range[3], env);
    if (target == null) return false;
    switch (range[2]) {
      case '<=': return val <= target;
      case '>=': return val >= target;
      case '<': return val < target;
      case '>': return val > target;
    }
  }
  const rev = /^(.+?)\s*(<=|>=|<|>)\s*(width|height)$/i.exec(expr);
  if (rev) {
    const val = evalDim(rev[3].toLowerCase() as 'width' | 'height', env);
    const target = parseMediaLength(rev[1], env);
    if (target == null) return false;
    switch (rev[2]) {
      case '<=': return target <= val;
      case '>=': return target >= val;
      case '<': return target < val;
      case '>': return target > val;
    }
  }
  const colon = expr.indexOf(':');
  const name = (colon === -1 ? expr : expr.slice(0, colon)).trim().toLowerCase();
  const value = colon === -1 ? '' : expr.slice(colon + 1).trim().toLowerCase();
  const dimValue = (): number | null => parseMediaLength(value, env);
  switch (name) {
    case 'min-width': {
      const v = dimValue();
      return v != null && env.width >= v;
    }
    case 'max-width': {
      const v = dimValue();
      return v != null && env.width <= v;
    }
    case 'width': {
      const v = dimValue();
      return v != null && env.width === v;
    }
    case 'min-height': {
      const v = dimValue();
      return v != null && env.height >= v;
    }
    case 'max-height': {
      const v = dimValue();
      return v != null && env.height <= v;
    }
    case 'height': {
      const v = dimValue();
      return v != null && env.height === v;
    }
    case 'orientation':
      return value === 'portrait' ? env.height >= env.width : value === 'landscape' ? env.width > env.height : false;
    case 'prefers-color-scheme':
      return (env.prefersColorScheme ?? 'light') === value;
    case 'prefers-reduced-motion':
      return value === 'no-preference';
    default:
      return false;
  }
}

function evalDim(dim: 'width' | 'height', env: MediaEnv): number {
  return dim === 'width' ? env.width : env.height;
}
