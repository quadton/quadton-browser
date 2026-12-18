// Capture frozen v1 outputs as JSON fixtures for Rust parity tests.
// Run after `npm run build -w @quadton/engine`: node scripts/capture-v1-fixtures.mjs
import fs from 'node:fs';
import {
  decodeEntities,
  ENTITY_COUNT,
  HTMLTokenizer,
  tokenizeCSS,
  parseHTML,
  parseCSS,
  parseDeclarationList,
  parseSelectorList,
  parseNth,
  compareSpecificity,
  parseColor,
  colorToCss,
  evaluateLength,
  expandDeclaration,
  mediaMatches,
  computeStyleTree,
} from '../packages/engine/src/index.ts';
import {
  BUNDLED_BLOCKLIST,
  BLOCKLIST_VERSION,
  CATEGORY_LABELS,
  compileBlocklist,
  hostnameOf,
  matchBlocklist,
  parseBlocklist,
} from '../packages/app/src/lib/blocklist.ts';
import {
  buildRequestHeaders,
  checkHostAddresses,
  isAllowedContentType,
  isBotChallengeResponse,
  isPrivateIp,
  isTextualContentType,
  normalizeContentType,
  sanitizeResponseHeaders,
  validateTargetUrl,
} from '../server/proxy-core.mjs';

fs.mkdirSync('fixtures/v1', { recursive: true });
const write = (name, data) => fs.writeFileSync(`fixtures/v1/${name}`, JSON.stringify(data, null, 2) + '\n');

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------
function serializeNode(node) {
  if (node.nodeType === 1) {
    const attrs = {};
    for (const key of Object.keys(node.attributes).sort()) attrs[key] = node.attributes[key];
    return {
      type: 'element',
      tag: node.tagName,
      attrs,
      children: node.childNodes.map(serializeNode),
    };
  }
  if (node.nodeType === 3) return { type: 'text', data: node.data };
  if (node.nodeType === 8) return { type: 'comment', data: node.data };
  if (node.nodeType === 10) return { type: 'doctype', name: node.name };
  return { type: 'other', nodeType: node.nodeType };
}
function serializeDocument(html) {
  const doc = parseHTML(html);
  return {
    html,
    title: doc.title,
    tree: doc.childNodes.map(serializeNode),
  };
}

const entityInputs = [
  ['&amp; &lt; &gt; &quot; &apos;', false],
  ['&#65;&#x42;&#X43;', false],
  ['&copy; &nbsp; &mdash; &hellip; &euro;', false],
  ['&notanentity; &unknown;', false],
  ['a & b', false],
  ['&#0;&#x110000;', false],
  ['&copy 2024 &amp x', false],
  ['x=1&copy=2', true],
  ['x=1&copy=2', false],
  ['&ampx', false],
  ['&#128;&#147;', false],
];
const tokenInputs = [
  '<div class="a" id=b data-x=\'1\' disabled>Hello &amp; bye</div>',
  '<img src="a.png" src="b.png" alt=pic />',
  '<style>a > b { content: "<div>"; }</style><script>if (a < b && c > d) x();</script>',
  '<title>A &amp; B <b>not a tag</b></title>',
  '<!DOCTYPE html><!-- hello --><!bogus><?pi x?></>x',
  'a<!-- open',
  'ok<div class="x',
  '1 < 2 and 3 <4',
];
const documentInputs = [
  '<!doctype html><title>Hi</title><p>Hello</p>',
  '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body class="home"><div id="x">1</div></body></html>',
  '<p>one<p>two<div>three</div>',
  '<ul><li>a<li>b<li>c</ul>',
  '<table><tr><td>a<td>b<tr><td>c<td>d</table>',
  '<dl><dt>term<dd>def<dt>t2<dd>d2</dl>',
  '<select><option>a<option>b</select>',
  '<div><b><i>x</b></i></div></span><p>ok</p>',
  '<div>a</br>b</p></div>',
  '<head><title>A</title><head><meta name="x"></head><body><form id="f"><form id="g"><input></form></form></body>',
  '<html><head><style>p{color:red}</style><script>var a = "<p>";</script></head><body><p>x</p></body></html>',
  '<head><title>T</title></head><p>Body</p>',
  '<div>x</div>',
];
write('html.json', {
  source: 'packages/engine/test/html.test.ts (v1)',
  entityCount: ENTITY_COUNT,
  entities: entityInputs.map(([input, inAttribute]) => ({
    input,
    inAttribute,
    expected: decodeEntities(input, inAttribute),
  })),
  tokens: tokenInputs.map((html) => ({ html, tokens: HTMLTokenizer.tokenize(html) })),
  documents: documentInputs.map(serializeDocument),
});

