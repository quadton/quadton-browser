import { describe, expect, it } from 'vitest';
import {
  buildReaderPage,
  collectResourceRequests,
  countCommands,
  extractReader,
  paintLayout,
  parseHTML,
  RenderSession,
  renderHTML,
  renderToCommands,
  type PaintCommand,
  type RenderOptions,
} from '../src/index';

const V: RenderOptions = { viewportWidth: 800, viewportHeight: 600 };

function fills(cmds: PaintCommand[]) {
  return cmds.filter((c): c is Extract<PaintCommand, { op: 'fillRect' }> => c.op === 'fillRect');
}
function texts(cmds: PaintCommand[]) {
  return cmds.filter((c): c is Extract<PaintCommand, { op: 'drawText' }> => c.op === 'drawText');
}

describe('paint commands', () => {
  it('paints the viewport background from html/body, and white by default', () => {
    const plain = renderHTML('<p>x</p>', V);
    const first = plain.commands[0];
    expect(first).toMatchObject({ op: 'fillRect', color: { r: 255, g: 255, b: 255, a: 1 } });
    const bodyBg = renderHTML('<body style="background-color:#f5f5f7"><p>x</p></body>', V);
    expect(bodyBg.commands[0]).toMatchObject({ op: 'fillRect', color: { r: 245, g: 245, b: 247, a: 1 } });
    const htmlBg = renderHTML('<html style="background-color:#101010"><body style="background-color:#fff"></body></html>', V);
    expect(htmlBg.commands[0]).toMatchObject({ op: 'fillRect', color: { r: 16, g: 16, b: 16, a: 1 } });
  });

  it('paints backgrounds, borders and rounded corners', () => {
    const html = `<html><head><style>html,body{margin:0}</style></head><body>
      <div id="box" style="width:100px;height:50px;background-color:#5ac8fa;border:2px solid #000"></div>
      <div id="round" style="width:80px;height:40px;background-color:#fbd020;border-radius:8px"></div>
      <div id="pill" style="width:80px;height:40px;background-color:#f00;border-radius:20px"></div>
    </body></html>`;
    const { commands } = renderHTML(html, V);
    const f = fills(commands);
    // Background covers the border box: 100x50 content + 2px border on each side.
    expect(f.some((c) => c.color.r === 90 && c.color.g === 200 && c.color.b === 250 && c.w === 104 && c.h === 54)).toBe(true);
    expect(f.some((c) => c.color.r === 0 && c.h === 2 && c.w === 104)).toBe(true); // top border
    const round = f.find((c) => c.color.r === 251 && c.color.g === 208 && c.color.b === 32 && c.w === 80)!;
    expect(round.radii).toEqual([8, 8, 8, 8]);
    const pill = f.find((c) => c.color.r === 255 && c.w === 80 && c.radii)!;
    expect(pill.radii).toEqual([20, 20, 20, 20]);
  });

  it('clamps border radii to half the box size', () => {
    const { commands } = renderHTML('<body style="margin:0"><div style="width:50px;height:20px;background:#000;border-radius:40px"></div></body>', V);
    const r = fills(commands).find((c) => c.color.r === 0 && c.color.g === 0 && c.w === 50)!;
    expect(r.radii).toEqual([10, 10, 10, 10]);
  });

  it('draws rounded borders by filling an outer shape then the background', () => {
    const { commands } = renderHTML(
      '<body style="margin:0"><div style="width:100px;height:40px;background:#fff;border:4px solid #000;border-radius:12px"></div></body>',
      V,
    );
    const f = fills(commands).filter((c) => c.radii);
    // 100px content box + 4px border on each side => 108px outer border box.
    const outer = f.find((c) => c.color.r === 0 && c.w === 108)!;
    const inner = f.find((c) => c.color.r === 255 && c.w === 100)!;
    expect(outer.radii).toEqual([12, 12, 12, 12]);
    expect(inner.x).toBe(4);
    expect(inner.y).toBe(4);
    expect(inner.radii).toEqual([8, 8, 8, 8]);
  });

  it('draws text with the computed font and colour', () => {
    const { commands } = renderHTML(
      '<body style="margin:0"><p style="margin:0;color:#ff0000;font-size:20px;font-weight:bold;font-family:sans-serif">Hello paint</p></body>',
      V,
    );
    const t = texts(commands);
    expect(t).toHaveLength(1);
    expect(t[0].text).toBe('Hello paint');
    expect(t[0].color).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(t[0].font).toContain('700 20px sans-serif');
    expect(t[0].y).toBeGreaterThan(10);
  });

  it('draws underlines as thin rectangles', () => {
    const { commands } = renderHTML('<body style="margin:0"><p style="margin:0"><a href="#x">link</a></p></body>', V);
    const underline = fills(commands).find((c) => c.h <= 2 && c.y > 9 && c.color.b > 150);
    expect(underline).toBeTruthy();
    expect(texts(commands)[0].text).toBe('link');
  });

  it('paints inline element backgrounds behind text', () => {
    const { commands } = renderHTML(
      '<body style="margin:0"><p style="margin:0;font-size:16px"><span style="background:#fbd020;padding:2px 6px">highlight</span></p></body>',
      V,
    );
    const bgIdx = commands.findIndex((c) => c.op === 'fillRect' && c.color.r === 251 && c.color.g === 208);
    const textIdx = commands.findIndex((c) => c.op === 'drawText' && c.text === 'highlight');
    expect(bgIdx).toBeGreaterThan(-1);
    expect(textIdx).toBeGreaterThan(bgIdx);
  });

  it('paints images when loaded and a placeholder when not', () => {
    const html = '<body style="margin:0"><img src="https://x.test/a.png" style="width:100px;height:50px" alt="Alt text"></body>';
    const missing = renderHTML(html, V).commands;
    expect(missing.some((c) => c.op === 'drawImage')).toBe(false);
    expect(texts(missing).some((t) => t.text.includes('Alt'))).toBe(true);
    const loaded = renderHTML(html, { ...V, images: { 'https://x.test/a.png': { width: 100, height: 50, data: {} } } }).commands;
    const img = loaded.find((c) => c.op === 'drawImage')!;
    expect(img).toMatchObject({ op: 'drawImage', src: 'https://x.test/a.png', x: 0, y: 0, w: 100, h: 50 });
  });

  it('paints background images', () => {
    const html = '<body style="margin:0"><div style="width:200px;height:100px;background-image:url(https://x.test/bg.png);background-color:#eee"></div></body>';
    const cmds = paintLayout(
      renderHTML(html, V).layout,
      { images: { 'https://x.test/bg.png': { width: 10, height: 10, data: {} } } },
    );
    expect(cmds.some((c) => c.op === 'drawImage' && c.src === 'https://x.test/bg.png' && c.w === 200 && c.h === 100)).toBe(true);
  });

  it('paints form controls: text inputs, checkboxes, textareas and selects', () => {
    const html = `<body style="margin:0">
      <input id="t" value="Hello" style="width:120px;height:24px;padding:0;border:1px solid #999;background:#fff">
      <input id="p" type="password" value="secret" style="width:120px;height:24px;padding:0;border:1px solid #999;background:#fff">
      <input id="ph" placeholder="Search" style="width:120px;height:24px;padding:0;border:1px solid #999;background:#fff">
      <input id="cb" type="checkbox" checked>
      <input id="rd" type="radio" checked>
      <input id="sub" type="submit" value="Send" style="width:60px;height:24px">
      <textarea id="ta" style="width:100px;height:40px;padding:0;border:1px solid #999;background:#fff">line one</textarea>
      <select id="sel" style="width:100px;height:24px;background:#fff;border:1px solid #999"><option>Alpha</option><option>Beta</option></select>
    </body>`;
    const { commands } = renderHTML(html, V);
    const t = texts(commands).map((x) => x.text);
    expect(t).toContain('Hello');
    expect(t).not.toContain('secret');
    expect(t).toContain('Search');
    expect(t).toContain('Send');
    expect(t).toContain('line one');
    expect(t).toContain('Alpha');
    expect(commands.some((c) => c.op === 'clip')).toBe(true);
  });

  it('renders buttons with their text', () => {
    const { commands } = renderHTML('<body style="margin:0"><button style="font-size:14px">Click me</button></body>', V);
    expect(texts(commands).map((t) => t.text)).toContain('Click me');
  });

  it('paints positioned boxes after in-flow content and keeps fixed boxes out of scroll', () => {
    const html = `<body style="margin:0"><div style="height:50px;background:#fff">flow</div><div style="position:absolute;top:10px;left:10px;width:20px;height:20px;background:#ff0000"></div><div style="position:fixed;bottom:0;right:0;width:30px;height:30px;background:#00ff00"></div></body>`;
    const { layout } = renderHTML(html, V);
    const cmds = paintLayout(layout, { scrollY: 120, images: {} });
    const flowIdx = cmds.findIndex((c) => c.op === 'drawText' && c.text === 'flow');
    const absIdx = cmds.findIndex((c) => c.op === 'fillRect' && c.color.r === 255 && c.color.g === 0 && c.w === 20);
    const fixedPush = cmds.findIndex((c) => c.op === 'pushTransform');
    const fixedIdx = cmds.findIndex((c) => c.op === 'fillRect' && c.color.g === 255 && c.color.r === 0 && c.w === 30);
    const fixedPop = cmds.findIndex((c) => c.op === 'popTransform');
    expect(flowIdx).toBeGreaterThan(-1);
    expect(absIdx).toBeGreaterThan(flowIdx);
    expect(fixedPush).toBeGreaterThan(absIdx);
    expect(fixedIdx).toBeGreaterThan(fixedPush);
    expect(fixedPop).toBeGreaterThan(fixedIdx - 0);
    expect(cmds[fixedPush]).toMatchObject({ op: 'pushTransform', dy: 120 });
    const fixedFill = fills(cmds).find((c) => c.w === 30 && c.h === 30)!;
    expect(fixedFill.x).toBe(770);
    expect(fixedFill.y).toBe(570);
  });

  it('paints list markers as text', () => {
    const { commands } = renderHTML('<body style="margin:0"><ul style="margin:0"><li>item</li></ul></body>', V);
    const t = texts(commands).map((x) => x.text);
    expect(t).toContain('\u2022');
    expect(t).toContain('item');
  });

  it('adds find-in-page highlights when requested', () => {
    const { layout } = renderHTML('<body style="margin:0"><p style="margin:0;font-size:16px">find me</p></body>', V);
    const base = paintLayout(layout, { images: {} });
    const hl = paintLayout(layout, { images: {}, highlights: [{ x: 0, y: 0, width: 30, height: 16, active: true }] });
    expect(hl.length).toBe(base.length + 1);
    const last = hl[hl.length - 1];
    expect(last).toMatchObject({ op: 'fillRect', x: 0, y: 0, w: 30, h: 16 });
    if (last.op === 'fillRect') expect(last.color.a).toBeCloseTo(0.55);
  });

  it('reports a command count and render timing fields', () => {
    const out = renderToCommands('<p>hello</p>', V);
    expect(out.commands.length).toBeGreaterThanOrEqual(2);
    expect(countCommands(out.commands)).toBe(out.commands.length);
    const full = renderHTML('<p>hello</p>', V);
    for (const k of ['parseMs', 'styleMs', 'layoutMs', 'paintMs', 'totalMs'] as const) {
      expect(typeof full.timings[k]).toBe('number');
      expect(full.timings[k]).toBeGreaterThanOrEqual(0);
    }
  });

  it('never emits NaN coordinates', () => {
    const html = `<body style="margin:0"><div style="width:calc(50% - 10px);padding:5%;margin:2em auto;display:flex;gap:4px"><div style="flex:1;height:calc(10px + 5vh)">a</div><div style="flex:2">b</div></div><table style="width:100%"><tr><td>1</td><td>2</td></tr></table></body>`;
    const { commands } = renderHTML(html, V);
    for (const c of commands) {
      for (const v of Object.values(c)) {
        if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
      }
    }
  });
});

