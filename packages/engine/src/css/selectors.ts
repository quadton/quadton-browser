// CSS selector parsing and matching.

import { QElement, QNode, registerSelectorApi, walkElements, ELEMENT_NODE } from '../dom';
import { CSSToken, tokenizeCSS } from './tokenizer';

export interface AttrSelector {
  name: string;
  op?: '=' | '~=' | '|=' | '^=' | '$=' | '*=';
  value?: string;
  caseInsensitive?: boolean;
}

export interface PseudoSelector {
  name: string;
  arg?: string;
  /** Parsed argument for :not()/:is()/:where() and nth-* formulas. */
  selectors?: SelectorList;
  nth?: { a: number; b: number };
}

export interface CompoundSelector {
  tag: string | null;
  id: string | null;
  ids?: string[];
  classes: string[];
  attrs: AttrSelector[];
  pseudos: PseudoSelector[];
  pseudoElement?: string | null;
}

export type Combinator = ' ' | '>' | '+' | '~';

export interface ComplexSelector {
  compounds: CompoundSelector[];
  /** combinators[i] sits between compounds[i] and compounds[i + 1]. */
  combinators: Combinator[];
  specificity: [number, number, number];
  pseudoElement: string | null;
}

export type SelectorList = ComplexSelector[];

export class SelectorParseError extends Error {}

const PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter', 'selection', 'placeholder', 'marker', 'backdrop']);
const LEGACY_PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);
/** Dynamic pseudo-classes never match in the static engine. */
const NEVER_MATCH = new Set(['hover', 'active', 'focus', 'focus-visible', 'focus-within', 'visited', 'target', 'target-within', 'fullscreen', 'playing', 'paused', 'indeterminate']);

function emptyCompound(): CompoundSelector {
  return { tag: null, id: null, classes: [], attrs: [], pseudos: [] };
}

class SelectorParser {
  private tokens: CSSToken[];
  private i = 0;

  constructor(selector: string) {
    this.tokens = tokenizeCSS(selector);
  }

  private peek(offset = 0): CSSToken | undefined {
    return this.tokens[this.i + offset];
  }
  private next(): CSSToken | undefined {
    return this.tokens[this.i++];
  }
  private skipWs(): boolean {
    let skipped = false;
    while (this.peek()?.type === 'whitespace') {
      this.i++;
      skipped = true;
    }
    return skipped;
  }

  parseList(stopAtCloseParen = false): SelectorList {
    const list: SelectorList = [];
    this.skipWs();
    if (this.peek()?.type === 'comma' || (!this.peek() && !stopAtCloseParen)) throw new SelectorParseError('Empty selector');
    while (this.peek()) {
      const sel = this.parseComplex(stopAtCloseParen);
      if (sel) list.push(sel);
      this.skipWs();
      const t = this.peek();
      if (t?.type === 'comma') {
        this.i++;
        this.skipWs();
        continue;
      }
      break;
    }
    if (this.peek()) throw new SelectorParseError(`Unexpected token "${this.peek()!.value}" in selector`);
    return list;
  }

  private parseComplex(stopAtCloseParen: boolean): ComplexSelector | null {
    this.skipWs();
    const first = this.parseCompound();
    if (!first) return null;
    if (first.pseudoElement) {
      // A pseudo-element ends matching for the whole selector; keep consuming to validate syntax.
      this.skipToEnd(stopAtCloseParen);
      return null;
    }
    const compounds: CompoundSelector[] = [first];
    const combinators: Combinator[] = [];
    let pseudoElement: string | null = null;
    for (;;) {
      const hadWs = this.skipWs();
      const t = this.peek();
      if (!t || t.type === 'comma' || (stopAtCloseParen && t.type === ')')) break;
      let comb: Combinator | null = null;
      if (t.type === 'delim' && (t.value === '>' || t.value === '+' || t.value === '~')) {
        comb = t.value as Combinator;
        this.i++;
        this.skipWs();
      } else if (hadWs) {
        comb = ' ';
      } else {
        throw new SelectorParseError(`Unexpected token "${t.value}"`);
      }
      const compound = this.parseCompound();
      if (!compound) throw new SelectorParseError('Expected selector after combinator');
      if (compound.pseudoElement) {
        pseudoElement = compound.pseudoElement;
        // Consume the rest of this complex selector.
        this.skipToEnd(stopAtCloseParen);
        break;
      }
      compounds.push(compound);
      combinators.push(comb);
    }
    if (pseudoElement) return null;
    return { compounds, combinators, specificity: computeSpecificity(compounds), pseudoElement: null };
  }

