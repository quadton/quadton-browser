// Offline pages rendered by the Rust engine inside the WebAssembly demo.

export interface WasmSample {
  id: string;
  label: string;
  note: string;
  html: string;
}

const article = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>The Quiet Web</title>
<style>
  html, body { margin: 0; padding: 0; background-color: #f5f5f7; }
  body { color: #1d1d1f; font-family: sans-serif; font-size: 16px; line-height: 1.6; }
  .topbar { background-color: #141416; color: #f5f5f7; padding: 14px 28px; display: flex; align-items: center; }
  .mark { background-color: #5ac8fa; color: #141416; font-size: 13px; font-weight: 700; padding: 4px 10px; border-radius: 8px; margin-right: 14px; }
  .topbar a { color: #f5f5f7; font-size: 14px; text-decoration: none; margin-right: 18px; }
  .topbar .spacer { flex: 1; }
  .topbar .pill { background-color: #2c2c30; color: #f5f7f7; font-size: 12px; padding: 4px 10px; border-radius: 999px; }
  .page { max-width: 760px; margin: 0 auto; padding: 34px 24px 64px 24px; }
  .kicker { color: #0a7ea8; font-size: 12px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; }
  h1 { font-size: 44px; line-height: 1.1; font-weight: 700; margin: 12px 0 10px 0; color: #141416; }
  .dek { color: #5f6368; font-size: 19px; line-height: 1.5; margin: 0 0 22px 0; }
  .byline { color: #6e6e73; font-size: 13px; padding-bottom: 18px; border-bottom: 1px solid #dedee4; margin-bottom: 24px; }
  .byline strong { color: #1d1d1f; }
  .hero { height: 240px; border-radius: 18px; background-image: linear-gradient(135deg, #0a84ff, #5ac8fa 45%, #fbd020); margin-bottom: 8px; padding: 22px; position: relative; overflow: hidden; }
  .hero-box { position: absolute; left: 26px; bottom: 24px; width: 190px; height: 96px; border-radius: 14px; background-color: rgba(20, 20, 22, 0.78); padding: 14px 16px; }
  .hero-box span { display: block; color: #5ac8fa; font-size: 11px; font-weight: 700; letter-spacing: 1px; margin-bottom: 6px; }
  .hero-box strong { display: block; color: #ffffff; font-size: 20px; line-height: 1.2; }
  .caption { color: #6e6e73; font-size: 12px; margin: 0 0 26px 0; }
  h2 { font-size: 26px; line-height: 1.25; margin: 34px 0 12px 0; color: #141416; }
  h3 { font-size: 18px; margin: 24px 0 8px 0; color: #141416; }
  p { margin: 0 0 16px 0; }
  a { color: #0a6fb8; text-decoration: underline; }
  blockquote { margin: 24px 0; padding: 14px 20px; border-left: 4px solid #5ac8fa; background-color: #ffffff; border-radius: 0 12px 12px 0; color: #2b2b30; font-size: 18px; line-height: 1.5; }
  blockquote cite { display: block; color: #6e6e73; font-size: 13px; margin-top: 8px; }
  ul { margin: 0 0 18px 0; padding-left: 22px; }
  li { margin-bottom: 8px; }
  ol { margin: 0 0 18px 0; padding-left: 24px; }
  .grid { display: flex; gap: 16px; margin: 22px 0 26px 0; }
  .card { flex: 1; background-color: #ffffff; border: 1px solid #e2e2e8; border-radius: 16px; padding: 18px; box-shadow: 0 4px 10px rgba(20, 20, 22, 0.06); }
  .card h3 { margin: 0 0 8px 0; font-size: 16px; }
  .card p { margin: 0; font-size: 14px; color: #55585f; line-height: 1.5; }
  .num { display: inline-block; width: 30px; height: 30px; line-height: 30px; text-align: center; border-radius: 999px; background-color: #141416; color: #fbd020; font-weight: 700; margin-bottom: 10px; }
  table { width: 100%; border-collapse: collapse; background-color: #ffffff; border-radius: 12px; margin: 16px 0 26px 0; font-size: 14px; }
  th { text-align: left; background-color: #141416; color: #f5f5f7; padding: 10px 12px; font-size: 13px; }
  td { padding: 10px 12px; border-bottom: 1px solid #e6e6ec; color: #2b2b30; }
  code { background-color: #e9e9ef; color: #141416; font-size: 13px; padding: 2px 6px; border-radius: 6px; }
  pre { background-color: #141416; color: #e8e8ee; padding: 16px 18px; border-radius: 12px; font-size: 13px; line-height: 1.5; margin: 16px 0 24px 0; overflow: hidden; }
  figure { margin: 22px 0 26px 0; }
  figure img { display: block; width: 100%; height: 170px; border-radius: 14px; }
  figcaption { color: #6e6e73; font-size: 12px; margin-top: 6px; }
  .note { background-color: #fff7d6; border: 1px solid #f2dc86; border-radius: 14px; padding: 16px 18px; margin: 24px 0; }
  .note strong { color: #6b5200; }
  footer { margin-top: 44px; padding-top: 20px; border-top: 1px solid #dedee4; color: #6e6e73; font-size: 13px; }
  footer a { margin-right: 16px; }
</style>
</head>
<body>
  <div class="topbar">
    <span class="mark">QUADTON</span>
    <a href="#story">Story</a>
    <a href="#notes">Field notes</a>
    <a href="#data">Numbers</a>
    <span class="spacer"></span>
    <span class="pill">Issue 02</span>
  </div>
  <main class="page">
    <div class="kicker">Engineering notebook</div>
    <h1 id="story">The quiet web, rendered from scratch</h1>
    <p class="dek">A browser engine is a long sequence of small, honest decisions: parse the document, fold the cascade, place the boxes, then turn intent into pixels. This page was laid out and painted by Quadton's Rust engine, compiled to WebAssembly and driven from a Web Worker.</p>
    <div class="byline">By <strong>Bunny</strong> · Quadton engineering · 6 minute read</div>
    <div class="hero">
      <div class="hero-box">
        <span>WASM PIPELINE</span>
        <strong>HTML → style → layout → RGBA</strong>
      </div>
    </div>
    <p class="caption">Figure 1. A gradient panel, an absolutely positioned caption card and a fixed bitmap font — all drawn by quadton-render.</p>

    <p>The page you are reading is not a screenshot. Every rectangle, rounded corner, gradient and letter comes from the same Rust crates that will ship in the desktop browser. The Web Worker owns the WebAssembly module, so layout and rasterization never block the controls above.</p>
    <p>Because the engine returns a plain RGBA buffer, the shell only has to hand that buffer to a canvas. There is no DOM tree to synchronise, no iframe to sandbox and no page script running in the shell's origin. Page scripts now run in QuickJS built from the same Rust code for desktop and the web demo. Scripts see explicit DOM and event bindings, while fetch and XMLHttpRequest go only through the privacy layer.</p>

    <blockquote>
      “A rendering engine earns trust one pixel at a time. If a line of text wraps correctly here, it will wrap the same way on the desktop and in the browser.”
      <cite>— Quadton rewrite notes, milestone 2</cite>
    </blockquote>

    <h2>What this demo already covers</h2>
    <div class="grid">
      <div class="card">
        <span class="num">1</span>
        <h3>Real layout</h3>
        <p>Block flow, inline text wrapping, lists, tables, flex rows, positioned boxes and fixed overlays.</p>
      </div>
      <div class="card">
        <span class="num">2</span>
        <h3>Software pixels</h3>
        <p>Rounded rectangles, anti-aliased edges, linear gradients, opacity groups, clipping and glyph masks.</p>
      </div>
      <div class="card">
        <span class="num">3</span>
        <h3>One engine</h3>
        <p>The same quadton-wasm module is the target for the desktop shell and for this public demo.</p>
      </div>
    </div>

    <h2>How a page travels through the engine</h2>
    <ol>
      <li><strong>Parse.</strong> The HTML parser builds a small document tree with recovery for malformed markup.</li>
      <li><strong>Style.</strong> Selectors match, declarations cascade and inherited properties resolve for every element.</li>
      <li><strong>Layout.</strong> A box tree is built and blocks, inline runs, flex containers, tables and positioned boxes get geometry.</li>
      <li><strong>Paint.</strong> The layout becomes a flat command list: fills, gradients, clips, transforms and text.</li>
      <li><strong>Rasterize.</strong> The software renderer writes straight RGBA pixels that the worker transfers back to the main thread.</li>
    </ol>

    <pre>qt_render(html_ptr, html_len, css_ptr, css_len, width, height, scroll_y)
  -&gt; 0 on success
     qt_pixel_ptr() / qt_pixel_len()  // straight RGBA8 frame
     qt_content_height()              // page height for scrolling</pre>

    <h2 id="data">The numbers behind this frame</h2>
    <p>The readout above the canvas reports the actual pixel dimensions, document height, paint command count and the worker render time for the last frame. Scroll the page with the mouse wheel and the worker rasterizes the new viewport; fixed elements stay in place.</p>
    <table>
      <thead>
        <tr><th>Stage</th><th>Language</th><th>Output</th></tr>
      </thead>
      <tbody>
        <tr><td>HTML + DOM</td><td>Rust</td><td>Document tree</td></tr>
        <tr><td>CSS cascade</td><td>Rust</td><td>Computed styles</td></tr>
        <tr><td>Layout</td><td>Rust</td><td>Box tree + text lines</td></tr>
        <tr><td>Paint + raster</td><td>Rust + WASM</td><td>RGBA8 frame</td></tr>
        <tr><td>Shell + demo UI</td><td>TypeScript</td><td>Controls and canvas</td></tr>
      </tbody>
    </table>

    <figure>
      <img src="hero.svg" alt="A field guide to the quiet web" width="720" height="300">
      <figcaption>Figure 2. Images without decoded pixels fall back to a labelled placeholder with the alt text.</figcaption>
    </figure>

    <h2 id="notes">Field notes for the next milestones</h2>
    <p>The desktop shell puts this engine behind native Rust crates. The page script engine is built on QuickJS through <code>rquickjs</code> and compiled to WebAssembly, so desktop and the web demo share one script engine.</p>
    <div class="note">
      <strong>Privacy by default.</strong> Pages loaded through the URL box go through <code>/api/proxy</code>: GET only, public addresses only, no cookies, no referer and a strict response allowlist. WebAssembly runs in its own worker with no DOM access.
    </div>
    <p>Scripts are sandboxed: DOM bindings and events are explicit APIs, timers are clamped, <code>fetch</code> and XHR go only through the privacy layer, and a watchdog stops scripts that exceed their time, memory or node budget. DOM changes mark layout dirty and schedule a new frame; no-op scripts do not loop repaints.</p>

    <footer>
      <a href="#story">Back to top</a>
      <a href="#data">Data table</a>
      <a href="#notes">Field notes</a>
      <p>Quadton Browser · Rust engine milestone 4 · QuickJS scripts · MIT licence</p>
    </footer>
  </main>
</body>
</html>`;

const layout = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Layout study</title>
<style>
  html, body { margin: 0; padding: 0; background-color: #141416; }
  body { color: #f5f5f7; font-family: sans-serif; font-size: 15px; line-height: 1.55; }
  .wrap { max-width: 880px; margin: 0 auto; padding: 30px 24px 70px 24px; }
  .eyebrow { color: #fbd020; font-size: 12px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; }
  h1 { font-size: 36px; line-height: 1.15; margin: 10px 0 12px 0; color: #ffffff; font-weight: 700; }
  .lead { color: #a9a9b4; font-size: 17px; margin: 0 0 24px 0; }
  .banner { border-radius: 20px; padding: 26px; background-image: linear-gradient(120deg, #5ac8fa, #0a84ff 50%, #5e5ce6); margin-bottom: 26px; }
  .banner h2 { margin: 0 0 8px 0; font-size: 24px; color: #141416; }
  .banner p { margin: 0; color: #08283a; font-size: 14px; }
  .row { display: flex; gap: 16px; margin-bottom: 20px; }
  .tile { flex: 1; background-color: #1c1c1e; border: 1px solid #34343a; border-radius: 16px; padding: 18px; position: relative; overflow: hidden; }
  .tile.accent { background-color: #fbd020; color: #141416; border-color: #fbd020; }
  .tile.accent p { color: #3d3200; }
  .tile h3 { margin: 0 0 6px 0; font-size: 17px; }
  .tile p { margin: 0; color: #a9a9b4; font-size: 13px; }
  .badge { position: absolute; right: 12px; top: 12px; background-color: #141416; color: #5ac8fa; font-size: 10px; font-weight: 700; padding: 3px 8px; border-radius: 999px; }
  .tile.accent .badge { background-color: #141416; color: #fbd020; }
  .panel { background-color: #1c1c1e; border-radius: 18px; padding: 22px; margin-bottom: 22px; border: 1px solid #2d2d33; }
  .panel h2 { margin: 0 0 12px 0; font-size: 20px; color: #ffffff; }
  .muted { color: #a9a9b4; }
  .swatches { display: flex; gap: 10px; margin: 14px 0 4px 0; }
  .swatch { flex: 1; height: 64px; border-radius: 12px; padding: 8px; color: #141416; font-size: 11px; font-weight: 700; }
  .demo-clip { width: 220px; height: 86px; overflow: hidden; border-radius: 12px; background-color: #2c2c30; padding: 14px; margin-top: 10px; }
  .demo-clip strong { display: block; font-size: 28px; color: #5ac8fa; }
  .opacity-row { margin-top: 12px; }
  .dot { display: inline-block; width: 42px; height: 42px; border-radius: 999px; background-color: #5ac8fa; margin-right: 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th { text-align: left; padding: 10px 12px; background-color: #28282d; color: #fbd020; font-size: 12px; }
  td { padding: 10px 12px; border-bottom: 1px solid #2d2d33; color: #d8d8e0; }
  ul { padding-left: 22px; margin: 8px 0 0 0; }
  li { margin-bottom: 6px; }
  .checks li { color: #d8d8e0; }
  .pill { display: inline-block; background-color: #2c2c30; color: #f5f5f7; border-radius: 999px; padding: 4px 12px; font-size: 12px; margin-right: 8px; margin-bottom: 8px; }
  .two-col { display: flex; gap: 20px; }
  .two-col .panel { flex: 1; margin-bottom: 22px; }
  .links a { color: #5ac8fa; margin-right: 16px; text-decoration: underline; }
  .foot { color: #777780; font-size: 12px; margin-top: 28px; padding-top: 16px; border-top: 1px solid #2d2d33; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="eyebrow">Layout study 03</div>
    <h1>Boxes, flex, tables and pinned layers</h1>
    <p class="lead">A dark page that exercises the Rust layout and paint crates: flex rows, absolutely positioned badges, clipped panels, opacity groups, lists and a full-width table.</p>

    <div class="banner">
      <h2>Gradients are first-class fill commands</h2>
      <p>Angles, stop offsets and corner radii all rasterize on the CPU in the software backend.</p>
    </div>

    <div class="row">
      <div class="tile">
        <span class="badge">FLEX</span>
        <h3>Equal columns</h3>
        <p>Three flex children share the row width with a 16px gap.</p>
      </div>
      <div class="tile accent">
        <span class="badge">FLEX</span>
        <h3>Accent tile</h3>
        <p>Background, border colour and text inherit from class rules.</p>
      </div>
      <div class="tile">
        <span class="badge">ABS</span>
        <h3>Pinned badge</h3>
        <p>The top-right label is absolutely positioned inside a relative tile.</p>
      </div>
    </div>

    <div class="panel">
      <h2>Colour swatches</h2>
      <p class="muted">Rounded rectangles with different background colours and corner radii.</p>
      <div class="swatches">
        <div class="swatch" style="background-color:#5ac8fa">SKY</div>
        <div class="swatch" style="background-color:#fbd020">BANANA</div>
        <div class="swatch" style="background-color:#ff453a">RED</div>
        <div class="swatch" style="background-color:#30d158">GREEN</div>
        <div class="swatch" style="background-color:#bf5af2">PURPLE</div>
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <h2>Overflow clip</h2>
        <p class="muted">The panel below has a fixed width and height with hidden overflow.</p>
        <div class="demo-clip">
          <strong>Clipped!</strong>
          <p>This sentence continues past the bottom edge of its container and is cut away by the rasterizer's clip stack.</p>
        </div>
      </div>
      <div class="panel">
        <h2>Opacity groups</h2>
        <p class="muted">Each dot is wrapped in its own opacity group.</p>
        <div class="opacity-row">
          <span class="dot"></span>
          <span class="dot" style="opacity:0.75"></span>
          <span class="dot" style="opacity:0.5"></span>
          <span class="dot" style="opacity:0.25"></span>
        </div>
        <p class="muted" style="margin-top:14px">Opacity is applied per group, then restored.</p>
      </div>
    </div>

    <div class="panel">
      <h2>Lists and inline runs</h2>
      <ul class="checks">
        <li><strong>Unordered lists</strong> draw a bullet marker outside the content box.</li>
        <li><strong>Strong and <em>emphasised</em> text</strong> keep the same baseline while changing weight or slant.</li>
        <li><strong>Inline wrapping</strong> breaks long sentences at spaces when they reach the container width.</li>
      </ul>
      <div style="margin-top:16px">
        <span class="pill">flex</span><span class="pill">table</span><span class="pill">positioned</span><span class="pill">gradient</span><span class="pill">clip</span><span class="pill">opacity</span><span class="pill">radius</span>
      </div>
    </div>

    <div class="panel">
      <h2>Table with header row</h2>
      <table>
        <thead>
          <tr><th>Property</th><th>Value in this sample</th><th>Painted by</th></tr>
        </thead>
        <tbody>
          <tr><td>display</td><td>flex / block / table</td><td>quadton-layout</td></tr>
          <tr><td>border-radius</td><td>16px, 999px, 20px</td><td>quadton-layout + quadton-render</td></tr>
          <tr><td>overflow</td><td>hidden</td><td>paint clip command</td></tr>
          <tr><td>opacity</td><td>0.25 – 1.0</td><td>opacity group stack</td></tr>
          <tr><td>position</td><td>relative + absolute</td><td>layout positioned pass</td></tr>
        </tbody>
      </table>
    </div>

    <div class="links">
      <a href="#top">Top</a>
      <a href="#notes">Notes</a>
      <a href="#colophon">Colophon</a>
    </div>
    <div class="foot" id="colophon">Dark layout study · rendered offline by the Rust WebAssembly engine · no network requests.</div>
  </div>
</body>
</html>`;

const components = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Controls and forms</title>
<style>
  html, body { margin: 0; padding: 0; background-color: #eef3f8; }
  body { color: #182230; font-family: sans-serif; font-size: 15px; line-height: 1.55; }
  .shell { max-width: 820px; margin: 0 auto; padding: 28px 22px 70px 22px; }
  .hero { background-color: #0b5fff; color: #ffffff; border-radius: 22px; padding: 26px 28px; margin-bottom: 24px; }
  .hero span { color: #bcd6ff; font-size: 12px; font-weight: 700; letter-spacing: 1px; }
  .hero h1 { margin: 8px 0 8px 0; font-size: 32px; line-height: 1.15; font-weight: 700; }
  .hero p { margin: 0; color: #dbe8ff; font-size: 15px; }
  .card { background-color: #ffffff; border: 1px solid #d9e2ec; border-radius: 18px; padding: 24px; margin-bottom: 22px; box-shadow: 0 6px 16px rgba(24, 34, 48, 0.06); }
  .card h2 { margin: 0 0 4px 0; font-size: 20px; color: #10203a; }
  .card .sub { margin: 0 0 20px 0; color: #5c6b80; font-size: 13px; }
  .field { margin-bottom: 16px; }
  label { display: block; font-size: 13px; font-weight: 700; color: #334155; margin-bottom: 6px; }
  input[type="text"], input[type="email"], textarea, select { width: 100%; border: 1px solid #b8c4d4; border-radius: 10px; padding: 10px 12px; background-color: #ffffff; color: #182230; font-size: 14px; }
  input[type="text"]:focus { border-color: #0b5fff; }
  textarea { height: 86px; }
  .row { display: flex; gap: 16px; }
  .row .field { flex: 1; }
  .check-row { margin-bottom: 10px; padding: 8px 0; }
  .check-row input { width: 15px; height: 15px; margin-right: 8px; }
  .check-row span { font-size: 14px; color: #26364d; }
  .btn { background-color: #0b5fff; color: #ffffff; border: 1px solid #0b5fff; border-radius: 10px; padding: 9px 18px; font-size: 14px; font-weight: 700; margin-right: 10px; }
  .btn.secondary { background-color: #ffffff; color: #0b5fff; }
  .btn.ghost { background-color: #eef3f8; color: #334155; border-color: #c7d2e0; }
  .actions { margin-top: 8px; }
  .plans { width: 100%; border-collapse: collapse; font-size: 14px; }
  .plans th { text-align: left; background-color: #10203a; color: #ffffff; padding: 11px 12px; font-size: 12px; }
  .plans td { padding: 11px 12px; border-bottom: 1px solid #e2e8f0; color: #334155; }
  .plans tr.highlight td { background-color: #fff7d6; color: #4a3a00; }
  .plans td strong { color: #10203a; }
  .plans tr.highlight td strong { color: #4a3a00; }
  .tag { display: inline-block; background-color: #e6f0ff; color: #0b5fff; border-radius: 999px; padding: 3px 10px; font-size: 11px; font-weight: 700; }
  .tag.warn { background-color: #fff0c2; color: #7a5600; }
  .post { background-color: #10203a; color: #dbe8ff; border-radius: 16px; padding: 20px 22px; margin-top: 2px; }
  .post h3 { margin: 0 0 8px 0; color: #ffffff; font-size: 17px; }
  .post p { margin: 0 0 8px 0; font-size: 13px; color: #b6c6dc; }
  .post pre { margin: 0; white-space: pre-wrap; font-size: 13px; color: #fbd020; line-height: 1.5; }
  .foot { color: #708096; font-size: 12px; margin-top: 28px; text-align: center; }
</style>
</head>
<body>
  <div class="shell">
    <div class="hero">
      <span>OFFLINE SAMPLE · CONTROLS</span>
      <h1>Forms, controls and data tables</h1>
      <p>The engine draws native controls from their HTML attributes: text inputs, placeholders, checkboxes, radio buttons, selects, textareas and buttons.</p>
    </div>

    <div class="card">
      <h2>Create an account</h2>
      <p class="sub">Rendered by the Rust engine. Page scripts run in the QuickJS sample on the same page.</p>
      <div class="row">
        <div class="field">
          <label>First name</label>
          <input type="text" value="Ada" placeholder="First name">
        </div>
        <div class="field">
          <label>Last name</label>
          <input type="text" value="Lovelace" placeholder="Last name">
        </div>
      </div>
      <div class="field">
        <label>Email address</label>
        <input type="email" placeholder="you@example.com">
      </div>
      <div class="field">
        <label>Workspace role</label>
        <select>
          <option>Engineer</option>
          <option>Designer</option>
          <option>Researcher</option>
        </select>
      </div>
      <div class="field">
        <label>Short note</label>
        <textarea placeholder="Tell us what you want to build..."></textarea>
      </div>
      <div class="check-row"><input type="checkbox" checked><span>Email me product updates</span></div>
      <div class="check-row"><input type="checkbox"><span>Enable weekly digest</span></div>
      <div class="check-row"><input type="radio" name="plan" checked><span>Monthly billing</span></div>
      <div class="check-row"><input type="radio" name="plan"><span>Yearly billing (two months free)</span></div>
      <div class="actions">
        <input type="submit" value="Create account" class="btn">
        <input type="reset" value="Reset" class="btn secondary">
        <button type="button" class="btn ghost">Cancel</button>
      </div>
    </div>

    <div class="card">
      <h2>Plan comparison</h2>
      <p class="sub">Table cells, row highlight and inline tags.</p>
      <table class="plans">
        <thead>
          <tr><th>Feature</th><th>Private</th><th>Studio</th><th>Team</th></tr>
        </thead>
        <tbody>
          <tr><td><strong>Local tabs</strong></td><td>Unlimited</td><td>Unlimited</td><td>Unlimited</td></tr>
          <tr class="highlight"><td><strong>Rust engine</strong></td><td><span class="tag">Included</span></td><td><span class="tag">Included</span></td><td><span class="tag">Included</span></td></tr>
          <tr><td><strong>Tracker blocking</strong></td><td>Bundled list</td><td>Bundled list</td><td>Bundled list</td></tr>
          <tr><td><strong>Page scripts</strong></td><td><span class="tag">QuickJS</span></td><td><span class="tag">QuickJS</span></td><td><span class="tag warn">Sandboxed</span></td></tr>
          <tr><td><strong>Desktop installers</strong></td><td>Planned</td><td>Planned</td><td>Planned</td></tr>
        </tbody>
      </table>
    </div>

    <div class="post">
      <h3>What the worker receives</h3>
      <p>A single HTML document, optional combined CSS from linked stylesheets, the viewport size and a scroll offset.</p>
      <pre>postMessage({ type: 'render', html, css, width, height, scrollY })</pre>
    </div>

    <div class="foot">Quadton Rust engine · forms sample · all pixels rendered locally</div>
  </div>
</body>
</html>`;


const login = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>QuickJS sign in</title>
<style>
  html, body { margin: 0; padding: 0; background-color: #f5f5f7; }
  body { color: #1d1d1f; font-family: sans-serif; font-size: 15px; line-height: 1.55; }
  .wrap { max-width: 620px; margin: 0 auto; padding: 30px 24px 64px 24px; }
  .eyebrow { color: #0a7ea8; font-size: 12px; font-weight: 700; letter-spacing: 1px; }
  h1 { font-size: 36px; line-height: 1.15; margin: 10px 0 8px 0; color: #141416; font-weight: 700; }
  .sub { color: #5f6368; font-size: 16px; margin: 0 0 20px 0; }
  .sub.ready { color: #0a7ea8; font-weight: 700; }
  .card { background-color: #ffffff; border: 1px solid #dedee4; border-radius: 18px; padding: 24px; box-shadow: 0 6px 18px rgba(20, 20, 22, 0.06); }
  label { display: block; font-size: 13px; font-weight: 700; color: #334155; margin-bottom: 6px; }
  input { display: block; width: 100%; height: 40px; border: 1px solid #b8c4d4; border-radius: 10px; padding: 8px 12px; background-color: #ffffff; color: #182230; font-size: 15px; margin-bottom: 10px; }
  button { display: block; width: 100%; height: 44px; border: 0; border-radius: 10px; font-size: 15px; font-weight: 700; margin-top: 12px; }
  button:disabled { background-color: #c7d2e0; color: #5c6b80; }
  button:enabled { background-color: #0b5fff; color: #ffffff; }
  .error { color: #b42318; font-size: 13px; margin: 4px 0 0 0; }
  .error.ok { color: #147a4a; }
  .result { color: #0b5fff; font-size: 15px; font-weight: 700; margin: 14px 0 0 0; min-height: 22px; }
  .tip { color: #6e6e73; font-size: 13px; margin: 18px 0 0 0; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="eyebrow">OFFLINE SAMPLE · QUICKJS PAGE SCRIPTS</div>
    <h1>Sign in to Quadton</h1>
    <p class="sub" id="hint">Static HTML placeholder — the script has not run.</p>
    <div class="card">
      <label for="email">Email address</label>
      <input id="email" type="email" placeholder="you@example.com">
      <p id="email-error" class="error">Enter an email address to enable the button.</p>
      <button id="submit" type="button" disabled>Sign in</button>
      <p id="result" class="result"></p>
    </div>
    <p class="tip">Click the email field on the canvas and type with the keyboard. A QuickJS script listens for <code>input</code> events, enables the button, and handles the click.</p>
  </div>
  <script>
    var email = document.getElementById('email');
    var submit = document.getElementById('submit');
    var error = document.getElementById('email-error');
    var result = document.getElementById('result');
    var hint = document.getElementById('hint');
    document.addEventListener('DOMContentLoaded', function () {
      hint.textContent = 'QuickJS ran before load and wired this form.';
    });
    email.addEventListener('input', function () {
      var ok = email.value.indexOf('@') > 0;
      submit.disabled = !ok;
      if (ok) {
        error.className = 'error ok';
        error.textContent = 'Email looks good. The button is enabled.';
      } else {
        error.className = 'error';
        error.textContent = 'Enter an email address to enable the button.';
      }
    });
    submit.addEventListener('click', function () {
      if (submit.disabled) return;
      result.textContent = 'Signed in as ' + email.value + ' (local demo only).';
      submit.textContent = 'Signed in';
    });
    setTimeout(function () {
      hint.className = 'sub ready';
    }, 250);
  </script>
</body>
</html>`;

export const WASM_SAMPLES: WasmSample[] = [
  {
    id: 'login',
    label: 'QuickJS login',
    note: 'Script-driven login form: input events enable the button and clicks update the page',
    html: login,
  },
  {
    id: 'article',
    label: 'Article',
    note: 'Long magazine page with gradients, cards, table, list and scroll',
    html: article,
  },
  {
    id: 'layout',
    label: 'Layout study',
    note: 'Dark page with flex rows, positioned badges, clipping and opacity',
    html: layout,
  },
  {
    id: 'controls',
    label: 'Controls',
    note: 'Inputs, checkboxes, radios, select, textarea, buttons and table',
    html: components,
  },
];