describe('RenderSession streaming', () => {
  it('renders progressively and accumulates timing', () => {
    const session = new RenderSession(V);
    session.push('<html><head><style>.x{color:#123456}</style></head><body><div class="x">Hel');
    session.push('lo</div>');
    const mid = session.render();
    expect(mid.layout.contentHeight).toBeGreaterThanOrEqual(600);
    expect(mid.commands.some((c) => c.op === 'drawText' && c.text.includes('Hel'))).toBe(true);
    session.push('<p>second</p></body></html>');
    session.finish();
    const done = session.render();
    expect(texts(done.commands).map((t) => t.text)).toContain('Hello');
    expect(texts(done.commands).map((t) => t.text)).toContain('second');
    const color = texts(done.commands)[0].color;
    expect(color).toEqual({ r: 18, g: 52, b: 86, a: 1 });
    expect(done.timings.totalMs).toBeGreaterThanOrEqual(0);
  });

  it('accepts late CSS and images before rendering', () => {
    const session = new RenderSession(V);
    session.push('<html><head><link rel="stylesheet" href="s.css"></head><body><img src="a.png"><p class="t">x</p></body></html>');
    session.finish();
    session.addStylesheet('s.css', '.t { color: #00ff00 }');
    session.addImage('a.png', { width: 60, height: 30, data: 'bitmap' });
    const out = session.render();
    const t = texts(out.commands).find((x) => x.text === 'x')!;
    expect(t.color).toEqual({ r: 0, g: 255, b: 0, a: 1 });
    expect(out.commands.some((c) => c.op === 'drawImage' && c.w === 60 && c.h === 30)).toBe(true);
  });

  it('collects resource requests from the document', () => {
    const doc = parseHTML('<link rel="stylesheet" href="a.css"><link rel="icon" href="fav.ico"><img src="i1.png"><div style="background-image:url(\'b.png\')"></div><img src="i2.png">');
    const req = collectResourceRequests(doc);
    expect(req.stylesheets).toEqual(['a.css']);
    expect(req.images).toEqual(['i1.png', 'b.png', 'i2.png']);
  });
});

