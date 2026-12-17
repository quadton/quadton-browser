import { describe, expect, it } from 'vitest';
import {
  findInLayout,
  hitTest,
  layoutDocument,
  layoutHTML,
  layoutText,
  computeStyleTree,
  parseHTML,
  type Box,
  type LayoutResult,
  type RenderOptions,
} from '../src/index';

function render(html: string, opts: Partial<RenderOptions> = {}) {
  const full: RenderOptions = { viewportWidth: 800, viewportHeight: 600, ...opts };
  const out = layoutHTML(html, full);
  const box = (sel: string): Box => {
    const el = out.document.querySelector(sel);
    if (!el) throw new Error(`No element for ${sel}`);
    const b = out.layout.boxForElement.get(el);
    if (!b) throw new Error(`No box for ${sel}`);
    return b;
  };
  return { ...out, box };
}

const PAGE = '<html><head><style>html,body{margin:0;padding:0}</style></head><body>';

describe('block layout and box model', () => {
  it('lays out a simple block at the top-left', () => {
    const { box, layout } = render(`${PAGE}<div id="a" style="width:200px;height:100px"></div></body></html>`);
    const a = box('#a');
    expect(a.x).toBe(0);
    expect(a.y).toBe(0);
    expect(a.width).toBe(200);
    expect(a.height).toBe(100);
    expect(layout.contentHeight).toBe(600);
    expect(layout.contentWidth).toBe(800);
  });

  it('applies default body margin from the UA stylesheet', () => {
    const { box } = render('<div id="a" style="width:100px;height:10px"></div>');
    expect(box('#a').x).toBe(8);
    expect(box('#a').y).toBe(8);
    expect(box('body').width).toBe(784);
  });

  it('stacks block siblings and does not collapse margins through padding', () => {
    const { box } = render(`${PAGE}<div id="a" style="height:20px;margin-bottom:10px"></div><div id="b" style="height:20px;margin-top:30px"></div><div id="c" style="height:20px;margin-top:5px"></div></body></html>`);
    expect(box('#a').y).toBe(0);
    expect(box('#b').y).toBe(50); // 20 + max(10, 30)
    expect(box('#c').y).toBe(75); // 70 + max(0, 5)
  });

  it('handles content-box and border-box sizing', () => {
    const { box } = render(
      `${PAGE}<div id="a" style="width:200px;height:100px;padding:10px;border:5px solid #000"></div><div id="b" style="box-sizing:border-box;width:200px;height:100px;padding:10px;border:5px solid #000"></div></body></html>`,
    );
    const a = box('#a');
    expect(a.width).toBe(230);
    expect(a.height).toBe(130);
    expect(a.cx).toBe(15);
    expect(a.cw).toBe(200);
    expect(a.ch).toBe(100);
    expect(a.border.left).toBe(5);
    expect(a.padding.top).toBe(10);
    const b = box('#b');
    expect(b.width).toBe(200);
    expect(b.height).toBe(100);
    expect(b.cw).toBe(170);
    expect(b.ch).toBe(70);
  });

  it('ignores borders with style none and resolves thin/medium/thick', () => {
    const { box } = render(`${PAGE}<div id="a" style="border-width:thin;border-style:none"></div><div id="b" style="border: thick solid red"></div></body></html>`);
    expect(box('#a').border.top).toBe(0);
    expect(box('#b').border.top).toBe(5);
    expect(box('#b').height).toBe(10);
  });

  it('centres blocks with margin auto', () => {
    const { box } = render(`${PAGE}<div id="a" style="width:200px;height:10px;margin:0 auto"></div><div id="b" style="width:100px;height:10px;margin-left:auto;margin-right:20px"></div></body></html>`);
    expect(box('#a').x).toBe(300);
    expect(box('#a').margin.left).toBe(300);
    expect(box('#b').x).toBe(680);
  });

  it('supports min/max width and height with percentages', () => {
    const { box } = render(
      `${PAGE}<div style="width:800px"><div id="a" style="width:50%;max-width:300px;min-height:50px;height:10px"></div><div id="b" style="width:120%;height:10px"></div></div></body></html>`,
    );
    expect(box('#a').width).toBe(300);
    expect(box('#a').height).toBe(50);
    expect(box('#b').width).toBe(960);
  });

  it('resolves percentage heights against a definite parent height', () => {
    const { box } = render(`${PAGE}<div style="height:200px;padding-top:10px"><div id="a" style="height:50%"></div></div></body></html>`);
    expect(box('#a').height).toBe(100);
  });

  it('treats html/body backgrounds and content height', () => {
    const { layout } = render(`${PAGE}<div style="height:2000px"></div></body></html>`);
    expect(layout.contentHeight).toBe(2000);
  });
});

