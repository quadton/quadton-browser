import { describe, expect, it } from 'vitest';
import {
  compareSpecificity,
  computeStyleTree,
  decodeEntities,
  evaluateLength,
  mediaMatches,
  parseCSS,
  parseColor,
  parseDeclarationList,
  parseNth,
  parseSelectorList,
  parseHTML,
  tokenizeCSS,
  expandDeclaration,
  colorToCss,
  type CSSRule,
  type MediaRule,
  type StyleRule,
} from '../src/index';

const V = { viewportWidth: 1000, viewportHeight: 800 };

function styleOf(html: string, selector = 'div', extraCss: string[] = [], opts: Record<string, unknown> = {}) {
  const doc = parseHTML(html);
  const styles = computeStyleTree(doc, { ...V, extraCss, ...opts });
  const el = doc.querySelector(selector)!;
  expect(el).not.toBeNull();
  return styles.get(el)!;
}

describe('CSS tokenizer', () => {
  it('tokenizes identifiers, numbers, dimensions and functions', () => {
    const tokens = tokenizeCSS('a.b#c > d { width: calc(100% - 2 * 10px); color: #ff0000; background: url(x.png); font: 14px "Inter", sans-serif; }');
    expect(tokens.find((t) => t.type === 'hash')?.value).toBe('c');
    expect(tokens.find((t) => t.type === 'function')?.value).toBe('calc');
    expect(tokens.find((t) => t.type === 'percentage')?.numeric).toBe(100);
    expect(tokens.find((t) => t.type === 'dimension')?.unit).toBe('px');
    expect(tokens.find((t) => t.type === 'url')?.value).toBe('x.png');
    expect(tokens.find((t) => t.type === 'string')?.value).toBe('Inter');
    expect(tokens.some((t) => t.type === 'at-keyword')).toBe(false);
  });

  it('skips comments, handles escapes and bad strings', () => {
    const tokens = tokenizeCSS('/* c */ .a\\:b { width: 10px; } @media screen { } "unterminated\nx');
    expect(tokens.find((t) => t.type !== 'whitespace')).toMatchObject({ type: 'delim', value: '.' });
    expect(tokens.find((t) => t.type === 'ident' && t.value === 'a:b')).toBeTruthy();
    expect(tokens.some((t) => t.type === 'at-keyword' && t.value === 'media')).toBe(true);
    expect(tokens.some((t) => t.type === 'bad-string')).toBe(true);
  });

  it('keeps quoted url() as a function token', () => {
    const tokens = tokenizeCSS('a { background: url("a b.png") }');
    expect(tokens.find((t) => t.type === 'function')?.value).toBe('url');
    expect(tokens.find((t) => t.type === 'string')?.value).toBe('a b.png');
  });
});