// ---------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------
const V = { viewportWidth: 1000, viewportHeight: 800 };
const styleCases = [
  {
    name: 'ua-display',
    html: '<div></div><span></span><li></li><table></table><tr></tr><td></td><em></em><p></p>',
    selector: 'div',
    extraCss: [],
  },
  {
    name: 'specificity-and-important',
    html: '<style>div { color: blue } .a { color: green } div.a { color: purple } #x { color: orange } .a { color: teal !important }</style><div id="x" class="a">x</div>',
    selector: 'div',
  },
  {
    name: 'inheritance',
    html: '<div style="color:#123456; font-size:20px; font-weight:bold; text-align:center; border:2px solid red"><span>child</span></div>',
    selector: 'span',
  },
  {
    name: 'font-units',
    html: '<div style="font-size:2em"><span style="font-size:150%">x</span></div>',
    selector: 'span',
  },
  {
    name: 'viewport-units',
    html: '<div style="width:50vw; height:10vh; padding:2em; margin:10%">x</div>',
    selector: 'div',
  },
  {
    name: 'custom-properties',
    html: '<style>:root { --accent: #5ac8fa; --pad: 12px; --pad: 16px } div { --local: var(--pad); padding: var(--local); color: var(--missing, #fbd020); border-color: var(--accent) }</style><div>x</div>',
    selector: 'div',
  },
  {
    name: 'media-and-scheme',
    html: '<style>div { color: #333 } @media (max-width: 700px) { div { color: red } } @media (prefers-color-scheme: dark) { div { background-color: #111 } } div { padding: 4px }</style><div>x</div>',
    selector: 'div',
    opts: { prefersColorScheme: 'dark', viewportWidth: 600 },
  },
  {
    name: 'background-url-case',
    html: '<div style="background-image: url(https://Example.com/Img.PNG)">x</div>',
    selector: 'div',
  },
  {
    name: 'z-index-opacity-vertical-align',
    html: '<div style="position:absolute; z-index: 5; opacity: 3; vertical-align: -2px">x</div>',
    selector: 'div',
  },
  {
    name: 'font-weight-line-height',
    html: '<div style="font-size:20px; line-height:1.5; letter-spacing:0.1em; font-weight:bolder">x</div>',
    selector: 'div',
  },
];

const cssCss = `
  @import url(x.css);
  @font-face { font-family: X; src: url(x.woff2); }
  h1, .title { color: red; margin: 0 auto !important; }
  @media (max-width: 600px) { h1 { font-size: 20px; } }
  .broken { color: ; width 10px; }
  div::before { content: "x"; }
`;
function summarizeRules(rules) {
  return rules.map((r) => {
    if (r.type === 'style') {
      return {
        type: 'style',
        selectorText: r.selectorText,
        order: r.order,
        declarations: r.declarations,
      };
    }
    if (r.type === 'media') {
      return { type: 'media', query: r.query, rules: summarizeRules(r.rules) };
    }
    return { type: 'other', name: r.name, prelude: r.prelude };
  });
}