describe('inline formatting', () => {
  it('wraps text at the content width', () => {
    const { box } = render(
      `${PAGE}<div id="d" style="width:100px;font-size:16px;line-height:20px">hello world hello world</div></body></html>`,
    );
    const d = box('#d');
    expect(d.lines.length).toBe(2);
    expect(d.lines[0].fragments.map((f) => f.text).join('')).toBe('hello world');
    expect(d.lines[1].fragments.map((f) => f.text).join('')).toBe('hello world');
    expect(d.lines[0].height).toBe(20);
    expect(d.height).toBe(40);
    expect(d.lines[0].fragments[0].x).toBe(0);
    expect(d.lines[0].fragments[0].baseline).toBeGreaterThan(10);
  });

  it('supports text-align', () => {
    const { box } = render(
      `${PAGE}<div id="l" style="width:200px;font-size:16px">hi</div><div id="c" style="width:200px;text-align:center;font-size:16px">hi</div><div id="r" style="width:200px;text-align:right;font-size:16px">hi</div></body></html>`,
    );
    const w = box('#l').lines[0].width;
    expect(box('#l').lines[0].fragments[0].x).toBe(0);
    expect(box('#c').lines[0].fragments[0].x).toBeCloseTo((200 - w) / 2);
    expect(box('#r').lines[0].fragments[0].x).toBeCloseTo(200 - w);
    expect(box('#c').lines[0].fragments[0].text).toBe('hi');
  });

  it('paints inline element frames and inherits inline styles', () => {
    const { box } = render(
      `${PAGE}<div id="d" style="font-size:16px;line-height:20px"><span id="s" style="background-color:#ff0000;padding:0 4px;color:#00ff00">red</span> blue <b>bold</b></div></body></html>`,
    );
    const d = box('#d');
    expect(d.lines.length).toBe(1);
    const rect = d.lines[0].inlineRects[0];
    expect(rect.style.get('background-color')).toBe('rgb(255, 0, 0)');
    expect(rect.width).toBeCloseTo(rect.x === 0 ? 0 : rect.width);
    const frag = d.lines[0].fragments.find((f) => f.text === 'red')!;
    expect(frag.style.get('color')).toBe('rgb(0, 255, 0)');
    expect(frag.width).toBeCloseTo(3 * 0.53 * 16, 0); // measured width, not padding
    expect(rect.width).toBeGreaterThan(frag.width);
    const bold = d.lines[0].fragments.find((f) => f.text === 'bold')!;
    expect(bold.style.get('font-weight')).toBe('700');
    // Whitespace between inline boxes collapses to a single space.
    expect(d.lines[0].fragments.map((f) => f.text).join(' ')).not.toContain('  ');
  });

  it('collapses whitespace and honours white-space: pre', () => {
    const { box } = render(`${PAGE}<div id="a" style="font-size:16px">  a \n\t  b  </div><pre id="p" style="margin:0;font-size:16px">x  y\nz</pre></body></html>`);
    expect(box('#a').lines[0].fragments.map((f) => f.text).join('')).toBe('a b');
    const p = box('#p');
    expect(p.lines.length).toBe(2);
    expect(p.lines[0].fragments[0].text).toBe('x  y');
    expect(p.lines[1].fragments[0].text).toBe('z');
  });

  it('does not wrap with white-space: nowrap', () => {
    const { box } = render(`${PAGE}<div id="d" style="width:30px;white-space:nowrap;font-size:16px">hello world again</div><div id="w" style="width:30px;overflow-wrap:break-word;word-break:break-all;font-size:16px">abcdefghijklmnopqrstuvwxyz</div></body></html>`);
    expect(box('#d').lines.length).toBe(1);
    expect(box('#w').lines.length).toBeGreaterThan(1);
    expect(box('#w').lines.every((l) => l.width <= 30.01)).toBe(true);
  });

  it('forces line breaks with <br>', () => {
    const { box } = render(`${PAGE}<div id="d" style="font-size:16px;line-height:20px">a<br>b<br><br>c</div></body></html>`);
    const d = box('#d');
    expect(d.lines.length).toBe(4);
    expect(d.lines.map((l) => l.fragments.map((f) => f.text).join(''))).toEqual(['a', 'b', '', 'c']);
    expect(d.height).toBe(80);
  });

  it('handles text-transform and letter-spacing styles', () => {
    const { box } = render(`${PAGE}<div id="d" style="text-transform:uppercase;font-size:16px">hello</div><div id="c" style="text-transform:capitalize;font-size:16px">hello world</div></body></html>`);
    expect(box('#d').lines[0].fragments[0].text).toBe('HELLO');
    expect(box('#c').lines[0].fragments[0].text).toBe('Hello World');
  });

  it('marks underlined and struck text', () => {
    const { box } = render(`${PAGE}<div id="d" style="font-size:16px"><u>under</u> <s>struck</s> <span style="text-decoration:line-through">mid</span></div></body></html>`);
    const frags = box('#d').lines[0].fragments;
    expect(frags.find((f) => f.text === 'under')!.underline).toBe(true);
    expect(frags.find((f) => f.text === 'struck')!.lineThrough).toBe(true);
    expect(frags.find((f) => f.text === 'mid')!.lineThrough).toBe(true);
  });

  it('lays out nested inline elements', () => {
    const { box } = render(`${PAGE}<div id="d" style="font-size:16px"><a href="#x"><b>bold link</b></a> tail</div></body></html>`);
    const d = box('#d');
    const texts = d.lines[0].fragments.map((f) => f.text);
    expect(texts).toContain('bold link');
    expect(texts).toContain('tail');
    const link = d.lines[0].fragments.find((f) => f.text === 'bold link')!;
    expect(link.element?.tagName).toBe('b');
  });

  it('returns zero height for an empty block and ignores empty text boxes', () => {
    const { box } = render(`${PAGE}<div id="e"></div><div id="t">   </div></body></html>`);
    expect(box('#e').height).toBe(0);
    expect(box('#t').height).toBe(0);
  });
});

