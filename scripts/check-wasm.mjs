#!/usr/bin/env node
// Smoke test for the compiled Quadton WASM module. Runs with plain Node:
// verifies the QuickJS clock import, the engine ABI, real HTML rasterization
// and a script-driven QuickJS page session. Pass a path to test another build artifact.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wasmPath = path.resolve(process.cwd(), process.argv[2] || path.join(root, 'packages/app/public/wasm/quadton_engine.wasm'));
const problems = [];
const check = (ok, message) => {
  if (!ok) problems.push(message);
};

if (!fs.existsSync(wasmPath)) {
  console.error(`WASM module missing: ${wasmPath}\nRun "npm run build:wasm" first.`);
  process.exit(1);
}
const bytes = fs.readFileSync(wasmPath);
check(bytes.length > 64 * 1024, `module is unexpectedly small (${bytes.length} bytes)`);
check(bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d, 'file does not start with the WASM magic header');

let module;
try {
  module = new WebAssembly.Module(bytes);
} catch (err) {
  console.error(`WASM compile failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}

const imports = WebAssembly.Module.imports(module);
const allowedImports = new Set(['env.__rquickjs_host_now_us']);
check(
  imports.length === 1 && imports.every((i) => i.kind === 'function' && allowedImports.has(i.module + '.' + i.name)),
  `module imports must be exactly env.__rquickjs_host_now_us, got: ${imports.map((i) => i.module + '.' + i.name).join(', ') || 'none'}`,
);

const exportNames = new Set(WebAssembly.Module.exports(module).map((e) => e.name));
const requiredExports = [
  'memory',
  'qt_alloc',
  'qt_free',
  'qt_render',
  'qt_pixel_ptr',
  'qt_pixel_len',
  'qt_width',
  'qt_height',
  'qt_content_height',
  'qt_command_count',
  'qt_session_open',
  'qt_session_render',
  'qt_session_tick',
  'qt_session_click',
  'qt_session_click_id',
  'qt_session_input_id',
  'qt_session_input_text',
  'qt_session_deliver_fetch',
  'qt_session_status_ptr',
  'qt_session_status_len',
  'qt_session_close',
];
for (const name of requiredExports) check(exportNames.has(name), `module is missing export ${name}`);

let engine = null;
if (problems.length === 0) {
  try {
    const instance = new WebAssembly.Instance(module, {
      env: { __rquickjs_host_now_us: () => Date.now() * 1000 },
    });
    engine = instance.exports;
  } catch (err) {
    console.error(`WASM instantiate failed: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function writeString(text) {
  const data = encoder.encode(text);
  if (data.length === 0) return { ptr: 0, len: 0 };
  const ptr = engine.qt_alloc(data.length);
  if (!ptr) throw new Error('qt_alloc returned null');
  new Uint8Array(engine.memory.buffer, ptr, data.length).set(data);
  return { ptr, len: data.length };
}

function render(html, css, width, height, scrollY = 0) {
  const h = writeString(html);
  const c = writeString(css);
  try {
    const rc = engine.qt_render(h.ptr, h.len, c.ptr, c.len, width, height, scrollY);
    if (rc !== 0) throw new Error(`qt_render returned ${rc}`);
    const w = engine.qt_width();
    const hgt = engine.qt_height();
    const contentHeight = engine.qt_content_height();
    const commands = engine.qt_command_count();
    const ptr = engine.qt_pixel_ptr();
    const len = engine.qt_pixel_len();
    if (!ptr || len !== w * hgt * 4) throw new Error(`invalid frame buffer (${len} bytes for ${w}x${hgt})`);
    const pixels = new Uint8Array(engine.memory.buffer, ptr, len).slice();
    return { width: w, height: hgt, contentHeight, commands, pixels };
  } finally {
    if (h.len) engine.qt_free(h.ptr, h.len);
    if (c.len) engine.qt_free(c.ptr, c.len);
  }
}

function pixelAt(frame, x, y) {
  const i = (y * frame.width + x) * 4;
  return [frame.pixels[i], frame.pixels[i + 1], frame.pixels[i + 2], frame.pixels[i + 3]];
}

function countDark(frame) {
  let count = 0;
  for (let i = 0; i < frame.pixels.length; i += 4) {
    if (frame.pixels[i] < 110 && frame.pixels[i + 1] < 110 && frame.pixels[i + 2] < 110) count++;
  }
  return count;
}

function countBlue(frame) {
  let count = 0;
  for (let i = 0; i < frame.pixels.length; i += 4) {
    const r = frame.pixels[i];
    const g = frame.pixels[i + 1];
    const b = frame.pixels[i + 2];
    if (r < 80 && g > 50 && g < 150 && b > 200) count++;
  }
  return count;
}

function currentFrame() {
  const w = engine.qt_width();
  const h = engine.qt_height();
  const ptr = engine.qt_pixel_ptr();
  const len = engine.qt_pixel_len();
  if (!ptr || len !== w * h * 4) throw new Error(`invalid frame buffer (${len} bytes for ${w}x${h})`);
  const pixels = new Uint8Array(engine.memory.buffer, ptr, len).slice();
  return { width: w, height: h, contentHeight: engine.qt_content_height(), commands: engine.qt_command_count(), pixels };
}

function sessionStatus() {
  const len = engine.qt_session_status_len();
  const ptr = engine.qt_session_status_ptr();
  if (!len || !ptr) return { dirty: false, stopped: null, errors: [], pendingFetches: [], focused: null };
  return JSON.parse(decoder.decode(new Uint8Array(engine.memory.buffer, ptr, len).slice()));
}

function sessionOpen(html, base, width, height) {
  const h = writeString(html);
  const b = writeString(base);
  const scripts = writeString('[]');
  try {
    return engine.qt_session_open(h.ptr, h.len, b.ptr, b.len, scripts.ptr, scripts.len, width, height, 0, Date.now());
  } finally {
    if (h.len) engine.qt_free(h.ptr, h.len);
    if (b.len) engine.qt_free(b.ptr, b.len);
    if (scripts.len) engine.qt_free(scripts.ptr, scripts.len);
  }
}

function sessionRender(css, width, height, scrollY = 0) {
  const c = writeString(css);
  try {
    const rc = engine.qt_session_render(c.ptr, c.len, width, height, scrollY);
    if (rc !== 0) throw new Error(`qt_session_render returned ${rc}`);
    return currentFrame();
  } finally {
    if (c.len) engine.qt_free(c.ptr, c.len);
  }
}

function sessionInputId(id, value) {
  const i = writeString(id);
  const v = writeString(value);
  try {
    return engine.qt_session_input_id(i.ptr, i.len, v.ptr, v.len);
  } finally {
    if (i.len) engine.qt_free(i.ptr, i.len);
    if (v.len) engine.qt_free(v.ptr, v.len);
  }
}

function sessionClickId(id) {
  const i = writeString(id);
  try {
    return engine.qt_session_click_id(i.ptr, i.len);
  } finally {
    if (i.len) engine.qt_free(i.ptr, i.len);
  }
}

function framesDiffer(a, b) {
  if (a.pixels.length !== b.pixels.length) return true;
  for (let i = 0; i < a.pixels.length; i += 1) {
    if (a.pixels[i] !== b.pixels[i]) return true;
  }
  return false;
}

if (engine) {
  try {
    const solid = render('<body style="margin:0"><div style="width:40px;height:40px;background:#ff0000"></div></body>', '', 100, 80);
    check(solid.width === 100 && solid.height === 80, `unexpected viewport ${solid.width}x${solid.height}`);
    check(solid.pixels.length === 100 * 80 * 4, 'unexpected pixel buffer length');
    check(pixelAt(solid, 10, 10).join(',') === '255,0,0,255', `expected red pixel, got ${pixelAt(solid, 10, 10)}`);
    check(pixelAt(solid, 95, 75).join(',') === '255,255,255,255', `expected white pixel, got ${pixelAt(solid, 95, 75)}`);

    const round = render(
      '<body style="margin:0"><div style="margin:10px;width:80px;height:80px;border-radius:40px;background:#0a84ff"></div></body>',
      '',
      100,
      100,
    );
    const corner = pixelAt(round, 11, 11);
    const centre = pixelAt(round, 50, 50);
    check(centre.join(',') === '10,132,255,255', `rounded rect centre was ${centre}`);
    check(corner.join(',') !== centre.join(','), 'rounded rect corner was not rounded');

    const gradient = render(
      '<body style="margin:0"><div style="width:100px;height:24px;background-image:linear-gradient(90deg,#ff0000,#0000ff)"></div></body>',
      '',
      100,
      30,
    );
    const left = pixelAt(gradient, 2, 12);
    const right = pixelAt(gradient, 97, 12);
    check(left[0] > 200 && left[2] < 40, `gradient left stop was ${left}`);
    check(right[2] > 200 && right[0] < 40, `gradient right stop was ${right}`);

    const page = render(
      `<!doctype html><html><head><style>
        body { margin: 0; background-color: #f5f5f7; color: #1d1d1f; font-family: sans-serif; }
        .wrap { max-width: 720px; margin: 0 auto; padding: 24px; }
        h1 { font-size: 34px; font-weight: 700; margin: 0 0 12px 0; }
        .card { display: flex; gap: 12px; margin: 16px 0; }
        .card div { flex: 1; border: 1px solid #d0d0d8; border-radius: 12px; padding: 12px; background-color: #ffffff; }
        .tall { height: 520px; background-image: linear-gradient(135deg, #0a84ff, #fbd020); border-radius: 16px; margin-top: 18px; }
      </style></head><body><div class="wrap"><h1>Quadton WASM smoke page</h1>
        <p>Rendered text, borders, flex cards and a gradient panel from the Rust engine.</p>
        <div class="card"><div><strong>Layout</strong><p>Blocks and inline runs.</p></div><div><strong>Paint</strong><p>Rounded boxes and text.</p></div></div>
        <div class="tall"></div></div></body></html>`,
      'h1 { color: #0b5fff; }',
      420,
      220,
    );
    check(page.commands > 10, `expected many paint commands, got ${page.commands}`);
    check(page.contentHeight > 700, `expected a tall page, got ${page.contentHeight}`);
    const dark = countDark(page);
    check(dark > 250, `expected dark text pixels, got ${dark}`);

    const scrolled = render(
      '<body style="margin:0"><div style="height:240px;background:#ff0000"></div><div style="height:240px;background:#0000ff"></div></body>',
      '',
      60,
      60,
      260,
    );
    check(pixelAt(scrolled, 10, 10).join(',') === '0,0,255,255', `scrolled frame was ${pixelAt(scrolled, 10, 10)}`);

    // QuickJS script session: a login form whose hint text, enabled button and
    // click result are all driven by page scripts.
    const loginHtml = `<!doctype html><html><head><style>
      body { margin: 0; background-color: #f5f5f7; font-family: sans-serif; color: #1d1d1f; }
      .wrap { padding: 24px; }
      h1 { font-size: 30px; margin: 0 0 8px 0; }
      .eyebrow { color: #0a7ea8; font-size: 12px; font-weight: 700; margin-bottom: 6px; }
      .hint { color: #5f6368; margin: 0 0 14px 0; }
      .hint.ready { color: #0a7ea8; font-weight: 700; }
      .card { background-color: #ffffff; border: 1px solid #dedee4; border-radius: 14px; padding: 20px; }
      input { display: block; width: 100%; height: 40px; border: 1px solid #b8c4d4; border-radius: 8px; padding: 8px 10px; font-size: 15px; margin-bottom: 10px; }
      button { display: block; width: 100%; height: 44px; border: 0; border-radius: 10px; font-size: 16px; font-weight: 700; margin-top: 10px; }
      button:disabled { background-color: #c7d2e0; color: #5c6b80; }
      button:enabled { background-color: #0b5fff; color: #ffffff; }
      .result { color: #0b5fff; font-weight: 700; margin: 12px 0 0 0; min-height: 22px; }
    </style></head><body><div class="wrap">
      <div class="eyebrow">OFFLINE SAMPLE · QUICKJS</div>
      <h1>Sign in</h1>
      <p class="hint" id="hint">Static placeholder</p>
      <div class="card">
        <input id="email" type="email" placeholder="you@example.com">
        <button id="submit" type="button" disabled>Sign in</button>
        <p id="result" class="result"></p>
      </div>
    </div><script>
      var email = document.getElementById('email');
      var submit = document.getElementById('submit');
      var result = document.getElementById('result');
      var hint = document.getElementById('hint');
      document.addEventListener('DOMContentLoaded', function () {
        hint.textContent = 'QuickJS ran before load';
      });
      email.addEventListener('input', function () {
        submit.disabled = email.value.indexOf('@') < 0;
      });
      submit.addEventListener('click', function () {
        result.textContent = 'Signed in as ' + email.value;
      });
      fetch('http://127.0.0.1/private').then(function () {
        result.textContent = 'unexpected fetch';
      }).catch(function () {});
      setTimeout(function () { hint.className = 'hint ready'; }, 100);
    </script></body></html>`;
    const loginCss = '';
    const openRc = sessionOpen(loginHtml, 'https://example.com/login', 520, 380);
    check(openRc === 0, `qt_session_open returned ${openRc}`);
    let status = sessionStatus();
    check(status.errors.length === 0, `QuickJS session errors: ${JSON.stringify(status.errors)}`);
    check(status.pendingFetches.length === 0, `private fetch must not be queued: ${JSON.stringify(status.pendingFetches)}`);
    const before = sessionRender(loginCss, 520, 380, 0);
    check(countBlue(before) === 0, `disabled button should not be blue (got ${countBlue(before)} blue pixels)`);
    check(before.width === 520 && before.height === 380, 'unexpected session viewport');

    const inputRc = sessionInputId('email', 'ada@example.com');
    check(inputRc === 0, `qt_session_input_id returned ${inputRc}`);
    status = sessionStatus();
    check(status.dirty === true, 'input handler should mark the DOM dirty');
    check(status.errors.length === 0, `QuickJS input errors: ${JSON.stringify(status.errors)}`);
    const afterTyping = sessionRender(loginCss, 520, 380, 0);
    check(framesDiffer(before, afterTyping), 'input handler did not repaint the enabled button');
    const blueAfter = countBlue(afterTyping);
    check(blueAfter > 5000, `enabled button should paint many blue pixels, got ${blueAfter}`);

    engine.qt_session_tick(Date.now() + 1000);
    status = sessionStatus();
    check(status.dirty === true, 'timer with a DOM change should mark the page dirty');
    const afterTimer = sessionRender(loginCss, 520, 380, 0);
    check(framesDiffer(afterTyping, afterTimer), 'timer class change did not repaint');
    engine.qt_session_tick(Date.now() + 5000);
    status = sessionStatus();
    check(status.dirty === false, 'timer tick without DOM change must not mark the page dirty');

    const clickRc = sessionClickId('submit');
    check(clickRc === 0, `qt_session_click_id returned ${clickRc}`);
    status = sessionStatus();
    check(status.dirty === true, 'click handler should mark the DOM dirty');
    check(status.errors.length === 0, `QuickJS click errors: ${JSON.stringify(status.errors)}`);
    const afterClick = sessionRender(loginCss, 520, 380, 0);
    check(framesDiffer(afterTimer, afterClick), 'click handler did not update the script-driven result');
    check(blueAfter > 0, 'enabled button should stay blue');
    engine.qt_session_close();

    const summary = `wasm smoke OK: ${(bytes.length / 1024 / 1024).toFixed(2)} MB, ${exportNames.size} exports, 1 import (QuickJS clock), ${page.commands} commands on smoke page, ${dark} text pixels, QuickJS login session ${blueAfter} blue button pixels`;
    if (problems.length === 0) console.log(summary);
  } catch (err) {
    problems.push(`smoke render failed: ${err instanceof Error ? err.message : err}`);
  }
}

if (problems.length > 0) {
  console.error(`wasm check failed for ${path.relative(root, wasmPath) || wasmPath}:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