describe('reader mode', () => {
  const article = `<html><head><title>A Real Article</title></head><body>
    <nav><a href="/">Home</a><a href="/about">About</a><a href="/x">Link</a></nav>
    <article class="post">
      <h1>A Real Article</h1>
      <p class="byline">By Ada Writer</p>
      <p>${'This is the first paragraph of a long and useful article. '.repeat(4)}</p>
      <p>${'The second paragraph keeps going with more detail about rendering engines. '.repeat(4)}</p>
      <script>alert('nope')</script>
      <ul><li>Point one</li><li>Point two</li></ul>
      <img src="pic.png" alt="A picture">
      <a href="/more">Read more</a>
    </article>
    <footer>Copyright notice</footer>
  </body></html>`;

  it('extracts the main article and strips navigation and scripts', () => {
    const doc = parseHTML(article);
    const result = extractReader(doc, 'https://news.example.com/story/1')!;
    expect(result).not.toBeNull();
    expect(result.title).toBe('A Real Article');
    expect(result.siteName).toBe('news.example.com');
    expect(result.wordCount).toBeGreaterThan(40);
    expect(result.contentHTML).toContain('<p>This is the first paragraph');
    expect(result.contentHTML).not.toContain('alert');
    expect(result.contentHTML).not.toContain('Home');
    expect(result.contentHTML).not.toContain('Copyright');
    expect(result.contentHTML).toContain('src="https://news.example.com/story/pic.png"');
    expect(result.contentHTML).toContain('href="https://news.example.com/more"');
    expect(result.byline.length).toBeGreaterThan(0);
  });

  it('returns null for short or non-article pages', () => {
    expect(extractReader(parseHTML('<p>Just one short line.</p>'), 'https://x.test')).toBeNull();
    const listPage = parseHTML('<ul>' + '<li><a href="/x">link text here</a></li>'.repeat(30) + '</ul>');
    const result = extractReader(listPage, 'https://x.test');
    if (result) expect(result.wordCount).toBeLessThan(200);
  });

  it('builds a styled reader page that our engine renders', () => {
    const doc = parseHTML(article);
    const extracted = extractReader(doc, 'https://news.example.com/story/1')!;
    const html = buildReaderPage(extracted, { dark: true, originalUrl: 'https://news.example.com/story/1' });
    expect(html).toContain('Reader mode');
    expect(html).toContain('A Real Article');
    const out = renderHTML(html, { viewportWidth: 900, viewportHeight: 500, prefersColorScheme: 'dark' });
    const allText = texts(out.commands).map((t) => t.text).join(' ');
    expect(allText).toContain('A Real Article');
    expect(allText).toContain('READER MODE');
    expect(out.layout.contentHeight).toBeGreaterThan(500);
    const bg = fills(out.commands)[0];
    expect(bg.color).toEqual({ r: 28, g: 28, b: 30, a: 1 });
  });
});