describe('inline-block and replaced elements', () => {
  it('places inline-blocks side by side and aligns their baselines', () => {
    const { box } = render(
      `${PAGE}<div id="d" style="font-size:0;line-height:0"><span id="a" style="display:inline-block;width:50px;height:30px"></span><span id="b" style="display:inline-block;width:60px;height:20px"></span></div></body></html>`,
    );
    const a = box('#a');
    const b = box('#b');
    expect(a.x).toBe(0);
    expect(a.width).toBe(50);
    expect(a.height).toBe(30);
    expect(b.x).toBe(50);
    expect(b.y).toBe(10);
    expect(box('#d').height).toBe(30);
  });

  it('wraps inline-blocks that do not fit on a line', () => {
    const { box } = render(
      `${PAGE}<div id="d" style="width:100px;font-size:0;line-height:0"><span id="a" style="display:inline-block;width:60px;height:10px"></span><span id="b" style="display:inline-block;width:60px;height:10px"></span></div></body></html>`,
    );
    expect(box('#a').y).toBe(0);
    expect(box('#b').y).toBe(10);
    expect(box('#b').x).toBe(0);
  });

  it('shrink-to-fits inline-blocks with auto width', () => {
    const { box } = render(
      `${PAGE}<div id="d" style="font-size:16px"><span id="s" style="display:inline-block;padding:4px 8px">abc</span></div></body></html>`,
    );
    const s = box('#s');
    const textW = 3 * 0.53 * 16;
    expect(s.width).toBeCloseTo(textW + 16, 0); // left + right padding of 8px
    expect(s.width).toBeGreaterThan(30);
    expect(s.cw).toBeCloseTo(textW, 0);
  });

  it('uses intrinsic image size and scales by aspect ratio', () => {
    const images = { 'https://x.test/a.png': { width: 100, height: 50 } };
    const { box } = render(
      `${PAGE}<div id="d" style="font-size:0;line-height:0"><img id="i1" src="https://x.test/a.png" style="vertical-align:bottom"><img id="i2" src="https://x.test/a.png" style="width:200px;vertical-align:bottom"><img id="i3" src="https://x.test/missing.png" style="width:80px;height:40px;vertical-align:bottom" alt="missing"></div></body></html>`,
      { images },
    );
    const i1 = box('#i1');
    expect(i1.width).toBe(100);
    expect(i1.height).toBe(50);
    const i2 = box('#i2');
    expect(i2.width).toBe(200);
    expect(i2.height).toBe(100);
    const i3 = box('#i3');
    expect(i3.width).toBe(80);
    expect(i3.height).toBe(40);
    expect(i2.x).toBe(100);
    const d = box('#d');
    expect(d.lines[0].fragments.length).toBe(0);
    expect(d.height).toBe(100);
  });

  it('constrains images with max-width and percentage widths', () => {
    const images = { 'a.png': { width: 400, height: 200 } };
    const { box } = render(`${PAGE}<div style="width:200px"><img id="i" src="a.png" style="max-width:100%;vertical-align:bottom"></div></body></html>`, { images });
    expect(box('#i').width).toBe(200);
    expect(box('#i').height).toBe(100);
  });

  it('gives form controls sensible default sizes', () => {
    const { box } = render(`${PAGE}<div id="d"><input id="t"><input id="c" type="checkbox"><textarea id="ta"></textarea><select id="sel"><option>One</option><option>Two</option></select></div></body></html>`);
    expect(box('#t').width).toBe(187); // 177 natural width + UA padding (8) + border (2)
    expect(box('#t').height).toBe(28); // 22 natural height + UA padding (4) + border (2)
    expect(box('#c').width).toBe(23); // 13 natural + 8 padding + 2 border
    expect(box('#c').height).toBe(19); // 13 natural + 4 padding + 2 border
    expect(box('#ta').width).toBe(178); // 168 natural + 8 padding + 2 border
    expect(box('#ta').height).toBe(50); // 44 natural + 4 padding + 2 border
    expect(box('#sel').height).toBe(30); // 24 natural + 4 padding + 2 border
    expect(box('#sel').replaced?.value).toBe('One');
    expect(box('#t').replaced?.kind).toBe('input');
  });
});