const lengthCtx = { fontSize: 20, rootFontSize: 16, viewportWidth: 1000, viewportHeight: 500, percentBase: 400 };
const lengthCases = [
  ['10px', lengthCtx],
  ['2em', lengthCtx],
  ['2rem', lengthCtx],
  ['50%', lengthCtx],
  ['10vw', lengthCtx],
  ['10vh', lengthCtx],
  ['5vmin', lengthCtx],
  ['5vmax', lengthCtx],
  ['12pt', lengthCtx],
  ['calc(100% - 2 * 10px)', lengthCtx],
  ['calc((100% - 40px) / 2)', lengthCtx],
  ['min(10px, 2em)', lengthCtx],
  ['max(10px, 2em)', lengthCtx],
  ['clamp(10px, 100px, 2em)', lengthCtx],
  ['calc(10vw + 1em)', lengthCtx],
  ['auto', lengthCtx],
  ['calc(10px + )', lengthCtx],
  ['50%', { ...lengthCtx, percentBase: null }],
];
const colorCases = ['#f00', '#ff000080', 'rgb(10, 20, 30)', 'rgba(10,20,30,0.5)', 'rgb(10 20 30 / 50%)', 'hsl(0, 100%, 50%)', 'hsl(120 100% 25%)', 'rebeccapurple', 'transparent', 'notacolor'];
const shorthandCases = [
  ['margin', '1px 2px'],
  ['padding', '1px 2px 3px'],
  ['padding', '1px 2px 3px 4px'],
  ['padding', '1px 2px 3px 4px 5px'],
  ['border', '2px solid red'],
  ['border-top', 'thin dashed #00f'],
  ['border-radius', '4px 8px'],
  ['outline', '1px solid black'],
  ['background', '#fff url(a.png) no-repeat center'],
  ['font', 'italic bold 16px/1.5 "Inter", sans-serif'],
  ['font', 'nonsense'],
  ['flex', '1'],
  ['flex', 'none'],
  ['flex', '2 0 100px'],
  ['gap', '4px 8px'],
  ['overflow', 'hidden'],
  ['list-style', 'square inside'],
  ['text-decoration', 'underline red'],
  ['margin', 'inherit'],
  ['--brand', '  #FBD020 '],
];
const mediaCases = [
  ['screen', { width: 1000, height: 800 }],
  ['print', { width: 1000, height: 800 }],
  ['(max-width: 800px)', { width: 1000, height: 800 }],
  ['(max-width: 1200px)', { width: 1000, height: 800 }],
  ['(min-width: 1000px) and (max-width: 1400px)', { width: 1000, height: 800 }],
  ['screen and (min-height: 700px)', { width: 1000, height: 800 }],
  ['not print', { width: 1000, height: 800 }],
  ['(width >= 900px)', { width: 1000, height: 800 }],
  ['(height < 700px)', { width: 1000, height: 800 }],
  ['(prefers-color-scheme: dark)', { width: 1000, height: 800 }],
  ['(prefers-color-scheme: dark)', { width: 1000, height: 800, prefersColorScheme: 'dark' }],
  ['(orientation: landscape)', { width: 1000, height: 800 }],
  ['(min-width: 40em)', { width: 1000, height: 800 }],
  ['', { width: 1000, height: 800 }],
  ['(unknown-feature: 1), (max-width: 500px)', { width: 1000, height: 800 }],
  ['(unknown-feature: 1), (max-width: 1200px)', { width: 1000, height: 800 }],
];
const selectorDocHtml = `
    <div id="root" class="app dark">
      <ul class="list">
        <li class="item first" data-kind="a b">one</li>
        <li class="item" data-kind="ab">two</li>
        <li class="item last" lang="en-US">three</li>
      </ul>
      <p class="text"><a href="https://example.com/page.html" title="Hello">link</a></p>
      <input type="checkbox" checked disabled>
      <span></span>
    </div>`;