  private skipToEnd(stopAtCloseParen: boolean): void {
    let depth = 0;
    while (this.peek()) {
      const t = this.peek()!;
      if (t.type === '(' || t.type === 'function') depth++;
      else if (t.type === ')') {
        if (depth === 0 && stopAtCloseParen) break;
        depth = Math.max(0, depth - 1);
      } else if (depth === 0 && t.type === 'comma') break;
      this.i++;
    }
  }

  private parseCompound(): CompoundSelector | null {
    const c = emptyCompound();
    let any = false;
    let pseudoElement: string | null = null;
    for (;;) {
      const t = this.peek();
      if (!t) break;
      if (t.type === 'ident') {
        if (any) break;
        this.i++;
        c.tag = t.value.toLowerCase();
        any = true;
      } else if (t.type === 'delim' && t.value === '*' && !any) {
        this.i++;
        c.tag = '*';
        any = true;
      } else if (t.type === 'hash') {
        this.i++;
        c.id = c.id ?? t.value;
        (c.ids ??= []).push(t.value);
        any = true;
      } else if (t.type === 'delim' && t.value === '.') {
        this.i++;
        const name = this.next();
        if (name?.type !== 'ident') throw new SelectorParseError('Expected class name');
        c.classes.push(name.value);
        any = true;
      } else if (t.type === '[') {
        this.i++;
        this.skipWs();
        const nameTok = this.next();
        if (nameTok?.type !== 'ident') throw new SelectorParseError('Expected attribute name');
        const attr: AttrSelector = { name: nameTok.value.toLowerCase() };
        this.skipWs();
        const op = this.peek();
        if (op?.type === 'delim' && ['=', '~', '|', '^', '$', '*'].includes(op.value)) {
          this.i++;
          let oper = op.value;
          if (oper !== '=') {
            if (this.peek()?.type !== 'delim' || this.peek()!.value !== '=') throw new SelectorParseError('Bad attribute operator');
            this.i++;
            oper += '=';
          }
          attr.op = oper as AttrSelector['op'];
          this.skipWs();
          const val = this.next();
          if (!val || !['ident', 'string', 'number'].includes(val.type)) throw new SelectorParseError('Expected attribute value');
          attr.value = val.value;
          this.skipWs();
          if (this.peek()?.type === 'ident' && /^[is]$/i.test(this.peek()!.value)) {
            attr.caseInsensitive = this.peek()!.value.toLowerCase() === 'i';
            this.i++;
            this.skipWs();
          }
        }
        if (this.peek()?.type !== ']') throw new SelectorParseError('Expected "]"');
        this.i++;
        c.attrs.push(attr);
        any = true;
      } else if (t.type === 'colon') {
        this.i++;
        let doubleColon = false;
        if (this.peek()?.type === 'colon') {
          doubleColon = true;
          this.i++;
        }
        const nameTok = this.next();
        if (!nameTok || (nameTok.type !== 'ident' && nameTok.type !== 'function')) throw new SelectorParseError('Expected pseudo name');
        const name = nameTok.value.toLowerCase();
        let arg: string | undefined;
        let argSelectors: SelectorList | undefined;
        if (nameTok.type === 'function') {
          const start = this.i;
          let depth = 0;
          while (this.peek()) {
            const tt = this.peek()!;
            if (tt.type === '(' || tt.type === 'function') depth++;
            else if (tt.type === ')') {
              if (depth === 0) break;
              depth--;
            }
            this.i++;
          }
          const close = this.next();
          if (!close || close.type !== ')') throw new SelectorParseError('Unclosed pseudo function');
          arg = this.tokens.slice(start, this.i - 1).map((x) => (x.type === 'hash' ? '#' + x.value : x.type === 'function' ? x.value + '(' : x.type === 'string' ? `"${x.value}"` : x.value)).join('').trim();
          if (name === 'not' || name === 'is' || name === 'where' || name === 'matches' || name === 'any' || name === 'has') {
            let parseArg = arg;
            if (name === 'has') {
              // Relative selector: drop the leading combinator for matching; the relation is kept in `arg`.
              const trimmed = arg.trim();
              if (/^[>+~]/.test(trimmed)) parseArg = trimmed.slice(1).trim();
            }
            if (parseArg) {
              const sub = new SelectorParser(parseArg).parseList();
              argSelectors = sub;
            }
          }
        }
        if (doubleColon || LEGACY_PSEUDO_ELEMENTS.has(name)) {
          if (!PSEUDO_ELEMENTS.has(name)) throw new SelectorParseError(`Unknown pseudo-element ::${name}`);
          pseudoElement = name;
          any = true;
          // Pseudo-element consumes the rest of the compound in practice.
          break;
        }
        const pseudo: PseudoSelector = { name, arg };
        if (argSelectors) pseudo.selectors = argSelectors;
        if (/^nth-(child|last-child|of-type|last-of-type)$/.test(name)) {
          const nth = parseNth(arg ?? '');
          if (!nth) throw new SelectorParseError(`Bad nth argument "${arg}"`);
          pseudo.nth = nth;
        } else if (!['root', 'empty', 'first-child', 'last-child', 'only-child', 'first-of-type', 'last-of-type', 'only-of-type', 'checked', 'disabled', 'enabled', 'link', 'any-link', 'required', 'optional', 'not', 'is', 'where', 'matches', 'any', 'scope'].includes(name) && !NEVER_MATCH.has(name)) {
          // Unknown pseudo-class: keep it (it will never match) instead of throwing.
          pseudo.name = name;
        }
        c.pseudos.push(pseudo);
        any = true;
      } else {
        break;
      }
    }
    if (!any) return null;
    if (pseudoElement) c.pseudoElement = pseudoElement;
    return c;
  }
}