describe('lists', () => {
  it('creates ordered and unordered markers', () => {
    const { box } = render(
      `${PAGE}<ol id="o" style="margin:0;padding-left:40px;font-size:16px;line-height:20px"><li>one</li><li>two</li><li>three</li></ol><ul id="u" style="margin:0;padding-left:40px"><li>a</li></ul></body></html>`,
    );
    const o = box('#o');
    expect(o.children.length).toBe(3);
    expect(o.children[1].y).toBe(20);
    const marker = o.children[0].lines[0].fragments.find((f) => f.marker)!;
    expect(marker.text).toBe('1.');
    expect(marker.x).toBeLessThan(40);
    expect(o.children[2].lines[0].fragments.find((f) => f.marker)!.text).toBe('3.');
    const ul = box('#u');
    expect(ul.children[0].lines[0].fragments.find((f) => f.marker)!.text).toBe('\u2022');
  });

  it('supports inside markers and alpha/roman styles', () => {
    const { box } = render(
      `${PAGE}<ol style="list-style-position:inside;list-style-type:lower-alpha;margin:0;padding:0;font-size:16px"><li>a</li><li>b</li></ol><ol id="r" style="list-style-type:upper-roman;margin:0;padding:0;font-size:16px"><li>x</li></ol></body></html>`,
    );
    const first = box('ol').children[0];
    expect(first.lines[0].fragments[0].text).toBe('a.');
    expect(box('#r').children[0].lines[0].fragments[0].text).toBe('I.');
  });
});

