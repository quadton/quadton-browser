// CSS tokenizer (CSS Syntax Level 3, practical subset).

export type CSSTokenType =
  | 'ident'
  | 'function'
  | 'at-keyword'
  | 'hash'
  | 'string'
  | 'bad-string'
  | 'url'
  | 'number'
  | 'percentage'
  | 'dimension'
  | 'whitespace'
  | 'colon'
  | 'semicolon'
  | 'comma'
  | '['
  | ']'
  | '('
  | ')'
  | '{'
  | '}'
  | 'delim';

export interface CSSToken {
  type: CSSTokenType;
  value: string;
  /** Numeric value for number, percentage and dimension tokens. */
  numeric?: number;
  /** Unit for dimension and percentage tokens ("%" for percentages). */
  unit?: string;
  start: number;
  end: number;
}

const isDigit = (c: string | undefined): boolean => !!c && c >= '0' && c <= '9';
const isHex = (c: string | undefined): boolean => !!c && /^[0-9a-fA-F]$/.test(c);
const isNameStart = (c: string | undefined): boolean =>
  !!c && (/^[a-zA-Z_]$/.test(c) || c.charCodeAt(0) >= 0x80);
const isNameChar = (c: string | undefined): boolean =>
  isNameStart(c) || isDigit(c) || c === '-';
const isWs = (c: string | undefined): boolean =>
  c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

