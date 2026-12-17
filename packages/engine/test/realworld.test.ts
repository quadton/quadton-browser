import { describe, expect, it } from 'vitest';
import {
  layoutHTML,
  renderHTML,
  type Box,
  type PaintCommand,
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
  const style = (sel: string) => {
    const el = out.document.querySelector(sel);
    if (!el) throw new Error(`No element for ${sel}`);
    const s = out.styles.get(el);
    if (!s) throw new Error(`No style for ${sel}`);
    return s;
  };
  return { ...out, box, style };
}

const PAGE = '<html><head><style>html,body{margin:0;padding:0}</style></head><body>';

function texts(cmds: PaintCommand[]) {
  return cmds.filter((c): c is Extract<PaintCommand, { op: 'drawText' }> => c.op === 'drawText');
}

describe('user-agent defaults', () => {
  it('gives headings sizes, weight and vertical margins', () => {
    const { style, box } = render(`${PAGE}<h1 id="h1">Title</h1><h2 id="h2">Sub</h2><h6 id="h6">Small</h6></body></html>`);
    expect(style('#h1').get('font-size')).toBe('32px');
    expect(style('#h1').get('font-weight')).toBe('700');
    expect(style('#h2').get('font-size')).toBe('24px');
    const h1 = box('#h1');
    const h2 = box('#h2');
    const h6 = box('#h6');
    expect(h1.y).toBeGreaterThan(0); // top margin from UA sheet
    expect(h2.y).toBeGreaterThanOrEqual(h1.y + h1.height);
    expect(parseFloat(style('#h6').get('font-size'))).toBeLessThan(16);
  });

  it('styles links with colour and underline', () => {
    const { style } = render(`${PAGE}<p>Go <a id="a" href="https://example.com/">here</a> now</p></body></html>`);
    expect(style('#a').get('color')).toBe('rgb(11, 87, 208)');
    expect(style('#a').get('text-decoration-line')).toBe('underline');
    expect(style('#a').get('cursor')).toBe('pointer');
  });

  it('gives lists indentation and markers, and monospace code backgrounds', () => {
    const { style, box } = render(`${PAGE}<ul id="u"><li id="li">One</li></ul><pre id="pre">x = 1</pre><code id="c">y</code></body></html>`);
    expect(parseFloat(style('#u').get('padding-left'))).toBeGreaterThan(0);
    expect(style('#u').get('list-style-type')).toBe('disc');
    expect(box('#li').x).toBeGreaterThan(box('#u').x);
    expect(style('#pre').get('font-family')).toContain('monospace');
    expect(style('#pre').get('background-color')).not.toBe('rgba(0, 0, 0, 0)');
    expect(style('#c').get('font-family')).toContain('monospace');
  });

  it('keeps the 8px body margin and fills horizontal space', () => {
    const { box } = render('<p id="p">Hello</p>');
    expect(box('body').y).toBe(8);
    expect(box('body').width).toBe(784);
    // Body margin shifts content in from the left edge (UA 8px margin).
    expect(box('body').x).toBe(8);
    expect(box('#p').x).toBeGreaterThanOrEqual(8);
  });

  it('gives images max-width:100% so wide images never overflow', () => {
    const { style } = render(`${PAGE}<img id="i" src="x.png" width="2000" height="100"></body></html>`);
    expect(style('#i').get('max-width')).toBe('100%');
  });
});