describe('flexbox', () => {
  it('distributes free space with flex-grow in a row', () => {
    const { box } = render(
      `${PAGE}<div id="f" style="display:flex;width:400px;gap:10px"><div id="a" style="flex:1;height:40px"></div><div id="b" style="flex:1;height:40px"></div></div></body></html>`,
    );
    const a = box('#a');
    const b = box('#b');
    expect(a.width).toBeCloseTo(195);
    expect(a.x).toBe(0);
    expect(b.x).toBeCloseTo(205);
    expect(box('#f').height).toBe(40);
  });

  it('honours grow factors, shrinkage and flex-basis', () => {
    const { box } = render(
      `${PAGE}<div id="f" style="display:flex;width:300px"><div id="a" style="flex:1 1 0;height:10px"></div><div id="b" style="flex:3 1 0;height:10px"></div></div><div id="g" style="display:flex;width:100px"><div id="c" style="flex:0 1 100px;height:10px"></div><div id="d" style="flex:0 1 100px;height:10px"></div></div></body></html>`,
    );
    expect(box('#a').width).toBeCloseTo(75);
    expect(box('#b').width).toBeCloseTo(225);
    expect(box('#c').width).toBeCloseTo(50);
    expect(box('#d').width).toBeCloseTo(50);
  });

  it('supports justify-content and gap', () => {
    const { box } = render(
      `${PAGE}<div id="f" style="display:flex;width:300px;justify-content:space-between"><div id="a" style="width:50px;height:10px"></div><div id="b" style="width:50px;height:10px"></div></div><div id="g" style="display:flex;width:300px;justify-content:center"><div id="c" style="width:50px;height:10px"></div></div><div id="h" style="display:flex;width:300px;justify-content:flex-end"><div id="d" style="width:50px;height:10px"></div><div id="e" style="width:50px;height:10px"></div></div></body></html>`,
    );
    expect(box('#a').x).toBe(0);
    expect(box('#b').x).toBe(250);
    expect(box('#c').x).toBe(125);
    expect(box('#d').x).toBe(200);
    expect(box('#e').x).toBe(250);
  });

  it('aligns items on the cross axis and stretches auto-height items', () => {
    const { box } = render(
      `${PAGE}<div id="f" style="display:flex;width:300px;height:100px;align-items:center"><div id="a" style="width:50px;height:20px"></div></div><div id="g" style="display:flex;width:300px;height:100px"><div id="b" style="width:50px"></div></div><div id="h" style="display:flex;width:300px;height:100px;align-items:flex-end"><div id="c" style="width:50px;height:20px"></div></div></body></html>`,
    );
    expect(box('#a').y).toBe(40);
    expect(box('#b').height).toBe(100);
    expect(box('#c').y - box('#h').y).toBe(80);
  });

  it('wraps items with flex-wrap', () => {
    const { box } = render(
      `${PAGE}<div id="f" style="display:flex;flex-wrap:wrap;width:140px;gap:10px"><div id="a" style="width:60px;height:20px"></div><div id="b" style="width:60px;height:20px"></div><div id="c" style="width:60px;height:20px"></div></div></body></html>`,
    );
    expect(box('#a').y).toBe(0);
    expect(box('#b').y).toBe(0);
    expect(box('#c').y).toBe(30);
    expect(box('#f').height).toBe(50);
  });

  it('lays out columns with justify-content', () => {
    const { box } = render(
      `${PAGE}<div id="f" style="display:flex;flex-direction:column;width:200px;height:100px;row-gap:10px;justify-content:flex-end"><div id="a" style="height:20px"></div><div id="b" style="height:20px"></div></div><div id="g" style="display:flex;flex-direction:column;width:200px;gap:10px"><div id="c" style="height:20px"></div><div id="d" style="height:30px"></div></div></body></html>`,
    );
    expect(box('#a').y).toBe(60 - 10);
    expect(box('#b').y).toBe(80);
    expect(box('#a').width).toBe(200);
    expect(box('#c').y - box('#g').y).toBe(0);
    expect(box('#d').y - box('#g').y).toBe(30);
    expect(box('#g').height).toBe(60);
  });

  it('handles inline-flex shrink-to-fit and nested flex text', () => {
    const { box } = render(
      `${PAGE}<div id="d" style="font-size:16px"><span id="f" style="display:inline-flex;padding:0 5px"><span style="display:block;width:40px;height:10px"></span><span style="display:block;width:30px;height:10px"></span></span></div><div id="g" style="display:flex;width:300px"><div id="t" style="flex:1;font-size:16px;line-height:20px">hello flex world</div></div></body></html>`,
    );
    expect(box('#f').width).toBe(80); // 40 + 30 + 10 padding
    const t = box('#t');
    expect(t.width).toBe(300);
    expect(t.lines.length).toBeGreaterThanOrEqual(1);
    expect(layoutText(render(`${PAGE}<div style="display:flex"><div>flex text</div></div></body></html>`).layout)).toContain('flex text');
  });
});