export function tokenizeCSS(input: string): CSSToken[] {
  const tokens: CSSToken[] = [];
  let i = 0;
  const n = input.length;

  const readEscape = (): string => {
    // i points at '\'
    i++;
    if (i >= n) return '\ufffd';
    if (isHex(input[i])) {
      let hex = '';
      let count = 0;
      while (i < n && count < 6 && isHex(input[i])) {
        hex += input[i++];
        count++;
      }
      if (isWs(input[i])) i++;
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    }
    return input[i++];
  };

  const readName = (): string => {
    let out = '';
    while (i < n) {
      const c = input[i];
      if (isNameChar(c)) {
        out += c;
        i++;
      } else if (c === '\\' && input[i + 1] !== '\n' && i + 1 < n) {
        out += readEscape();
      } else break;
    }
    return out;
  };

  const startsIdent = (at: number): boolean => {
    const c = input[at];
    if (isNameStart(c)) return true;
    if (c === '-') {
      const c1 = input[at + 1];
      return isNameStart(c1) || c1 === '-' || (c1 === '\\' && input[at + 2] !== '\n');
    }
    if (c === '\\' && input[at + 1] !== '\n' && at + 1 < n) return true;
    return false;
  };

  const startsNumber = (at: number): boolean => {
    const c = input[at];
    if (isDigit(c)) return true;
    if (c === '.') return isDigit(input[at + 1]);
    if (c === '+' || c === '-') {
      if (isDigit(input[at + 1])) return true;
      return input[at + 1] === '.' && isDigit(input[at + 2]);
    }
    return false;
  };

  const readNumber = (): { value: number; raw: string } => {
    const start = i;
    if (input[i] === '+' || input[i] === '-') i++;
    while (isDigit(input[i])) i++;
    if (input[i] === '.' && isDigit(input[i + 1])) {
      i++;
      while (isDigit(input[i])) i++;
    }
    if ((input[i] === 'e' || input[i] === 'E') && (isDigit(input[i + 1]) || ((input[i + 1] === '+' || input[i + 1] === '-') && isDigit(input[i + 2])))) {
      i++;
      if (input[i] === '+' || input[i] === '-') i++;
      while (isDigit(input[i])) i++;
    }
    const raw = input.slice(start, i);
    return { value: parseFloat(raw), raw };
  };

  while (i < n) {
    const start = i;
    const c = input[i];
    if (isWs(c)) {
      while (i < n && isWs(input[i])) i++;
      tokens.push({ type: 'whitespace', value: ' ', start, end: i });
      continue;
    }
    if (c === '/' && input[i + 1] === '*') {
      const end = input.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      let value = '';
      let bad = false;
      while (i < n) {
        const ch = input[i];
        if (ch === quote) {
          i++;
          break;
        }
        if (ch === '\n' && !bad) {
          bad = true;
          break;
        }
        if (ch === '\\') {
          if (input[i + 1] === '\n') {
            i += 2;
            continue;
          }
          value += readEscape();
          continue;
        }
        value += ch;
        i++;
      }
      tokens.push({ type: bad ? 'bad-string' : 'string', value, start, end: i });
      continue;
    }
    if (c === '#') {
      if (isNameChar(input[i + 1]) || (input[i + 1] === '\\' && input[i + 2] !== '\n')) {
        i++;
        const value = readName();
        tokens.push({ type: 'hash', value, start, end: i });
      } else {
        i++;
        tokens.push({ type: 'delim', value: '#', start, end: i });
      }
      continue;
    }
    if (c === '@') {
      if (startsIdent(i + 1)) {
        i++;
        const value = readName();
        tokens.push({ type: 'at-keyword', value, start, end: i });
      } else {
        i++;
        tokens.push({ type: 'delim', value: '@', start, end: i });
      }
      continue;
    }
    if (startsNumber(i)) {
      const { value, raw } = readNumber();
      if (startsIdent(i)) {
        const unit = readName();
        tokens.push({ type: 'dimension', value: raw + unit, numeric: value, unit: unit.toLowerCase(), start, end: i });
      } else if (input[i] === '%') {
        i++;
        tokens.push({ type: 'percentage', value: raw + '%', numeric: value, unit: '%', start, end: i });
      } else {
        tokens.push({ type: 'number', value: raw, numeric: value, start, end: i });
      }
      continue;
    }
    if (startsIdent(i)) {
      const value = readName();
      if (input[i] === '(') {
        i++;
        if (value.toLowerCase() === 'url') {
          // Peek: quoted arguments stay a function; bare URLs become url tokens.
          let j = i;
          while (j < n && isWs(input[j])) j++;
          if (input[j] !== '"' && input[j] !== "'") {
            let url = '';
            while (j < n && input[j] !== ')') {
              if (input[j] === '\\') {
                i = j;
                url += readEscape();
                j = i;
                continue;
              }
              url += input[j];
              j++;
            }
            i = j < n ? j + 1 : n;
            tokens.push({ type: 'url', value: url.trim(), start, end: i });
            continue;
          }
        }
        tokens.push({ type: 'function', value, start, end: i });
        continue;
      }
      tokens.push({ type: 'ident', value, start, end: i });
      continue;
    }
    if (c === '\\' && input[i + 1] !== '\n' && i + 1 < n) {
      const value = readName();
      tokens.push({ type: 'ident', value, start, end: i });
      continue;
    }
    // Punctuation
    const single: Record<string, CSSTokenType> = {
      ':': 'colon', ';': 'semicolon', ',': 'comma', '[': '[', ']': ']', '(': '(', ')': ')', '{': '{', '}': '}',
    };
    i++;
    if (single[c]) tokens.push({ type: single[c], value: c, start, end: i });
    else tokens.push({ type: 'delim', value: c, start, end: i });
  }
  return tokens;
}

/** Convert tokens back to text (used for declaration values). */
export function tokensToString(tokens: CSSToken[]): string {
  let out = '';
  let prev: CSSToken | null = null;
  for (const t of tokens) {
    let text: string;
    switch (t.type) {
      case 'hash':
        text = '#' + t.value;
        break;
      case 'at-keyword':
        text = '@' + t.value;
        break;
      case 'function':
        text = t.value + '(';
        break;
      case 'url':
        text = `url(${t.value})`;
        break;
      case 'string':
        text = '"' + t.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
        break;
      default:
        text = t.value;
    }
    if (prev && ((prev.type === 'ident' && t.type === 'ident') || (prev.type === 'ident' && t.type === 'function'))) {
      out += ' ';
    }
    out += text;
    prev = t;
  }
  return out.trim();
}

export function stripWhitespace(tokens: CSSToken[]): CSSToken[] {
  return tokens.filter((t) => t.type !== 'whitespace');
}