function getPseudoElement(c: CompoundSelector): string | null {
  return c.pseudoElement ?? null;
}

function computeSpecificity(compounds: CompoundSelector[]): [number, number, number] {
  let a = 0;
  let b = 0;
  let c = 0;
  for (const comp of compounds) {
    a += comp.ids?.length ?? 0;
    b += comp.classes.length + comp.attrs.length;
    if (comp.tag && comp.tag !== '*') c++;
    for (const p of comp.pseudos) {
      if (p.name === 'where') continue;
      if ((p.name === 'not' || p.name === 'is' || p.name === 'matches' || p.name === 'any' || p.name === 'has') && p.selectors) {
        let best: [number, number, number] = [0, 0, 0];
        for (const s of p.selectors) if (compareSpecificity(s.specificity, best) > 0) best = s.specificity;
        a += best[0];
        b += best[1];
        c += best[2];
      } else {
        b++;
      }
    }
  }
  return [a, b, c];
}

export function compareSpecificity(x: [number, number, number], y: [number, number, number]): number {
  if (x[0] !== y[0]) return x[0] - y[0];
  if (x[1] !== y[1]) return x[1] - y[1];
  return x[2] - y[2];
}

/** Parse "an+b" / "odd" / "even" / "3" / "2n+1" / "-n+3". */
export function parseNth(arg: string): { a: number; b: number } | null {
  const s = arg.replace(/\s+/g, '').toLowerCase();
  if (s === 'odd') return { a: 2, b: 1 };
  if (s === 'even') return { a: 2, b: 0 };
  if (/^[+-]?\d+$/.test(s)) return { a: 0, b: parseInt(s, 10) };
  const m = /^([+-]?\d*)n([+-]\d+)?$/.exec(s);
  if (!m) return null;
  const a = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : parseInt(m[1], 10);
  const b = m[2] ? parseInt(m[2], 10) : 0;
  return { a, b };
}

function nthMatches(nth: { a: number; b: number }, index: number): boolean {
  // index is 1-based
  if (nth.a === 0) return index === nth.b;
  const n = (index - nth.b) / nth.a;
  return Number.isInteger(n) && n >= 0;
}

function matchesAttr(el: QElement, sel: AttrSelector): boolean {
  const raw = el.getAttribute(sel.name);
  if (raw === null) return false;
  if (!sel.op) return true;
  let actual = raw;
  let wanted = sel.value ?? '';
  if (sel.caseInsensitive) {
    actual = actual.toLowerCase();
    wanted = wanted.toLowerCase();
  }
  switch (sel.op) {
    case '=':
      return actual === wanted;
    case '~=':
      return wanted !== '' && actual.split(/\s+/).includes(wanted);
    case '|=':
      return actual === wanted || actual.startsWith(wanted + '-');
    case '^=':
      return wanted !== '' && actual.startsWith(wanted);
    case '$=':
      return wanted !== '' && actual.endsWith(wanted);
    case '*=':
      return wanted !== '' && actual.includes(wanted);
  }
}