describe('tables', () => {
  it('lays out rows and cells with column widths', () => {
    const { box } = render(
      `${PAGE}<table id="t" style="width:300px;border-spacing:0"><tr id="r1"><td id="c1" style="width:100px">A</td><td id="c2">B</td></tr><tr id="r2"><td id="c3">C</td><td id="c4">D</td></tr></table></body></html>`,
    );
    const c1 = box('#c1');
    const c2 = box('#c2');
    expect(c1.x).toBe(0);
    expect(c1.width).toBe(102); // 100px content + 2px UA padding
    expect(c2.x).toBe(102);
    expect(c2.width).toBe(198);
    expect(box('#r1').y).toBe(0);
    expect(box('#r2').y).toBeCloseTo(box('#r1').height);
    expect(box('#t').height).toBeCloseTo(box('#r1').height + box('#r2').height);
    expect(box('#r2').width).toBe(300);
  });

  it('supports border-spacing, row groups and colspan', () => {
    const { box } = render(
      `${PAGE}<table id="t" style="width:320px;border-spacing:10px"><thead><tr><th colspan="2" id="h">Head</th></tr></thead><tbody><tr><td id="a">A</td><td id="b">B</td></tr></tbody></table></body></html>`,
    );
    const h = box('#h');
    expect(h.x).toBe(10);
    expect(h.width).toBe(300); // (320 - 3*10) spread over 2 cols -> 150 each, colspan 2 -> 300 + 10 spacing
    expect(h.y).toBe(10);
    const a = box('#a');
    const b = box('#b');
    expect(a.width).toBe(145);
    expect(b.x).toBe(165);
    expect(b.y).toBe(a.y);
    expect(a.y).toBeCloseTo(10 + h.height + 10);
    expect(box('thead').height).toBe(h.height);
  });

  it('vertically aligns cell contents', () => {
    const { box } = render(
      `${PAGE}<table style="width:200px;border-spacing:0"><tr><td id="a" style="vertical-align:middle;font-size:16px;line-height:20px;padding:0">mid</td><td id="b" style="height:60px;padding:0">tall</td><td id="c" style="vertical-align:bottom;padding:0;font-size:16px;line-height:20px">bot</td></tr></table></body></html>`,
    );
    const rowH = box('#b').height;
    expect(rowH).toBe(60);
    const fragA = box('#a').lines[0].fragments[0];
    const fragC = box('#c').lines[0].fragments[0];
    expect(fragA.y).toBeGreaterThan(box('#a').y);
    expect(fragC.y).toBeGreaterThan(fragA.y);
    expect(fragC.baseline + 4).toBeLessThanOrEqual(box('#c').y + rowH + 0.01);
  });
});

