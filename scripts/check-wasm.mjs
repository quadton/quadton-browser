#!/usr/bin/env node
// Smoke test for the compiled Quadton WASM module. Runs with plain Node:
// verifies the module has no imports, exports the engine ABI and rasterizes
// real HTML to RGBA pixels. Pass a path to test another build artifact.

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
check(imports.length === 0, `module has unexpected imports: ${imports.map((i) => i.module + '.' + i.name).join(', ')}`);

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
];
for (const name of requiredExports) check(exportNames.has(name), `module is missing export ${name}`);

let engine = null;
if (problems.length === 0) {
  try {
    const instance = new WebAssembly.Instance(module, {});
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

    const summary = `wasm smoke OK: ${(bytes.length / 1024 / 1024).toFixed(2)} MB, ${exportNames.size} exports, 0 imports, ${page.commands} commands on smoke page, ${dark} text pixels`;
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