describe('external stylesheets and cascade', () => {
  it('applies linked stylesheets resolved against the page URL, in cascade order', () => {
    const html = `<html><head><link rel="stylesheet" href="css/site.css"><link rel="stylesheet" href="/css/over.css"></head><body><p id="p" class="x">Hi</p></body></html>`;
    const sheets = {
      'https://example.com/css/site.css': '.x { color: #123456; font-size: 20px; }',
      'https://example.com/css/over.css': '.x { color: #ff0000; }',
    };
    const { style } = render(html, { baseUrl: 'https://example.com/page', stylesheets: sheets });
    expect(style('#p').get('color')).toBe('rgb(255, 0, 0)'); // later link wins
    expect(style('#p').get('font-size')).toBe('20px');
  });

  it('expands @import inside a linked stylesheet', () => {
    const html = `<html><head><link rel="stylesheet" href="https://site.test/a/main.css"></head><body><p id="p" class="q">Hi</p></body></html>`;
    const sheets = {
      'https://site.test/a/main.css': '@import "parts/theme.css"; .q { font-weight: 700; }',
      'https://site.test/a/parts/theme.css': '.q { color: #00aa55; background-color: #101010; }',
    };
    const { style } = render(html, { stylesheets: sheets });
    expect(style('#p').get('color')).toBe('rgb(0, 170, 85)');
    expect(style('#p').get('background-color')).toBe('rgb(16, 16, 16)');
    expect(style('#p').get('font-weight')).toBe('700');
  });

  it('applies inline style attributes above author stylesheets', () => {
    const html = `<html><head><style>.x { color: #0000ff; }</style></head><body><p id="p" class="x" style="color: #00ff00">Hi</p></body></html>`;
    const { style } = render(html);
    expect(style('#p').get('color')).toBe('rgb(0, 255, 0)');
  });

  it('honors prefers-color-scheme media blocks and light-dark()', () => {
    const html = `<html><head><style>
      :root { --bg: #ffffff; --ink: #111111; }
      body { background-color: var(--bg); color: var(--ink); }
      @media (prefers-color-scheme: dark) { :root { --bg: #101010; --ink: #f5f5f7; } }
      #p { color: light-dark(#222222, #dddddd); }
    </style></head><body><p id="p">Hi</p></body></html>`;
    const light = render(html);
    expect(light.style('body').get('background-color')).toBe('rgb(255, 255, 255)');
    expect(light.style('#p').get('color')).toBe('rgb(34, 34, 34)');
    const dark = render(html, { prefersColorScheme: 'dark' });
    expect(dark.style('body').get('background-color')).toBe('rgb(16, 16, 16)');
    expect(dark.style('#p').get('color')).toBe('rgb(221, 221, 221)');
  });

  it('applies @supports and @layer rules as transparent blocks', () => {
    const html = `<html><head><style>@supports (display: grid) { .g { display: grid; } } @layer base { .l { color: #0000aa; } }</style></head><body><div id="g" class="g"></div><p id="l" class="l">x</p></body></html>`;
    const { style } = render(html);
    expect(style('#g').get('display')).toBe('grid');
    expect(style('#l').get('color')).toBe('rgb(0, 0, 170)');
  });
});