function prevCount(el: QElement): number {
  let n = 0;
  let s = el.previousElementSibling;
  while (s) {
    n++;
    s = s.previousElementSibling;
  }
  return n;
}

function nextCount(el: QElement): number {
  let n = 0;
  let s = el.nextElementSibling;
  while (s) {
    n++;
    s = s.nextElementSibling;
  }
  return n;
}

function matchesPseudo(el: QElement, p: PseudoSelector): boolean {
  const name = p.name;
  if (NEVER_MATCH.has(name)) return false;
  switch (name) {
    case 'root':
      return !!el.parentNode && el.parentNode.nodeType === 8 + 1; // DOCUMENT_NODE
    case 'scope':
      return true;
    case 'empty': {
      for (const c of el.childNodes) {
        if (c.nodeType === ELEMENT_NODE) return false;
        if (c.nodeType === 3 && (c as unknown as { data: string }).data.length > 0) return false;
      }
      return true;
    }
    case 'first-child':
      return el.previousElementSibling === null;
    case 'last-child':
      return el.nextElementSibling === null;
    case 'only-child':
      return el.previousElementSibling === null && el.nextElementSibling === null;
    case 'first-of-type': {
      const sib = el.previousElementSibling;
      return !sib || sib.tagName !== el.tagName;
    }
    case 'last-of-type': {
      const sib = el.nextElementSibling;
      return !sib || sib.tagName !== el.tagName;
    }
    case 'only-of-type': {
      const prev = el.previousElementSibling;
      if (prev && prev.tagName === el.tagName) return false;
      const next = el.nextElementSibling;
      return !(next && next.tagName === el.tagName);
    }
    case 'nth-child':
      return !!p.nth && nthMatches(p.nth, prevCount(el) + 1);
    case 'nth-last-child':
      return !!p.nth && nthMatches(p.nth, nextCount(el) + 1);
    case 'nth-of-type': {
      if (!p.nth) return false;
      let pos = 1;
      let s = el.previousElementSibling;
      while (s) {
        if (s.tagName === el.tagName) pos++;
        s = s.previousElementSibling;
      }
      return nthMatches(p.nth, pos);
    }
    case 'nth-last-of-type': {
      if (!p.nth) return false;
      let pos = 1;
      let s = el.nextElementSibling;
      while (s) {
        if (s.tagName === el.tagName) pos++;
        s = s.nextElementSibling;
      }
      return nthMatches(p.nth, pos);
    }
    case 'not':
      return !!p.selectors && !p.selectors.some((s) => matchComplex(el, s, s.compounds.length - 1));
    case 'is':
    case 'matches':
    case 'any':
    case 'where':
      return !!p.selectors && p.selectors.some((s) => matchComplex(el, s, s.compounds.length - 1));
    case 'has': {
      if (!p.selectors) return false;
      const tests = p.selectors;
      const matchesOne = (node: QElement): boolean => tests.some((s) => matchComplex(node, s, s.compounds.length - 1));
      const rel = (p.arg ?? '').trim().charAt(0);
      if (rel === '>') return el.children.some(matchesOne);
      if (rel === '+') {
        const next = el.nextElementSibling;
        return !!next && matchesOne(next);
      }
      if (rel === '~') {
        let sib = el.nextElementSibling;
        while (sib) {
          if (matchesOne(sib)) return true;
          sib = sib.nextElementSibling;
        }
        return false;
      }
      let found = false;
      walkElements(el, (desc) => {
        if (!found && matchesOne(desc)) found = true;
      });
      return found;
    }
    case 'checked':
      return el.hasAttribute('checked') || el.hasAttribute('selected');
    case 'disabled':
      return el.hasAttribute('disabled');
    case 'enabled':
      return !el.hasAttribute('disabled');
    case 'required':
      return el.hasAttribute('required');
    case 'optional':
      return !el.hasAttribute('required');
    case 'link':
    case 'any-link':
      return (el.tagName === 'a' || el.tagName === 'area') && el.hasAttribute('href');
    default:
      return false;
  }
}

