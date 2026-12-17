// HTML character reference decoding. Pure data + functions, no DOM.

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  copy: '\u00a9', reg: '\u00ae', trade: '\u2122', deg: '\u00b0', plusmn: '\u00b1',
  times: '\u00d7', divide: '\u00f7', frac12: '\u00bd', frac14: '\u00bc', frac34: '\u00be',
  sup1: '\u00b9', sup2: '\u00b2', sup3: '\u00b3', micro: '\u00b5', para: '\u00b6', sect: '\u00a7',
  middot: '\u00b7', bull: '\u2022', hellip: '\u2026', ndash: '\u2013', mdash: '\u2014',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', sbquo: '\u201a', bdquo: '\u201e',
  laquo: '\u00ab', raquo: '\u00bb', lsaquo: '\u2039', rsaquo: '\u203a', prime: '\u2032', Prime: '\u2033',
  euro: '\u20ac', pound: '\u00a3', yen: '\u00a5', cent: '\u00a2', curren: '\u00a4', brvbar: '\u00a6',
  uml: '\u00a8', ordf: '\u00aa', ordm: '\u00ba', not: '\u00ac', shy: '\u00ad', macr: '\u00af',
  acute: '\u00b4', cedil: '\u00b8', iquest: '\u00bf', iexcl: '\u00a1', brkbar: '\u00a6',
  dagger: '\u2020', Dagger: '\u2021', permil: '\u2030', larr: '\u2190', uarr: '\u2191',
  rarr: '\u2192', darr: '\u2193', harr: '\u2194', lArr: '\u21d0', rArr: '\u21d2', hArr: '\u21d4',
  crarr: '\u21b5', le: '\u2264', ge: '\u2265', ne: '\u2260', equiv: '\u2261', asymp: '\u2248',
  infin: '\u221e', minus: '\u2212', lowast: '\u2217', radic: '\u221a', sum: '\u2211',
  prod: '\u220f', part: '\u2202', nabla: '\u2207', isin: '\u2208', notin: '\u2209', ni: '\u220b',
  empty: '\u2205', cap: '\u2229', cup: '\u222a', int: '\u222b', there4: '\u2234', sim: '\u223c',
  cong: '\u2245', sub: '\u2282', sup: '\u2283', nsub: '\u2284', sube: '\u2286', supe: '\u2287',
  oplus: '\u2295', otimes: '\u2297', perp: '\u22a5', sdot: '\u22c5', lceil: '\u2308', rceil: '\u2309',
  lfloor: '\u230a', rfloor: '\u230b', lang: '\u2329', rang: '\u232a', loz: '\u25ca', spades: '\u2660',
  clubs: '\u2663', hearts: '\u2665', diams: '\u2666', star: '\u2606', starf: '\u2605', check: '\u2713',
  cross: '\u2717', male: '\u2642', female: '\u2640', phone: '\u260e', sung: '\u266a',
  alpha: '\u03b1', beta: '\u03b2', gamma: '\u03b3', delta: '\u03b4', epsilon: '\u03b5', zeta: '\u03b6',
  eta: '\u03b7', theta: '\u03b8', iota: '\u03b9', kappa: '\u03ba', lambda: '\u03bb', mu: '\u03bc',
  nu: '\u03bd', xi: '\u03be', omicron: '\u03bf', pi: '\u03c0', rho: '\u03c1', sigma: '\u03c3',
  sigmaf: '\u03c2', tau: '\u03c4', upsilon: '\u03c5', phi: '\u03c6', chi: '\u03c7', psi: '\u03c8',
  omega: '\u03c9', Alpha: '\u0391', Beta: '\u0392', Gamma: '\u0393', Delta: '\u0394', Theta: '\u0398',
  Lambda: '\u039b', Pi: '\u03a0', Sigma: '\u03a3', Phi: '\u03a6', Psi: '\u03a8', Omega: '\u03a9',
  Agrave: '\u00c0', Aacute: '\u00c1', Acirc: '\u00c2', Atilde: '\u00c3', Auml: '\u00c4', Aring: '\u00c5',
  AElig: '\u00c6', Ccedil: '\u00c7', Egrave: '\u00c8', Eacute: '\u00c9', Ecirc: '\u00ca', Euml: '\u00cb',
  Igrave: '\u00cc', Iacute: '\u00cd', Icirc: '\u00ce', Iuml: '\u00cf', Ntilde: '\u00d1', Ograve: '\u00d2',
  Oacute: '\u00d3', Ocirc: '\u00d4', Otilde: '\u00d5', Ouml: '\u00d6', Oslash: '\u00d8', Ugrave: '\u00d9',
  Uacute: '\u00da', Ucirc: '\u00db', Uuml: '\u00dc', Yacute: '\u00dd', szlig: '\u00df', agrave: '\u00e0',
  aacute: '\u00e1', acirc: '\u00e2', atilde: '\u00e3', auml: '\u00e4', aring: '\u00e5', aelig: '\u00e6',
  ccedil: '\u00e7', egrave: '\u00e8', eacute: '\u00e9', ecirc: '\u00ea', euml: '\u00eb', igrave: '\u00ec',
  iacute: '\u00ed', icirc: '\u00ee', iuml: '\u00ef', ntilde: '\u00f1', ograve: '\u00f2', oacute: '\u00f3',
  ocirc: '\u00f4', otilde: '\u00f5', ouml: '\u00f6', oslash: '\u00f8', ugrave: '\u00f9', uacute: '\u00fa',
  ucirc: '\u00fb', uuml: '\u00fc', yacute: '\u00fd', yuml: '\u00ff', Yuml: '\u0178', OElig: '\u0152',
  oelig: '\u0153', Scaron: '\u0160', scaron: '\u0161', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f', ZeroWidthSpace: '\u200b',
  Tab: '\t', NewLine: '\n', colon: ':', comma: ',', period: '.', excl: '!', quest: '?',
  num: '#', dollar: '$', percnt: '%', lpar: '(', rpar: ')', ast: '*', plus: '+', sol: '/',
  bsol: '\\', semi: ';', equals: '=', commat: '@', lsqb: '[', rsqb: ']', lowbar: '_', grave: '`',
  lcub: '{', rcub: '}', verbar: '|', vert: '|', tilde: '\u02dc', hat: '^',
};