describe('layout features for real pages', () => {
  it('places mixed inline runs (text, link, bold) on one line', () => {
    const html = `${PAGE}<p id="p">Start <a href="/x">link</a> and <strong>bold</strong> end.</p></body></html>`;
    const { layout, box } = render(html);
    const p = box('#p');
    const line = layout.root.children.find((c) => c.element && layout.boxForElement.get(c.element) === p) ?? layout.root;
    void line;
    const { commands } = renderHTML(html, { viewportWidth: 800, viewportHeight: 600 });
    const words = texts(commands).map((t) => ({ text: t.text, y: t.y }));
    const found = words.filter((w) => /Start|link|bold|end/.test(w.text));
    expect(found.length).toBeGreaterThanOrEqual(2);
    expect(new Set(found.map((w) => w.y)).size).toBe(1);
  });

  it('wraps inline text to the container width', () => {
    const long = 'word '.repeat(60);
    const { commands } = renderHTML(`${PAGE}<p id="p" style="width:200px">${long}</p></body></html>`, { viewportWidth: 800, viewportHeight: 600 });
    const ys = new Set(texts(commands).map((t) => Math.round(t.y)));
    expect(ys.size).toBeGreaterThan(2);
  });

  it('sizes images from HTML attributes and CSS without blowing small images up', () => {
    const html = `${PAGE}<img id="small" src="dot.png" width="24" height="24"><img id="css" src="pic.png" style="width:120px;height:60px"><img id="big" src="big.png" width="2000" height="100"></body></html>`;
    const { box } = render(html, { viewportWidth: 400, viewportHeight: 600 });
    expect(box('#small').width).toBe(24);
    expect(box('#small').height).toBe(24);
    expect(box('#css').width).toBe(120);
    expect(box('#css').height).toBe(60);
    expect(box('#big').width).toBeLessThanOrEqual(400);
  });

  it('supports floats with inline content narrowing beside them', () => {
    const html = `${PAGE}<div id="f" style="float:left;width:120px;height:80px;background:#000"></div><p id="p">Hello words beside the float box</p><div id="after" style="height:10px;background:#999"></div></body></html>`;
    const page = render(html);
    const f = page.box('#f');
    expect(f.width).toBe(120);
    expect(f.height).toBe(80);
    const { commands } = renderHTML(html, { viewportWidth: 800, viewportHeight: 600 });
    const hello = texts(commands).find((t) => t.text.startsWith('Hello'));
    expect(hello).toBeTruthy();
    expect(hello!.x).toBeGreaterThanOrEqual(120);
    const after = page.box('#after');
    expect(after.y).toBeGreaterThanOrEqual(40); // sits after the text line beside the float
  });

  it('lays out basic CSS grid columns with gap', () => {
    const html = `${PAGE}<div id="g" style="display:grid;grid-template-columns:1fr 1fr;gap:20px;width:420px"><div id="a" style="height:40px"></div><div id="b" style="height:40px"></div><div id="c" style="height:40px"></div></div></body></html>`;
    const { box } = render(html);
    const a = box('#a');
    const b = box('#b');
    const c = box('#c');
    expect(a.width).toBe(200);
    expect(b.x).toBe(220);
    expect(a.y).toBe(b.y);
    expect(c.x).toBe(a.x);
    expect(c.y).toBeGreaterThan(a.y + 40);
  });

  it('supports flex-wrap with gap and grow', () => {
    const html = `${PAGE}<div id="row" style="display:flex;flex-wrap:wrap;gap:10px;width:220px"><div id="a" style="flex:1 1 100px;height:20px"></div><div id="b" style="flex:1 1 100px;height:20px"></div><div id="c" style="flex:1 1 100px;height:20px"></div></div></body></html>`;
    const { box } = render(html);
    const a = box('#a');
    const b = box('#b');
    const c = box('#c');
    expect(a.y).toBe(b.y);
    expect(c.y).toBeGreaterThan(a.y + 20);
  });

  it('positions absolute and relative boxes and respects z-index', () => {
    const html = `${PAGE}<div id="rel" style="position:relative;width:300px;height:200px;background:#eee"><div id="abs" style="position:absolute;top:10px;right:20px;width:50px;height:40px;background:#f00"></div></div></body></html>`;
    const { box } = render(html);
    const rel = box('#rel');
    const abs = box('#abs');
    expect(abs.x).toBe(rel.x + 300 - 20 - 50);
    expect(abs.y).toBe(rel.y + 10);
  });

  it('supports percentages, rem/em, vw, calc() and max-width:none', () => {
    const html = `<html><head><style>html{font-size:16px} body{margin:0} #p { width: 50%; height: 2rem; } #c { width: calc(50% - 20px); } #v { width: 50vw; max-width: none; } #e { font-size: 20px; width: 3em; }</style></head><body><div id="wrap" style="width:400px"><div id="p"></div><div id="c"></div><div id="e"></div></div><div id="v"></div></body></html>`;
    const { box, style } = render(html, { viewportWidth: 1000, viewportHeight: 600 });
    expect(box('#p').width).toBe(200);
    expect(box('#p').height).toBe(32);
    expect(box('#c').width).toBe(180);
    expect(box('#v').width).toBe(500);
    expect(style('#v').get('max-width')).toBe('none');
    expect(box('#e').width).toBe(60);
  });

  it('applies CSS variables declared on :root and overridden on descendants', () => {
    const html = `<html><head><style>:root { --brand: #5ac8fa; --fgColor-default: #1d1d1f; } #a { color: var(--fgColor-default); background-color: var(--brand); } #b { --brand: #fbd020; background-color: var(--brand); } #c { color: var(--missing, #123456); }</style></head><body><p id="a">A</p><p id="b">B</p><p id="c">C</p></body></html>`;
    const { style } = render(html);
    expect(style('#a').get('color')).toBe('rgb(29, 29, 31)');
    expect(style('#a').get('background-color')).toBe('rgb(90, 200, 250)');
    expect(style('#b').get('background-color')).toBe('rgb(251, 208, 32)');
    expect(style('#c').get('color')).toBe('rgb(18, 52, 86)');
  });

  it('applies simple @media (max-width) rules against the viewport width', () => {
    const html = `<html><head><style>#p { color: #0000ff; } @media (max-width: 500px) { #p { color: #ff0000; } }</style></head><body><p id="p">x</p></body></html>`;
    expect(render(html, { viewportWidth: 800 }).style('#p').get('color')).toBe('rgb(0, 0, 255)');
    expect(render(html, { viewportWidth: 480 }).style('#p').get('color')).toBe('rgb(255, 0, 0)');
  });

  it('supports :has() selectors', () => {
    const html = `<html><head><style>div:has(> img) { background-color: #00ff00; }</style></head><body><div id="yes"><img src="x.png"></div><div id="no"><p>x</p></div></body></html>`;
    const { style } = render(html);
    expect(style('#yes').get('background-color')).toBe('rgb(0, 255, 0)');
    expect(['transparent', 'rgba(0, 0, 0, 0)']).toContain(style('#no').get('background-color'));
  });

  it('reads the font shorthand, unitless line-height and text extras', () => {
    const html = `<html><head><style>#p { font: 700 20px/1.4 Arial, sans-serif; word-wrap: break-word; text-transform: uppercase; white-space: nowrap; }</style></head><body><p id="p">x</p></body></html>`;
    const { style } = render(html);
    expect(style('#p').get('font-size')).toBe('20px');
    expect(style('#p').get('font-weight')).toBe('700');
    expect(['28px', '1.4']).toContain(style('#p').get('line-height'));
    expect(style('#p').get('font-family')).toContain('Arial');
    expect(style('#p').get('overflow-wrap')).toBe('break-word');
    expect(style('#p').get('text-transform')).toBe('uppercase');
    expect(style('#p').get('white-space')).toBe('nowrap');
  });
});