function matchesCompound(el: QElement, c: CompoundSelector): boolean {
  if (c.tag && c.tag !== '*' && el.tagName !== c.tag) return false;
  if (c.id !== null && el.id !== c.id) return false;
  if (c.classes.length) {
    const list = el.classList;
    for (const cls of c.classes) if (!list.includes(cls)) return false;
  }
  for (const attr of c.attrs) if (!matchesAttr(el, attr)) return false;
  for (const p of c.pseudos) if (!matchesPseudo(el, p)) return false;
  return true;
}

function matchComplex(el: QElement, sel: ComplexSelector, idx: number): boolean {
  if (!matchesCompound(el, sel.compounds[idx])) return false;
  if (idx === 0) return true;
  const comb = sel.combinators[idx - 1];
  switch (comb) {
    case '>': {
      const p = el.parentElement;
      return !!p && matchComplex(p, sel, idx - 1);
    }
    case ' ': {
      let p = el.parentElement;
      while (p) {
        if (matchComplex(p, sel, idx - 1)) return true;
        p = p.parentElement;
      }
      return false;
    }
    case '+': {
      const sib = el.previousElementSibling;
      return !!sib && matchComplex(sib, sel, idx - 1);
    }
    case '~': {
      let sib = el.previousElementSibling;
      while (sib) {
        if (matchComplex(sib, sel, idx - 1)) return true;
        sib = sib.previousElementSibling;
      }
      return false;
    }
  }
}

const parseCache = new Map<string, SelectorList>();

/** Parse a selector list. Invalid selectors are dropped (CSS error recovery). */
export function parseSelectorList(selector: string): SelectorList {
  const cached = parseCache.get(selector);
  if (cached) return cached;
  let result: SelectorList = [];
  try {
    const tokens = tokenizeCSS(selector);
    // Split top-level commas first so one bad selector does not kill the list.
    const groups: CSSToken[][] = [[]];
    let depth = 0;
    for (const t of tokens) {
      if (t.type === '(' || t.type === 'function' || t.type === '[') depth++;
      else if (t.type === ')' || t.type === ']') depth = Math.max(0, depth - 1);
      if (t.type === 'comma' && depth === 0) {
        groups.push([]);
        continue;
      }
      groups[groups.length - 1].push(t);
    }
    for (const g of groups) {
      if (!g.some((t) => t.type !== 'whitespace')) continue;
      try {
        const sub = new SelectorParserFromTokens(g).parseList();
        result = result.concat(sub);
      } catch {
        // Drop just this selector.
      }
    }
  } catch {
    result = [];
  }
  if (parseCache.size > 2000) parseCache.clear();
  parseCache.set(selector, result);
  return result;
}

class SelectorParserFromTokens extends SelectorParser {
  constructor(tokens: CSSToken[]) {
    super('');
    (this as unknown as { tokens: CSSToken[] }).tokens = tokens;
  }
}

export function parseSelector(selector: string): ComplexSelector | null {
  const list = parseSelectorList(selector);
  return list.length === 1 ? list[0] : list[0] ?? null;
}

export function matchesSelectorList(el: QElement, list: SelectorList): boolean {
  for (const sel of list) {
    if (matchComplex(el, sel, sel.compounds.length - 1)) return true;
  }
  return false;
}

/** Returns the highest specificity among selectors in `list` that match. */
export function matchSpecificity(el: QElement, list: SelectorList): [number, number, number] | null {
  let best: [number, number, number] | null = null;
  for (const sel of list) {
    if (matchComplex(el, sel, sel.compounds.length - 1)) {
      if (!best || compareSpecificity(sel.specificity, best) > 0) best = sel.specificity;
    }
  }
  return best;
}

export function matches(el: QElement, selector: string): boolean {
  const list = parseSelectorList(selector);
  return matchesSelectorList(el, list);
}

export function querySelectorAll(root: QNode, selector: string): QElement[] {
  const list = parseSelectorList(selector);
  if (!list.length) return [];
  const out: QElement[] = [];
  walkElements(root, (el) => {
    if (matchesSelectorList(el, list)) out.push(el);
  });
  return out;
}

export function querySelector(root: QNode, selector: string): QElement | null {
  const list = parseSelectorList(selector);
  if (!list.length) return null;
  let found: QElement | null = null;
  walkElements(root, (el) => {
    if (!found && matchesSelectorList(el, list)) found = el;
  });
  return found;
}

registerSelectorApi({ matches, querySelector, querySelectorAll });

export { getPseudoElement };
