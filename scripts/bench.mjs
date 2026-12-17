#!/usr/bin/env node
// Engine benchmark in Node against the built engine (packages/engine/dist).
// Usage: npm run build && npm run bench

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The engine source uses extensionless imports for bundlers, so bundle it in memory
// with esbuild (already installed for Vite) instead of importing tsc output in Node.
const bundled = await build({
  entryPoints: [path.join(root, 'packages/engine/src/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  write: false,
  logLevel: 'silent',
});
const code = bundled.outputFiles[0].text;
const { renderHTML, walkElements } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

function sections(n) {
  const rows = [];
  for (let s = 0; s < n; s++) {
    rows.push(`<h2>Section ${s + 1}: rendering at speed</h2>`);
    rows.push(`<p>Paragraph <b>${s + 1}</b> with <a href="quadton://gallery">a link</a>, <code>inline code</code> and enough words to wrap across several lines in the article column so line breaking and paint commands are exercised for real.</p>`);
    for (let p = 0; p < 3; p++) {
      rows.push(`<p>The engine tokenizes HTML, parses it into a DOM, resolves the CSS cascade, lays out block and inline boxes and produces a flat list of paint commands. This paragraph adds real text to the benchmark document, with numbers like ${s * 17 + p}.</p>`);
    }
    rows.push(`<ul><li>Tokenizer item ${s}</li><li>Parser item ${s}</li><li>Layout item ${s}</li></ul>`);
    rows.push(`<div class="cards">${[0, 1, 2].map((c) => `<div class="card"><span class="tag">Card ${c + 1}</span><h3>Flex child</h3><p>Flexbox row with wrapping, gaps and borders for section ${s + 1}.</p></div>`).join('')}</div>`);
    rows.push(`<table><thead><tr><th>Stage</th><th>Work</th><th>Budget</th></tr></thead><tbody><tr><td>Parse</td><td>${s + 1}</td><td>4 ms</td></tr><tr><td>Style</td><td>${s + 1}</td><td>4 ms</td></tr><tr><td>Layout</td><td>${s + 1}</td><td>8 ms</td></tr><tr><td>Paint</td><td>${s + 1}</td><td>2 ms</td></tr></tbody></table>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>Benchmark document</title><style>
  html, body { margin: 0; padding: 0; background-color: #f5f5f7; }
  body { color: #1d1d1f; font-family: system-ui, Arial, sans-serif; font-size: 16px; line-height: 1.6; }
  .wrap { max-width: 820px; margin: 0 auto; padding: 24px; }
  h2 { font-size: 22px; margin: 26px 0 8px 0; }
  p { margin: 0 0 12px 0; }
  a { color: #0a7fc2; text-decoration: none; }
  .cards { display: flex; flex-wrap: wrap; gap: 12px; margin: 12px 0; }
  .card { flex: 1 1 220px; background-color: #ffffff; border: 1px solid #e3e3e8; border-radius: 14px; padding: 14px; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; }
  th, td { text-align: left; padding: 7px 9px; border-bottom: 1px solid #e3e3e8; font-size: 14px; }
  </style></head><body><div class="wrap"><h1>Benchmark document</h1>${rows.join('')}</div></body></html>`;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const html = sections(12);
const opts = { viewportWidth: 1200, viewportHeight: 800 };
const first = renderHTML(html, opts);
let nodes = 0;
walkElements(first.document, () => {
  nodes++;
});
const runs = { parse: [], style: [], layout: [], paint: [], total: [] };
for (let i = 0; i < 7; i++) {
  const out = renderHTML(html, opts);
  runs.parse.push(out.timings.parseMs);
  runs.style.push(out.timings.styleMs);
  runs.layout.push(out.timings.layoutMs);
  runs.paint.push(out.timings.paintMs);
  runs.total.push(out.timings.totalMs);
}
const r = (v) => median(v);
const contentHeight = Math.round(first.layout.contentHeight);
const fmt = (n) => `${n.toFixed(2)} ms`;

console.log('Quadton engine benchmark (Node ' + process.version + ', median of 7 runs)');
console.log(`Input: ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB HTML, ${nodes} DOM elements, ${first.commands.length} paint commands`);
console.log('');
console.log(`  parse   ${fmt(r(runs.parse))}`);
console.log(`  style   ${fmt(r(runs.style))}`);
console.log(`  layout  ${fmt(r(runs.layout))}`);
console.log(`  paint   ${fmt(r(runs.paint))}`);
console.log(`  total   ${fmt(r(runs.total))}`);
console.log(`  content height ${contentHeight} px at a 1200 px viewport`);
console.log('');

// Shell bundle size (built app assets).
const assetsDir = path.join(root, 'packages/app/dist/assets');
if (fs.existsSync(assetsDir)) {
  let jsRaw = 0;
  let jsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;
  for (const f of fs.readdirSync(assetsDir)) {
    const buf = fs.readFileSync(path.join(assetsDir, f));
    if (f.endsWith('.js')) {
      jsRaw += buf.length;
      jsGzip += zlib.gzipSync(buf, { level: 9 }).length;
    } else if (f.endsWith('.css')) {
      cssRaw += buf.length;
      cssGzip += zlib.gzipSync(buf, { level: 9 }).length;
    }
  }
  console.log('Shell bundle (packages/app/dist/assets):');
  console.log(`  JavaScript  ${(jsRaw / 1024).toFixed(1)} KB raw, ${(jsGzip / 1024).toFixed(1)} KB gzip`);
  console.log(`  CSS         ${(cssRaw / 1024).toFixed(1)} KB raw, ${(cssGzip / 1024).toFixed(1)} KB gzip`);
  console.log('');
}
console.log('Node timings exclude browser text measurement and canvas drawing. Browser numbers are on quadton://bench.');