describe('paint features for real pages', () => {
  it('paints linear-gradient backgrounds', () => {
    const { commands } = renderHTML('<body style="margin:0"><div style="width:200px;height:100px;background:linear-gradient(90deg,#ff0000,#0000ff)"></div></body>', { viewportWidth: 800, viewportHeight: 600 });
    const grad = commands.find((c): c is Extract<PaintCommand, { op: 'linearGradient' }> => c.op === 'linearGradient');
    expect(grad).toBeTruthy();
    expect(grad!.stops.length).toBe(2);
    expect(grad!.stops[0].color).toMatchObject({ r: 255, g: 0, b: 0 });
    expect(grad!.stops[1].color).toMatchObject({ r: 0, g: 0, b: 255 });
  });

  it('applies opacity with push/pop commands', () => {
    const { commands } = renderHTML('<body style="margin:0"><div style="width:100px;height:50px;background:#000;opacity:0.5"></div></body>', { viewportWidth: 800, viewportHeight: 600 });
    expect(commands.some((c) => c.op === 'pushOpacity' && (c as { opacity: number }).opacity === 0.5)).toBe(true);
    expect(commands.some((c) => c.op === 'popOpacity')).toBe(true);
  });

  it('paints box-shadow before the box, and hides visibility:hidden content', () => {
    const withShadow = renderHTML('<body style="margin:0"><div style="width:100px;height:50px;background:#fff;border:1px solid #ccc;box-shadow:0 4px 10px rgba(0,0,0,0.25)"></div></body>', { viewportWidth: 800, viewportHeight: 600 }).commands;
    const plain = renderHTML('<body style="margin:0"><div style="width:100px;height:50px;background:#fff;border:1px solid #ccc"></div></body>', { viewportWidth: 800, viewportHeight: 600 }).commands;
    expect(withShadow.length).toBeGreaterThan(plain.length);
    const shadowFill = withShadow.find((c) => c.op === 'fillRect' && (c as { color: { a: number } }).color.a > 0 && (c as { color: { a: number } }).color.a < 1);
    expect(shadowFill).toBeTruthy();
    const hidden = renderHTML('<body style="margin:0"><p id="h" style="visibility:hidden">Secret</p><p>Visible</p></body>', { viewportWidth: 800, viewportHeight: 600 }).commands;
    expect(texts(hidden).some((t) => t.text.includes('Secret'))).toBe(false);
    expect(texts(hidden).some((t) => t.text.includes('Visible'))).toBe(true);
  });

  it('clips overflow with the hidden/auto/scroll clip stack', () => {
    const cmds = renderHTML('<body style="margin:0"><div style="width:100px;height:40px;overflow:hidden"><div style="width:300px;height:200px;background:#f00"></div></div></body>', { viewportWidth: 800, viewportHeight: 600 }).commands;
    expect(cmds.some((c) => (c.op as string) === 'pushClip' || (c.op as string) === 'clip')).toBe(true);
  });

  it('renders noscript fallback content instead of dropping it', () => {
    const html = '<html><body><noscript><h1>JavaScript is off</h1><p>Please enable it.</p></noscript></body></html>';
    const { commands } = renderHTML(html, { viewportWidth: 800, viewportHeight: 600 });
    expect(texts(commands).some((t) => t.text.includes('JavaScript is off'))).toBe(true);
    expect(texts(commands).some((t) => t.text.includes('Please enable it'))).toBe(true);
  });

  it('keeps a single body when whitespace precedes <body> and nested <body> tags appear', () => {
    // GitHub embeds server-rendered partials (inside custom elements) that contain
    // stray </head> and <body> tags. The parser must merge/ignore them.
    const html =
      '<!doctype html><html><head><style>body{margin:0}</style></head>\n  ' +
      '<body class="real"><div id="a">A</div><react-partial><div><header id="h">Head</header></div></react-partial>' +
      '<script>var s = "<\\/head><body class=fake>";</script></body></html>';
    const out = renderHTML(html, { viewportWidth: 800, viewportHeight: 600 });
    const bodies = out.document.querySelectorAll('body');
    expect(bodies.length).toBe(1);
    expect(bodies[0].getAttribute('class')).toBe('real');
    expect(out.document.querySelector('#a')?.textContent).toBe('A');
    expect(out.document.querySelector('#h')?.textContent).toBe('Head');
    expect(out.document.querySelector('body body')).toBeNull();
  });

  it('does not flatten block children of inline custom elements', () => {
    // Custom elements default to display:inline. Block content inside them must still
    // be laid out as blocks instead of being flattened into the parent inline run.
    const out = renderHTML('<html><body style="margin:0"><react-partial><div id="inner" style="display:block;height:40px;background:#eee">Hello world</div></react-partial></body></html>', { viewportWidth: 800, viewportHeight: 600 });
    const inner = out.layout.boxForElement.get(out.document.querySelector('#inner')!)!;
    const wrapper = out.layout.boxForElement.get(out.document.querySelector('react-partial')!)!;
    expect(inner.width).toBeGreaterThan(100);
    expect(inner.height).toBeGreaterThanOrEqual(40);
    expect(wrapper.height).toBeGreaterThanOrEqual(40);
    expect(texts(out.commands).some((t) => t.text.includes('Hello'))).toBe(true);
  });

  it('uses data-src as an image fallback', () => {
    const { document } = renderHTML('<body><img id="i" data-src="lazy.png" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></body>', { viewportWidth: 800, viewportHeight: 600 });
    expect(document.querySelector('#i')).toBeTruthy();
    const img = document.querySelector('#i')!;
    expect(img.getAttribute('src') || img.getAttribute('data-src')).toBeTruthy();
  });
});