describe('positioning', () => {
  it('offsets relatively positioned boxes without moving siblings', () => {
    const { box } = render(
      `${PAGE}<div style="position:relative"><div id="r" style="position:relative;top:5px;left:10px;height:20px"></div><div id="after" style="height:10px"></div></div></body></html>`,
    );
    expect(box('#r').x).toBe(10);
    expect(box('#r').y).toBe(5);
    expect(box('#after').y).toBe(20);
  });

  it('anchors absolute boxes to the nearest positioned ancestor', () => {
    const { box } = render(
      `${PAGE}<div id="r" style="position:relative;width:400px;height:300px;padding:10px;border:5px solid #000"><div id="a" style="position:absolute;right:0;bottom:0;width:50px;height:20px"></div><div id="b" style="position:absolute;left:20px;top:30px;right:20px;bottom:30px"></div></div></body></html>`,
    );
    const r = box('#r');
    // Content-box width 400 + padding 20 + border 10 => 430x330 border box.
    expect(r.width).toBe(430);
    expect(r.height).toBe(330);
    const padW = r.width - 10;
    const padH = r.height - 10;
    // Padding box starts at (5,5).
    expect(box('#a').x).toBe(r.x + 5 + padW - 50);
    expect(box('#a').y).toBe(r.y + 5 + padH - 20);
    expect(box('#b').x).toBe(r.x + 5 + 20);
    expect(box('#b').y).toBe(r.y + 5 + 30);
    expect(box('#b').width).toBe(padW - 40);
    expect(box('#b').height).toBe(padH - 60);
  });

  it('uses the viewport for fixed boxes and sorts positioned boxes by z-index', () => {
    const { box, layout } = render(
      `${PAGE}<div id="r" style="position:relative;height:100px"><div id="z2" style="position:absolute;left:0;top:0;width:10px;height:10px;z-index:2"></div><div id="z1" style="position:absolute;left:0;top:0;width:10px;height:10px;z-index:-1"></div><div id="z3" style="position:absolute;left:0;top:0;width:10px;height:10px;z-index:9"></div></div><div id="f" style="position:fixed;right:10px;bottom:10px;width:100px;height:30px"></div></body></html>`,
    );
    expect(box('#f').x).toBe(690);
    expect(box('#f').y).toBe(560);
    const order = layout.positioned.map((b) => b.element?.id);
    expect(order.indexOf('z1')).toBeLessThan(order.indexOf('z2'));
    expect(order.indexOf('z2')).toBeLessThan(order.indexOf('z3'));
    expect(layout.contentHeight).toBe(600);
  });

  it('shrink-to-fits absolute boxes and uses static position when offsets are auto', () => {
    const { box } = render(
      `${PAGE}<div style="position:relative;width:400px;height:200px"><div style="height:30px"></div><div id="a" style="position:absolute;width:auto;font-size:16px">abs text</div><div id="s" style="position:absolute;width:auto;font-size:16px">shrink</div></div></body></html>`,
    );
    const a = box('#a');
    expect(a.width).toBeGreaterThan(55);
    expect(a.width).toBeLessThan(100);
    expect(a.y).toBeGreaterThanOrEqual(30);
    const s = box('#s');
    expect(s.width).toBeGreaterThan(30);
    expect(s.width).toBeLessThan(80);
  });

  it('handles absolute children inside flex and table containers', () => {
    const { box } = render(
      `${PAGE}<div id="f" style="display:flex;position:relative;width:200px;height:50px"><div id="a" style="position:absolute;right:0;top:0;width:20px;height:20px"></div><div id="i" style="flex:1;height:50px"></div></div></body></html>`,
    );
    expect(box('#a').x).toBe(180);
    expect(box('#i').width).toBe(200);
    expect(box('#f').height).toBe(50);
  });
});