const selectorQueries = ['li.item', '#root.dark', '.item.last', 'ul > li', 'div li', 'li + li', 'li.first ~ li', 'p a', 'ul > p', 'a[href]', 'a[href^="https"]', 'a[href$=".html"]', 'a[title="hello" i]', 'li[data-kind~="b"]', 'li[lang|="en"]', 'li[data-kind*="b"]', 'a[href="nope"]', 'li:first-child', 'li:last-child', 'li:nth-child(2)', 'li:nth-child(odd)', 'li:nth-child(2n)', 'li:nth-last-child(1)', 'li:nth-child(3n+1)', 'li:not(.first)', 'li:is(.first, .last)', 'li:where(.first)', 'p:first-of-type', 'input:checked', 'input:disabled', 'a:any-link', 'span:empty', 'html:root', 'li:hover', 'li:only-child', 'head:only-of-type'];
const selectorInputs = ['div', 'div::before', 'p:after', 'p:first-line', 'p:hover', '..bad, p', '', 'p:nth-child(2n+1)', 'p:nth-child(bad)', '#id .c p', 'ul li a', 'a[href]', '*', ':not(#x)', ':where(#x)', 'li:nth-child(2n)'];
const captureSelector = (s) => {
  const list = parseSelectorList(s);
  return {
    input: s,
    count: list.length,
    selectors: list.map((c) => ({ selector: String(c.selector ?? ''), specificity: c.specificity })),
  };
};
const selectorDoc = parseHTML(selectorDocHtml);
const selectorCounts = Object.fromEntries(selectorQueries.map((q) => [q, selectorDoc.querySelectorAll(q).length]));
const styleFixtures = styleCases.map((c) => {
  const doc = parseHTML(c.html);
  const styles = computeStyleTree(doc, { ...V, extraCss: c.extraCss ?? [], ...(c.opts ?? {}) });
  const el = doc.querySelector(c.selector);
  const style = styles.get(el);
  const props = ['display', 'position', 'color', 'background-color', 'background-image', 'font-size', 'font-weight', 'font-style', 'font-family', 'line-height', 'letter-spacing', 'text-align', 'border-top-width', 'border-top-style', 'border-top-color', 'padding-top', 'margin-top', 'width', 'height', 'z-index', 'opacity', 'vertical-align'];
  return {
    name: c.name,
    html: c.html,
    selector: c.selector,
    extraCss: c.extraCss ?? [],
    opts: c.opts ?? {},
    expected: Object.fromEntries(props.map((p) => [p, style.get(p)])),
  };
});

write('css.json', {
  source: 'packages/engine/test/css.test.ts (v1)',
  tokens: ['a.b#c > d { width: calc(100% - 2 * 10px); color: #ff0000; background: url(x.png); font: 14px "Inter", sans-serif; }', '/* c */ .a\\:b { width: 10px; } @media screen { } "unterminated\nx', 'a { background: url("a b.png") }'].map((css) => ({
    css,
    tokens: tokenizeCSS(css),
  })),
  stylesheet: parseCSS(cssCss).rules.map((r) => ({
    type: r.type,
    selectorText: r.selectorText,
    query: r.query,
    name: r.name,
    order: r.order,
  })),
  stylesheetSummary: summarizeRules(parseCSS(cssCss).rules),
  declarations: ['color: red; background: #fff; broken; width: 10px !important', 'content: "a;b"; color: blue'].map((block) => ({
    block,
    declarations: parseDeclarationList(block),
  })),
  colors: colorCases.map((input) => ({ input, expected: parseColor(input) })),
  colorCss: [
    { r: 1, g: 2, b: 3, a: 0.5 },
    { r: 1, g: 2, b: 3, a: 1 },
  ].map((rgba) => ({ rgba, expected: colorToCss(rgba) })),
  lengths: lengthCases.map(([raw, ctx]) => ({ raw, ctx, expected: evaluateLength(raw, ctx) })),
  shorthands: shorthandCases.map(([prop, value]) => ({ prop, value, expected: expandDeclaration(prop, value) })),
  expandGlobal: expandDeclaration('margin', 'inherit'),
  media: mediaCases.map(([query, env]) => ({ query, env, expected: mediaMatches(query, env) })),
  nth: ['odd', 'even', '3', '-n+3', 'nonsense'].map((raw) => ({ raw, expected: parseNth(raw) })),
  specificityCompare: [
    [compareSpecificity([1, 0, 0], [0, 9, 9]) > 0, true],
    [compareSpecificity([0, 1, 1], [0, 1, 1]) === 0, true],
  ],
  selectors: selectorInputs.map(captureSelector),
  selectorDocHtml,
  selectorCounts,
  styles: styleFixtures,
});