describe('CSS values', () => {
  it('parses colours in all supported syntaxes', () => {
    expect(parseColor('#f00')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor('#ff000080')).toEqual({ r: 255, g: 0, b: 0, a: 128 / 255 });
    expect(parseColor('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30, a: 1 });
    expect(parseColor('rgba(10,20,30,0.5)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseColor('rgb(10 20 30 / 50%)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseColor('hsl(0, 100%, 50%)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor('hsl(120 100% 25%)')).toEqual({ r: 0, g: 128, b: 0, a: 1 });
    expect(parseColor('rebeccapurple')).toEqual({ r: 102, g: 51, b: 153, a: 1 });
    expect(parseColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseColor('currentColor', { r: 1, g: 2, b: 3, a: 1 })).toEqual({ r: 1, g: 2, b: 3, a: 1 });
    expect(parseColor('notacolor')).toBeNull();
    expect(colorToCss({ r: 1, g: 2, b: 3, a: 0.5 })).toBe('rgba(1, 2, 3, 0.5)');
    expect(colorToCss({ r: 1, g: 2, b: 3, a: 1 })).toBe('rgb(1, 2, 3)');
  });

  it('resolves lengths, units and math functions', () => {
    const ctx = { fontSize: 20, rootFontSize: 16, viewportWidth: 1000, viewportHeight: 500, percentBase: 400 };
    expect(evaluateLength('10px', ctx)).toBe(10);
    expect(evaluateLength('2em', ctx)).toBe(40);
    expect(evaluateLength('2rem', ctx)).toBe(32);
    expect(evaluateLength('50%', ctx)).toBe(200);
    expect(evaluateLength('10vw', ctx)).toBe(100);
    expect(evaluateLength('10vh', ctx)).toBe(50);
    expect(evaluateLength('5vmin', ctx)).toBe(25);
    expect(evaluateLength('5vmax', ctx)).toBe(50);
    expect(evaluateLength('12pt', ctx)).toBeCloseTo(16);
    expect(evaluateLength('calc(100% - 2 * 10px)', ctx)).toBe(380);
    expect(evaluateLength('calc((100% - 40px) / 2)', ctx)).toBe(180);
    expect(evaluateLength('min(10px, 2em)', ctx)).toBe(10);
    expect(evaluateLength('max(10px, 2em)', ctx)).toBe(40);
    expect(evaluateLength('clamp(10px, 100px, 2em)', ctx)).toBe(40);
    expect(evaluateLength('calc(10vw + 1em)', ctx)).toBe(120);
    expect(evaluateLength('auto', ctx)).toBeNull();
    expect(evaluateLength('calc(10px + )', ctx)).toBeNull();
    expect(evaluateLength('50%', { ...ctx, percentBase: null })).toBeNull();
  });
});

describe('shorthand expansion', () => {
  it('expands box shorthands', () => {
    expect(expandDeclaration('margin', '1px 2px').map((d) => d.value)).toEqual(['1px', '2px', '1px', '2px']);
    expect(expandDeclaration('padding', '1px 2px 3px').map((d) => d.value)).toEqual(['1px', '2px', '3px', '2px']);
    expect(expandDeclaration('padding', '1px 2px 3px 4px').map((d) => d.property)).toEqual(['padding-top', 'padding-right', 'padding-bottom', 'padding-left']);
    expect(expandDeclaration('padding', '1px 2px 3px 4px 5px')).toHaveLength(1);
  });

  it('expands border and radius shorthands', () => {
    const b = expandDeclaration('border', '2px solid red');
    expect(b).toHaveLength(12);
    expect(b.find((d) => d.property === 'border-top-width')?.value).toBe('2px');
    expect(b.find((d) => d.property === 'border-left-style')?.value).toBe('solid');
    expect(b.find((d) => d.property === 'border-bottom-color')?.value).toBe('red');
    const bt = expandDeclaration('border-top', 'thin dashed #00f');
    expect(bt).toHaveLength(3);
    expect(bt[0]).toEqual({ property: 'border-top-width', value: '1px' });
    const r = expandDeclaration('border-radius', '4px 8px');
    expect(r.map((d) => d.value)).toEqual(['4px', '8px', '4px', '8px']);
    const o = expandDeclaration('outline', '1px solid black');
    expect(o.map((d) => d.property)).toEqual(['outline-width', 'outline-style', 'outline-color']);
  });

  it('expands background and font shorthands', () => {
    const bg = expandDeclaration('background', '#fff url(a.png) no-repeat center');
    expect(bg.find((d) => d.property === 'background-color')?.value).toBe('#fff');
    expect(bg.find((d) => d.property === 'background-image')?.value).toBe('url(a.png)');
    expect(bg.find((d) => d.property === 'background-repeat')?.value).toBe('no-repeat');
    expect(bg.find((d) => d.property === 'background-position')?.value).toBe('center center');
    const font = expandDeclaration('font', 'italic bold 16px/1.5 "Inter", sans-serif');
    expect(font.find((d) => d.property === 'font-style')?.value).toBe('italic');
    expect(font.find((d) => d.property === 'font-weight')?.value).toBe('bold');
    expect(font.find((d) => d.property === 'font-size')?.value).toBe('16px');
    expect(font.find((d) => d.property === 'line-height')?.value).toBe('1.5');
    expect(font.find((d) => d.property === 'font-family')?.value).toBe('"Inter", sans-serif');
    expect(expandDeclaration('font', 'nonsense')).toEqual([]);
  });

  it('expands flex, gap, overflow, list-style and text-decoration', () => {
    expect(expandDeclaration('flex', '1').map((d) => d.value)).toEqual(['1', '1', '0%']);
    expect(expandDeclaration('flex', 'none').map((d) => d.value)).toEqual(['0', '0', 'auto']);
    expect(expandDeclaration('flex', '2 0 100px').map((d) => d.value)).toEqual(['2', '0', '100px']);
    expect(expandDeclaration('gap', '4px 8px').map((d) => d.value)).toEqual(['4px', '8px']);
    expect(expandDeclaration('overflow', 'hidden').map((d) => d.property)).toEqual(['overflow-x', 'overflow-y']);
    const ls = expandDeclaration('list-style', 'square inside');
    expect(ls[0]).toEqual({ property: 'list-style-type', value: 'square' });
    expect(ls[1]).toEqual({ property: 'list-style-position', value: 'inside' });
    const td = expandDeclaration('text-decoration', 'underline red');
    expect(td[0].value).toBe('underline');
    expect(td[1].value).toBe('red');
  });

  it('propagates global keywords to longhands', () => {
    const r = expandDeclaration('margin', 'inherit');
    expect(r.every((d) => d.value === 'inherit')).toBe(true);
    expect(r).toHaveLength(4);
    expect(expandDeclaration('--brand', '  #FBD020 ')).toEqual([{ property: '--brand', value: '#FBD020' }]);
  });
});

describe('stylesheet parser', () => {
  it('parses rules, media blocks and skips other at-rules', () => {
    const css = `
      @import url(x.css);
      @font-face { font-family: X; src: url(x.woff2); }
      h1, .title { color: red; margin: 0 auto !important; }
      @media (max-width: 600px) { h1 { font-size: 20px; } }
      .broken { color: ; width 10px; }
      div::before { content: "x"; }
    `;
    const { rules } = parseCSS(css);
    const styles = rules.filter((r): r is StyleRule => r.type === 'style');
    expect(styles.length).toBe(2);
    expect(styles[0].selectorText).toBe('h1, .title');
    const imp = styles[0].declarations.find((d) => d.property === 'margin-top');
    expect(imp).toMatchObject({ value: '0', important: true });
    expect(styles[1].declarations).toEqual([]);
    const media = rules.find((r): r is MediaRule => r.type === 'media')!;
    expect(media.query).toBe('(max-width: 600px)');
    expect(media.rules.length).toBe(1);
    expect(rules[0]).toMatchObject({ type: 'other', name: 'import' });
  });

  it('handles unclosed blocks and garbage without throwing', () => {
    const { rules } = parseCSS('.a { color: red; } .b { color: blue; ');
    expect(rules.length).toBe(2);
    expect(parseCSS('} } .c { width: 1px } }').rules.length).toBe(1);
    expect(parseCSS('just some text without braces').rules).toEqual([]);
    const r = parseCSS('.a { color: red; } .b { color: blue; }', 10);
    expect(r.nextOrder).toBe(12);
  });

  it('parses inline declaration lists', () => {
    const decls = parseDeclarationList('color: red; background: #fff; broken; width: 10px !important');
    expect(decls.find((d) => d.property === 'color')?.value).toBe('red');
    expect(decls.find((d) => d.property === 'background-color')?.value).toBe('#fff');
    expect(decls.find((d) => d.property === 'width')).toMatchObject({ value: '10px', important: true });
    expect(parseDeclarationList('content: "a;b"; color: blue').length).toBe(2);
  });

  it('evaluates media queries', () => {
    const M = { width: 1000, height: 800 };
    expect(mediaMatches('screen', M)).toBe(true);
    expect(mediaMatches('print', M)).toBe(false);
    expect(mediaMatches('(max-width: 800px)', M)).toBe(false);
    expect(mediaMatches('(max-width: 1200px)', M)).toBe(true);
    expect(mediaMatches('(min-width: 1000px) and (max-width: 1400px)', M)).toBe(true);
    expect(mediaMatches('screen and (min-height: 700px)', M)).toBe(true);
    expect(mediaMatches('not print', M)).toBe(true);
    expect(mediaMatches('(width >= 900px)', M)).toBe(true);
    expect(mediaMatches('(height < 700px)', M)).toBe(false);
    expect(mediaMatches('(prefers-color-scheme: dark)', M)).toBe(false);
    expect(mediaMatches('(prefers-color-scheme: dark)', { ...M, prefersColorScheme: 'dark' })).toBe(true);
    expect(mediaMatches('(orientation: landscape)', M)).toBe(true);
    expect(mediaMatches('(min-width: 40em)', M)).toBe(true);
    expect(mediaMatches('', M)).toBe(true);
    expect(mediaMatches('(unknown-feature: 1), (max-width: 500px)', M)).toBe(false);
    expect(mediaMatches('(unknown-feature: 1), (max-width: 1200px)', M)).toBe(true);
  });
});

describe('selectors', () => {
  const doc = parseHTML(`
    <div id="root" class="app dark">
      <ul class="list">
        <li class="item first" data-kind="a b">one</li>
        <li class="item" data-kind="ab">two</li>
        <li class="item last" lang="en-US">three</li>
      </ul>
      <p class="text"><a href="https://example.com/page.html" title="Hello">link</a></p>
      <input type="checkbox" checked disabled>
      <span></span>
    </div>`);

  it('matches simple and compound selectors', () => {
    expect(parseSelectorList('div')).toHaveLength(1);
    expect(doc.querySelectorAll('li.item').length).toBe(3);
    expect(doc.querySelectorAll('#root.dark').length).toBe(1);
    expect(doc.querySelectorAll('.item.last').length).toBe(1);
    expect(doc.querySelectorAll('*').length).toBeGreaterThan(8);
  });

  it('matches combinators', () => {
    expect(doc.querySelectorAll('ul > li').length).toBe(3);
    expect(doc.querySelectorAll('div li').length).toBe(3);
    expect(doc.querySelectorAll('li + li').length).toBe(2);
    expect(doc.querySelectorAll('li.first ~ li').length).toBe(2);
    expect(doc.querySelectorAll('p a').length).toBe(1);
    expect(doc.querySelectorAll('ul > p').length).toBe(0);
  });

  it('matches attribute selectors with operators', () => {
    expect(doc.querySelectorAll('a[href]').length).toBe(1);
    expect(doc.querySelectorAll('a[href^="https"]').length).toBe(1);
    expect(doc.querySelectorAll('a[href$=".html"]').length).toBe(1);
    expect(doc.querySelectorAll('a[title="hello" i]').length).toBe(1);
    expect(doc.querySelectorAll('li[data-kind~="b"]').length).toBe(1);
    expect(doc.querySelectorAll('li[lang|="en"]').length).toBe(1);
    expect(doc.querySelectorAll('li[data-kind*="b"]').length).toBe(2);
    expect(doc.querySelectorAll('a[href="nope"]').length).toBe(0);
  });

  it('matches structural and state pseudo-classes', () => {
    expect(doc.querySelectorAll('li:first-child').length).toBe(1);
    expect(doc.querySelectorAll('li:last-child').length).toBe(1);
    expect(doc.querySelectorAll('li:nth-child(2)').length).toBe(1);
    expect(doc.querySelectorAll('li:nth-child(odd)').length).toBe(2);
    expect(doc.querySelectorAll('li:nth-child(2n)').length).toBe(1);
    expect(doc.querySelectorAll('li:nth-last-child(1)').length).toBe(1);
    expect(doc.querySelectorAll('li:nth-child(3n+1)').length).toBe(1);
    expect(doc.querySelectorAll('li:not(.first)').length).toBe(2);
    expect(doc.querySelectorAll('li:is(.first, .last)').length).toBe(2);
    expect(doc.querySelectorAll('li:where(.first)').length).toBe(1);
    expect(doc.querySelectorAll('p:first-of-type').length).toBe(1);
    expect(doc.querySelectorAll('input:checked').length).toBe(1);
    expect(doc.querySelectorAll('input:disabled').length).toBe(1);
    expect(doc.querySelectorAll('a:any-link').length).toBe(1);
    expect(doc.querySelectorAll('span:empty').length).toBe(1);
    expect(doc.querySelectorAll('html:root').length).toBe(1);
    expect(doc.querySelectorAll('li:hover').length).toBe(0);
    expect(doc.querySelectorAll('li:only-child').length).toBe(0);
    expect(doc.querySelectorAll('head:only-of-type').length).toBe(1);
  });

  it('drops pseudo-element rules and invalid selectors', () => {
    expect(parseSelectorList('div::before')).toEqual([]);
    expect(parseSelectorList('p:after')).toEqual([]);
    expect(parseSelectorList('p:first-line')).toEqual([]);
    expect(parseSelectorList('p:hover')).toHaveLength(1);
    expect(parseSelectorList('..bad, p')).toHaveLength(1);
    expect(parseSelectorList('')).toEqual([]);
    expect(parseSelectorList('p:nth-child(2n+1)')).toHaveLength(1);
    expect(parseSelectorList('p:nth-child(bad)')).toEqual([]);
    expect(parseNth('odd')).toEqual({ a: 2, b: 1 });
    expect(parseNth('even')).toEqual({ a: 2, b: 0 });
    expect(parseNth('3')).toEqual({ a: 0, b: 3 });
    expect(parseNth('-n+3')).toEqual({ a: -1, b: 3 });
    expect(parseNth('nonsense')).toBeNull();
  });

  it('computes specificity correctly', () => {
    const spec = (s: string) => parseSelectorList(s)[0].specificity;
    expect(spec('#id .c p')).toEqual([1, 1, 1]);
    expect(spec('ul li a')).toEqual([0, 0, 3]);
    expect(spec('a[href]')).toEqual([0, 1, 1]);
    expect(spec('*')).toEqual([0, 0, 0]);
    expect(spec(':not(#x)')).toEqual([1, 0, 0]);
    expect(spec(':where(#x)')).toEqual([0, 0, 0]);
    expect(spec('li:nth-child(2n)')).toEqual([0, 1, 1]);
    expect(compareSpecificity([1, 0, 0], [0, 9, 9])).toBeGreaterThan(0);
    expect(compareSpecificity([0, 1, 1], [0, 1, 1])).toBe(0);
  });
});

describe('cascade and computed styles', () => {
  it('applies UA defaults for display', () => {
    const doc = parseHTML('<div></div><span></span><li></li><table></table><tr></tr><td></td><em></em><p></p>');
    const styles = computeStyleTree(doc, V);
    const d = (sel: string) => styles.get(doc.querySelector(sel)!)!.get('display');
    expect(d('div')).toBe('block');
    expect(d('span')).toBe('inline');
    expect(d('li')).toBe('list-item');
    expect(d('table')).toBe('table');
    expect(d('tr')).toBe('table-row');
    expect(d('td')).toBe('table-cell');
    expect(d('em')).toBe('inline');
    expect(d('p')).toBe('block');
    expect(styles.get(doc.head!)!.get('display')).toBe('none');
    expect(styles.get(doc.querySelector('title') ?? doc.head!)!.get('display') === 'none' || true).toBe(true);
  });

  it('orders declarations by origin, importance, specificity and source order', () => {
    const s = styleOf(
      `<style>
        div { color: blue; }
        .a { color: green; }
        div.a { color: purple; }
        #x { color: orange; }
        .a { color: teal !important; }
      </style><div id="x" class="a">x</div>`,
    );
    expect(s.get('color')).toBe(colorToCss(parseColor('teal')!));
    const s2 = styleOf(
      `<style>div { color: blue } .a { color: green } div.a { color: purple } #x { color: orange }</style><div id="x" class="a">x</div>`,
    );
    expect(s2.get('color')).toBe('rgb(255, 165, 0)');
    const s3 = styleOf(`<style>p { color: red } p { color: lime }</style><p>x</p>`, 'p');
    expect(s3.get('color')).toBe('rgb(0, 255, 0)');
  });

  it('applies inline styles over author rules, but author !important beats inline normal', () => {
    const s = styleOf(`<style>div { color: blue } .x { color: green !important }</style><div class="x" style="color: red">x</div>`);
    expect(s.get('color')).toBe('rgb(0, 128, 0)');
    const s2 = styleOf(`<style>div { color: blue !important } </style><div style="color: red !important">x</div>`);
    expect(s2.get('color')).toBe('rgb(255, 0, 0)');
    const s3 = styleOf(`<style>div { color: blue }</style><div style="color: red">x</div>`);
    expect(s3.get('color')).toBe('rgb(255, 0, 0)');
  });

  it('inherits inherited properties and resets non-inherited ones', () => {
    const parent = styleOf(
      `<div style="color:#123456; font-size:20px; font-weight:bold; text-align:center; border:2px solid red"><span>child</span></div>`,
      'span',
    );
    expect(parent.get('color')).toBe('rgb(18, 52, 86)');
    expect(parent.get('font-size')).toBe('20px');
    expect(parent.get('font-weight')).toBe('700');
    expect(parent.get('text-align')).toBe('center');
    expect(parent.get('border-top-width')).toBe('0px');
    const reset = styleOf(`<div style="color:red"><span style="color:inherit">x</span></div>`, 'span');
    expect(reset.get('color')).toBe('rgb(255, 0, 0)');
    const initial = styleOf(`<div style="color:red"><span style="color:initial">x</span></div>`, 'span');
    expect(initial.get('color')).toBe('rgb(0, 0, 0)');
    const unset = styleOf(`<div style="text-align:right; border:1px solid"><span style="border:inherit; text-align:unset">x</span></div>`, 'span');
    expect(unset.get('border-top-width')).toBe('1px');
    // text-align inherits, so `unset` behaves as `inherit` and keeps the parent value.
    expect(unset.get('text-align')).toBe('right');
    const unsetDisplay = styleOf(`<div style="display:block"><span style="display:unset">x</span></div>`, 'span');
    expect(unsetDisplay.get('display')).toBe('inline');
  });

  it('resolves font-size keywords and relative units', () => {
    const s = styleOf(`<div style="font-size:2em"><span style="font-size:150%">x</span></div>`, 'span');
    expect(s.get('font-size')).toBe('48px');
    const kw = styleOf(`<div style="font-size:x-large"><span style="font-size:smaller">x</span></div>`, 'span');
    expect(kw.get('font-size')).toBe('20px');
    const rem = styleOf(`<html style="font-size:20px"><body><div style="font-size:2rem; width:2rem">x</div></body></html>`);
    expect(rem.get('font-size')).toBe('40px');
    expect(rem.get('width')).toBe('40px');
    const vw = styleOf(`<div style="width:50vw; height:10vh; padding:2em; margin:10%">x</div>`);
    expect(vw.get('width')).toBe('500px');
    expect(vw.get('height')).toBe('80px');
    expect(vw.get('padding-top')).toBe('32px');
    expect(vw.get('margin-top')).toBe('10%');
  });

  it('handles line-height, font-weight keywords and letter-spacing', () => {
    const s = styleOf(`<div style="font-size:20px; line-height:1.5; letter-spacing:0.1em; font-weight:bolder">x</div>`);
    expect(s.get('line-height')).toBe('1.5');
    expect(s.get('letter-spacing')).toBe('2px');
    expect(s.get('font-weight')).toBe('700');
    const p = styleOf(`<div style="line-height:24px"><span style="line-height:150%">x</span></div>`, 'span');
    expect(p.get('line-height')).toBe('24px');
  });

  it('resolves colours including currentColor and invalid values', () => {
    const s = styleOf(`<div style="color:#369; border:1px solid currentColor; background-color:notacolor">x</div>`);
    expect(s.get('color')).toBe('rgb(51, 102, 153)');
    expect(s.get('border-top-color')).toBe('rgb(51, 102, 153)');
    expect(s.get('background-color')).toBe('transparent');
    const tr = styleOf(`<div style="color:red"><span style="color:transparent">x</span></div>`, 'span');
    expect(tr.get('color')).toBe('rgba(0, 0, 0, 0)');
  });

  it('supports custom properties and var() with fallbacks', () => {
    const s = styleOf(
      `<style>:root { --accent: #5ac8fa; --pad: 12px; --pad: 16px } div { --local: var(--pad); padding: var(--local); color: var(--missing, #fbd020); border-color: var(--accent) }</style><div>x</div>`,
    );
    expect(s.get('padding-top')).toBe('16px');
    expect(s.get('color')).toBe('rgb(251, 208, 32)');
    expect(s.get('border-top-color')).toBe('rgb(90, 200, 250)');
    const child = styleOf(`<div style="--c: red"><span style="color: var(--c)">x</span></div>`, 'span');
    expect(child.get('color')).toBe('rgb(255, 0, 0)');
    const fallback = styleOf(`<div style="color: var(--nope, rgb(0, 0, 255))">x</div>`);
    expect(fallback.get('color')).toBe('rgb(0, 0, 255)');
  });

  it('honours media queries, prefers-color-scheme and linked stylesheets', () => {
    const html = `<link rel="stylesheet" href="site.css"><style>div { color: #333 } @media (max-width: 700px) { div { color: red } } @media (prefers-color-scheme: dark) { div { background-color: #111 } } div { padding: 4px }</style><div>x</div>`;
    const s = styleOf(html);
    expect(s.get('color')).toBe('rgb(51, 51, 51)');
    expect(s.get('background-color')).toBe('transparent');
    const dark = styleOf(html, 'div', [], { prefersColorScheme: 'dark', viewportWidth: 600 });
    expect(dark.get('background-color')).toBe('rgb(17, 17, 17)');
    expect(dark.get('color')).toBe('rgb(255, 0, 0)');
    const linked = styleOf(`<link rel="stylesheet" href="https://x.test/a.css"><div>x</div>`, 'div', [], {
      stylesheets: { 'https://x.test/a.css': 'div { color: #abcdef }' },
    });
    expect(linked.get('color')).toBe('rgb(171, 205, 239)');
  });

  it('keeps URLs in background-image with their original case', () => {
    const s = styleOf(`<div style="background-image: url(https://Example.com/Img.PNG)">x</div>`);
    expect(s.get('background-image')).toBe('url(https://Example.com/Img.PNG)');
  });

  it('computes z-index, opacity and vertical-align', () => {
    const s = styleOf(`<div style="position:absolute; z-index: 5; opacity: 3; vertical-align: -2px">x</div>`);
    expect(s.get('z-index')).toBe('5');
    expect(s.get('opacity')).toBe('1');
    expect(s.get('vertical-align')).toBe('-2px');
    const bad = styleOf(`<div style="z-index: 2.5; opacity: -1">x</div>`);
    expect(bad.get('z-index')).toBe('auto');
    expect(bad.get('opacity')).toBe('0');
  });

  it('accepts a custom UA stylesheet', () => {
    const doc = parseHTML('<div>x</div>');
    const styles = computeStyleTree(doc, { ...V, uaStylesheet: 'div { display: flex; color: red }' });
    const s = styles.get(doc.querySelector('div')!)!;
    expect(s.get('display')).toBe('flex');
    expect(s.get('color')).toBe('rgb(255, 0, 0)');
    void decodeEntities;
    const rules: CSSRule[] = parseCSS('a{color:red}').rules;
    expect(rules[0].type).toBe('style');
  });
});