/** Legacy entities that browsers still decode without a trailing semicolon. */
const LEGACY = new Set(['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg', 'amp', 'AMP', 'LT', 'GT', 'QUOT', 'COPY', 'REG']);

function fromCodePoint(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '\ufffd';
  // Windows-1252 replacements used by the HTML spec for C1 controls.
  const c1: Record<number, number> = {
    0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020,
    0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152,
    0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022,
    0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a,
    0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
  };
  const mapped = c1[code] ?? code;
  try {
    return String.fromCodePoint(mapped);
  } catch {
    return '\ufffd';
  }
}

/**
 * Decode HTML character references. `inAttribute` mirrors the HTML rule that a
 * legacy reference without `;` must not be followed by `=` or an alphanumeric.
 */
export function decodeEntities(input: string, inAttribute = false): string {
  if (!input || input.indexOf('&') === -1) return input;
  let out = '';
  let i = 0;
  while (i < input.length) {
    const amp = input.indexOf('&', i);
    if (amp === -1) {
      out += input.slice(i);
      break;
    }
    out += input.slice(i, amp);
    i = amp + 1;
    if (input[i] === '#') {
      const m = /^#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?/.exec(input.slice(i));
      if (m) {
        const code = m[1] !== undefined ? parseInt(m[1], 16) : parseInt(m[2] ?? '0', 10);
        out += fromCodePoint(code);
        i += m[0].length;
      } else {
        out += '&';
      }
      continue;
    }
    const m = /^([a-zA-Z][a-zA-Z0-9]{1,31})(;?)/.exec(input.slice(i));
    if (!m) {
      out += '&';
      continue;
    }
    const name = m[1];
    const semi = m[2] === ';';
    let value = semi ? NAMED[name] : undefined;
    let consumed = m[0].length;
    if (value === undefined && !semi) {
      // Longest legacy prefix match, e.g. "&copy2024" or "&ampx".
      for (let len = Math.min(name.length, 6); len >= 2; len--) {
        const prefix = name.slice(0, len);
        if (LEGACY.has(prefix)) {
          const rest = name.slice(len, len + 1) || input[i + len] || '';
          if (inAttribute && (rest === '=' || /[a-zA-Z0-9]/.test(rest))) break;
          value = NAMED[prefix];
          consumed = len;
          break;
        }
      }
    }
    if (value !== undefined) {
      out += value;
      i += consumed;
    } else {
      out += '&';
    }
  }
  return out;
}

/** Names that the tokenizer must decode. Exposed for tests. */
export const ENTITY_COUNT = Object.keys(NAMED).length;