// ---------------------------------------------------------------------------
// Blocklist
// ---------------------------------------------------------------------------
const hostsText = [
  '# comment line',
  '! adblock style comment',
  '0.0.0.0 ads.example.com',
  '127.0.0.1 tracker.example.net  # trailing comment',
  '::1 ipv6.example.org',
  'plain.example.org',
  '*.wild.example.org',
  '.dot.example.org',
  '0.0.0.0 localhost',
  '0.0.0.0 0.0.0.0',
  'bad line with too many words here',
  'not a domain!',
  '',
].join('\n');
const compiled = compileBlocklist(['tracker.example.org', 'https://bad.example', 'doubleclick.net', '']);
write('blocklist.json', {
  source: 'packages/engine/test/blocklist.test.ts (v1)',
  version: BLOCKLIST_VERSION,
  labels: CATEGORY_LABELS,
  bundled: BUNDLED_BLOCKLIST,
  parse: [
    { text: hostsText, expected: parseBlocklist(hostsText) },
    { text: '0.0.0.0 ADS.Example.com\nads.example.com\nADS.EXAMPLE.COM\n', expected: parseBlocklist('0.0.0.0 ADS.Example.com\nads.example.com\nADS.EXAMPLE.COM\n') },
    { text: '', expected: parseBlocklist('') },
    { text: '\r\n# only comments\r\n', expected: parseBlocklist('\r\n# only comments\r\n') },
    { text: '0.0.0.0 a.example.com\r\n0.0.0.0 b.example.com\r\n', expected: parseBlocklist('0.0.0.0 a.example.com\r\n0.0.0.0 b.example.com\r\n') },
  ],
  hosts: ['doubleclick.net', 'www.google-analytics.com', 'static.ads-twitter.com', 'ads-twitter.com', 'fpjs.io', 'connect.facebook.net', 'a.b.doubleclick.net', 'notdoubleclick.net', 'doubleclick.net.example.com', 'example.com', '', 'DOUBLECLICK.NET.', 'sub.tracker.example.org'].map((host) => ({ host, expected: matchBlocklist(host, compiled) })),
  customSize: compiled.size,
  hostnameOf: ['https://Example.com:443/path', 'http://user:pass@sub.example.org/x', 'http://[::1]:8080/', 'quadton://settings', 'not a url'].map((url) => ({ url, expected: hostnameOf(url) })),
});