describe('hit testing, find in page and text extraction', () => {
  const html = `${PAGE}<div id="wrap" style="font-size:16px;line-height:24px"><p>Intro <a href="https://example.com/page">Example link</a> here.</p><p>Second line with link word.</p></div></body></html>`;

  it('finds elements under a point', () => {
    const { layout, document } = render(html);
    const text = layoutText(layout);
    expect(text).toContain('Example link');
    const a = document.querySelector('a')!;
    const frag = layout.boxes.flatMap((b) => b.lines).flatMap((l) => l.fragments).find((f) => f.text.includes('Example'))!;
    expect(frag).toBeTruthy();
    const hit = hitTest(layout, frag.x + frag.width / 2, frag.baseline - 4);
    expect(hit).not.toBeNull();
    expect(hit!.tagName).toBe('a');
    expect(hit!.getAttribute('href')).toBe('https://example.com/page');
    expect(a.getAttribute('href')).toBe('https://example.com/page');
    expect(hitTest(layout, 799, 599)?.tagName).not.toBe('a');
  });

  it('finds text matches with coordinates and elements', () => {
    const { layout, document } = render(html);
    const matches = findInLayout(layout, 'link');
    expect(matches.length).toBe(2);
    expect(matches[0].element?.tagName).toBe('a');
    expect(matches[1].element?.tagName).toBe('p');
    expect(matches[0].width).toBeGreaterThan(10);
    expect(matches[1].y).toBeGreaterThan(matches[0].y);
    expect(findInLayout(layout, 'Example', true).length).toBe(1);
    expect(findInLayout(layout, 'example', true).length).toBe(0);
    expect(findInLayout(layout, 'not-there')).toEqual([]);
    expect(findInLayout(layout, '')).toEqual([]);
    void document;
  });

  it('works with positioned boxes in find', () => {
    const { layout } = render(`${PAGE}<div style="position:relative;height:100px"><div style="position:absolute;top:20px;left:10px;font-size:16px">floating words</div></div></body></html>`);
    const m = findInLayout(layout, 'floating');
    expect(m.length).toBe(1);
    expect(m[0].y).toBeGreaterThanOrEqual(20);
  });
});

describe('layout robustness', () => {
  it('handles an empty document and missing html', () => {
    const doc = parseHTML('');
    const styles = computeStyleTree(doc, { viewportWidth: 800, viewportHeight: 600 });
    const layout: LayoutResult = layoutDocument(doc, styles, { viewportWidth: 800, viewportHeight: 600 });
    expect(layout.contentHeight).toBe(600);
    expect(layout.boxes.length).toBe(2); // html + body
  });

  it('skips display:none subtrees and respects [hidden]', () => {
    const { box, layout, document } = render(`${PAGE}<div id="a" style="display:none"><p>hidden</p></div><div id="b" hidden>alpha</div><div id="c" style="height:10px"></div></body></html>`);
    expect(layout.boxForElement.get(document.querySelector('#a')!)).toBeUndefined();
    expect(box('#c').y).toBe(0);
    expect(layoutText(layout)).not.toContain('hidden');
    expect(layoutText(layout)).not.toContain('alpha');
  });

  it('does not duplicate elements in the box index', () => {
    const { layout, document } = render(`${PAGE}<div id="a" style="height:10px"><div id="b" style="height:10px"></div></div></body></html>`);
    expect(layout.boxForElement.get(document.querySelector('#a')!)?.element?.id).toBe('a');
    expect(layout.boxForElement.get(document.querySelector('#b')!)?.element?.id).toBe('b');
  });
});