// ---------------------------------------------------------------------------
// Proxy policy
// ---------------------------------------------------------------------------
const proxyUrls = [
  'https://example.com/',
  'http://example.com/path?q=1#x',
  'https://EXAMPLE.COM:443/',
  'http://example.com:80/',
  'javascript:alert(1)',
  'file:///etc/passwd',
  'ftp://example.com/',
  'data:text/html,hi',
  'gopher://x',
  'chrome://settings',
  'view-source:https://x.com',
  '',
  '   ',
  'not a url',
  'https://',
  'http://exa mple.com/',
  'https://user:pass@example.com/',
  'https://example.com/' + 'a'.repeat(3000),
  'http://example.com:8080/',
  'https://example.com:22/',
  'http://example.com:443/',
  'https://example.com:80/',
  'http://localhost/',
  'http://LOCALHOST./',
  'http://foo.localhost/',
  'http://printer.local/',
  'http://db.internal/',
  'http://metadata.google.internal/',
  'http://intranet/',
  'http://127.0.0.1/',
  'http://127.1/',
  'http://2130706433/',
  'http://0x7f000001/',
  'http://0.0.0.0/',
  'http://10.1.2.3/',
  'http://172.16.0.1/',
  'http://172.31.255.255/',
  'http://192.168.1.1/',
  'http://169.254.169.254/latest/meta-data/',
  'http://100.64.0.1/',
  'http://[::1]/',
  'http://[::]/',
  'http://[fe80::1]/',
  'http://[fd00::1]/',
  'http://[::ffff:127.0.0.1]/',
  'http://[::ffff:10.0.0.1]/',
  'http://93.184.216.34/',
  'http://[2606:2800:220:1:248:1893:25c8:1946]/',
];
const proxyUrlCases = proxyUrls.map((url) => {
  const r = validateTargetUrl(url);
  return r.ok ? { url, ok: true, href: r.href } : { url, ok: false, code: r.code };
});
const privateTrue = ['0.0.0.0', '10.0.0.1', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.255.255.254', '169.254.1.1', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.2.5', '192.168.0.1', '198.18.0.1', '198.51.100.2', '203.0.113.9', '224.0.0.1', '240.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'febf::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:192.168.1.1', '64:ff9b::10.0.0.1', '2001:db8::1', '100::1', '', 'not-an-ip', '999.1.1.1'];
const privateFalse = ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.15.255.255', '172.32.0.0', '100.63.255.255', '100.128.0.0', '192.169.0.1', '11.0.0.1', '2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '64:ff9b::8.8.8.8'];
write('proxy.json', {
  source: 'packages/engine/test/proxy.test.ts (v1) / server/proxy-core.mjs',
  urls: [...proxyUrlCases, { url: null, ok: false, code: validateTargetUrl(undefined).code }],
  privateTrue: privateTrue.map((ip) => ({ ip, expected: isPrivateIp(ip) })),
  privateFalse: privateFalse.map((ip) => ({ ip, expected: isPrivateIp(ip) })),
  requestHeaders: buildRequestHeaders(),
  contentTypes: [
    'text/html; charset=ISO-8859-1',
    'text/css',
    'image/png',
    'image/svg+xml',
    'application/pdf',
    'application/x-shockwave-flash',
    'text/javascript',
    '',
  ].map((ct) => ({
    input: ct,
    allowed: isAllowedContentType(ct),
    normalized: normalizeContentType(ct),
    textual: isTextualContentType(ct),
  })),
  responseHeaders: sanitizeResponseHeaders('text/html; charset=utf-8', 1234),
  botChallenge: [
    { status: 200, headers: {}, body: 'Just a moment', expected: false },
    { status: 403, headers: {}, body: 'forbidden', expected: false },
    { status: 403, headers: {}, body: '<title>Just a moment...</title> Cloudflare challenge', expected: true },
    { status: 503, headers: { 'cf-mitigated': 'challenge' }, body: '', expected: true },
  ].map((c) => ({ ...c, expected: isBotChallengeResponse(c.status, c.headers, Buffer.from(c.body)) })),
});

const dnsCases = [];
for (const [host, addresses] of [
  ['example.com', ['93.184.216.34']],
  ['evil.test', ['93.184.216.34', '127.0.0.1']],
  ['evil.test', ['::1']],
  ['nope.invalid', null],
  ['nope.invalid', []],
]) {
  const lookup = async () => {
    if (addresses === null) throw new Error('ENOTFOUND');
    return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
  const result = await checkHostAddresses(host, lookup);
  dnsCases.push({ host, addresses: addresses ?? 'error', expected: result });
}
write('proxy-dns.json', { cases: dnsCases });

write('manifest.json', {
  source: {
    branch: 'v1',
    tag: 'v1.0.0-alpha.1',
    commit: '0deae2c2c5f89ecf8f0fd7b2fe4703a5ca15b4cb',
  },
  capturedAt: '2026-12-18',
  generator: 'scripts/capture-v1-fixtures.mjs',
  files: ['html.json', 'css.json', 'blocklist.json', 'proxy.json', 'proxy-dns.json'],
});
console.log('captured v1 fixtures into fixtures/v1');
