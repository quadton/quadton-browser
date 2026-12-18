#!/usr/bin/env node
// Repository lint: architectural rules and privacy guarantees that a type checker
// cannot enforce. Runs with plain Node, no dependencies.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const notes = [];

function walk(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
      out.push(...walk(p, exts));
    } else if (exts.some((e) => entry.name.endsWith(e))) {
      out.push(p);
    }
  }
  return out;
}

function rel(p) {
  return path.relative(root, p).split(path.sep).join('/');
}

function stripComments(src) {
  // Drop whole-line comments only (//, /*, and JSDoc * lines). Inline strings and
  // regex literals such as "*/*" are left untouched so checks see real code.
  return src
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
    .join('\n');
}

function report(file, line, rule, message) {
  problems.push(`${rel(file)}:${line}: [${rule}] ${message}`);
}

function lineOf(src, index) {
  return src.slice(0, index).split('\n').length;
}

// ---------------------------------------------------------------------------
// 1. Engine stays free of DOM and browser code
// ---------------------------------------------------------------------------
const engineSrc = walk(path.join(root, 'packages/engine/src'), ['.ts']);
if (engineSrc.length === 0) problems.push('packages/engine/src: no source files found');

const DOM_RULES = [
  [/(?<![.\w$])document\s*\./, 'DOM access (document.)'],
  [/(?<![.\w$])window\s*\./, 'browser global (window.)'],
  [/(?<![.\w$])navigator\s*\./, 'browser global (navigator.)'],
  [/\blocalStorage\b/, 'browser storage (localStorage)'],
  [/\bsessionStorage\b/, 'browser storage (sessionStorage)'],
  [/\bXMLHttpRequest\b/, 'network API (XMLHttpRequest)'],
  [/\bHTMLElement\b/, 'DOM type (HTMLElement)'],
  [/\bDOMParser\b/, 'DOM parser (DOMParser)'],
  [/\brequestAnimationFrame\b/, 'browser API (requestAnimationFrame)'],
  [/\bgetContext\s*\(/, 'canvas access (getContext)'],
  [/\bnew\s+Image\s*\(/, 'browser image API (new Image)'],
  [/\bfetch\s*\(/, 'network call (fetch)'],
  [/\bfrom\s+['"][^'"]*\/app\//, 'engine must not import app code'],
  [/\bfrom\s+['"](?!\.)[^'"]+['"]/, 'engine must not import external packages'],
];

for (const file of engineSrc) {
  const raw = fs.readFileSync(file, 'utf8');
  const src = stripComments(raw);
  for (const [re, label] of DOM_RULES) {
    const m = re.exec(src);
    if (m) {
      // Allow type-only imports of nothing here; all listed patterns are runtime code.
      report(file, lineOf(src, m.index), 'engine-purity', `engine source must not use ${label}`);
    }
  }
}

// The engine must not ship a network stack.
for (const file of walk(path.join(root, 'packages/engine/src'), ['.ts'])) {
  const src = stripComments(fs.readFileSync(file, 'utf8'));
  if (/\bnode:(http|https|net|dns|fs)\b/.test(src)) report(file, 1, 'engine-purity', 'engine must not use Node network or file modules');
}

// ---------------------------------------------------------------------------
// 2. External network access only through our own proxy
// ---------------------------------------------------------------------------
const appSrc = walk(path.join(root, 'packages/app/src'), ['.ts']);
if (appSrc.length === 0) problems.push('packages/app/src: no source files found');

const FETCH_ALLOWED = new Set([
  'packages/app/src/lib/network.ts',
  'packages/app/src/viewer/page-view.ts',
  'packages/app/src/wasm/worker.ts', // same-origin fetch of /wasm/quadton_engine.wasm
]);
// The extension API and worker declare a `fetch` method and block dangerous
// globals by name; they never call the browser's direct fetch API.
const EXTENSION_SANDBOX_FILES = new Set([
  'packages/app/src/extensions/api.ts',
  'packages/app/src/extensions/extension-worker.ts',
]);
for (const file of appSrc) {
  const src = stripComments(fs.readFileSync(file, 'utf8'));
  const iframeUse = /<iframe\b|createElement\(\s*['"]iframe['"]\s*\)|['"]iframe['"]\s*:/i.exec(src);
  if (iframeUse && !FETCH_ALLOWED.has(rel(file))) {
    report(file, lineOf(src, iframeUse.index), 'no-iframe', 'the app must not use iframes');
  }
  const m = /\bfetch\s*\(/.exec(src);
  if (m && !FETCH_ALLOWED.has(rel(file)) && !EXTENSION_SANDBOX_FILES.has(rel(file))) {
    report(file, lineOf(src, m.index), 'proxy-only', 'network calls belong in lib/network.ts, the viewer image loader or the wasm worker module fetch');
  }
  if (/\bWebSocket\b|\bEventSource\b|\bsendBeacon\b/.test(src)) {
    if (!EXTENSION_SANDBOX_FILES.has(rel(file))) {
      report(file, 1, 'no-telemetry', 'websockets, event streams and beacons are not allowed');
    }
  }
  const analytics = /\b(google-analytics|googletagmanager|mixpanel|posthog|amplitude|segment\.io|sentry\.io|fullstory|hotjar|datadog)\b/i.exec(src);
  if (analytics) {
    // The blocklist is the one place where tracker domains may appear, as data.
    const isBlocklist = rel(file) === 'packages/app/src/lib/blocklist.ts';
    if (!isBlocklist) report(file, lineOf(src, analytics.index), 'no-telemetry', `analytics provider reference (${analytics[1]})`);
  }
}

// Every URL literal in app/engine source must be on the allowlist.
const URL_ALLOW = [
  'www.w3.org', // SVG namespace in demo artwork
  'html.duckduckgo.com', // search fallback (through the proxy)
  'adaway.org', // optional blocklist update source (through the proxy)
  'raw.githubusercontent.com', // optional blocklist update source (through the proxy)
  'github.com/quadton/quadton-browser', // project link shown in UI text
  'openapi.vercel.sh', // schema id in vercel.json (not in src)
  'example.com', // placeholder text in forms and docs
  'example.org',
  'localhost', // proxy health instructions in docs/UI
  '127.0.0.1',
];
for (const file of [...appSrc, ...engineSrc]) {
  const src = stripComments(fs.readFileSync(file, 'utf8'));
  for (const m of src.matchAll(/https?:\/\/[^\s'"`)<>\\)]+/g)) {
    const url = m[0];
    if (!URL_ALLOW.some((host) => url.includes(host))) {
      report(file, lineOf(src, m.index), 'url-allowlist', `unexpected URL literal ${url}`);
    }
  }
}

// The proxy handler itself must never send cookies/referer upstream.
const proxySrc = stripComments(fs.readFileSync(path.join(root, 'server/proxy-core.mjs'), 'utf8'));
if (!/dnt:\s*'1'/.test(proxySrc) || !/sec-gpc.*'1'/.test(proxySrc)) {
  problems.push("server/proxy-core.mjs: upstream headers must include dnt: 1 and sec-gpc: 1");
}
if (/\bcookie\s*:/i.test(proxySrc)) {
  problems.push('server/proxy-core.mjs: proxy must never send a Cookie header');
}

// ---------------------------------------------------------------------------
// 3. Brand assets and required files
// ---------------------------------------------------------------------------
const REQUIRED = [
  'brand/icon.svg',
  'brand/icon-512.png',
  'brand/icon-192.png',
  'brand/icon-180.png',
  'brand/icon-32.png',
  'brand/wordmark.svg',
  'brand/wordmark-light.svg',
  'brand/banner-light.svg',
  'brand/banner-dark.svg',
  'packages/app/public/brand/icon.svg',
  'packages/app/public/brand/icon-512.png',
  'packages/app/public/brand/banner-dark.svg',
  'packages/app/index.html',
  'packages/app/wasm-demo.html',
  'packages/app/desktop.html',
  'packages/app/src/desktop/main.ts',
  'packages/app/src/desktop/bridge.ts',
  'packages/app/src/desktop/desktop.css',
  'packages/app/src/extensions/types.ts',
  'packages/app/src/extensions/api.ts',
  'packages/app/src/extensions/manifest.ts',
  'packages/app/src/extensions/policy.ts',
  'packages/app/src/extensions/extension-host.ts',
  'packages/app/src/extensions/extension-worker.ts',
  'packages/app/src/extensions/sample/manifest.ts',
  'packages/app/src/extensions/sample/extension.ts',
  'packages/app/test/extensions.test.ts',
  'packages/app/vitest.config.ts',
  'crates/quadton-engine/src/lib.rs',
  'crates/quadton-scripts/src/lib.rs',
  'crates/quadton-scripts/src/bootstrap.js',
  'crates/quadton-store/src/lib.rs',
  'crates/quadton-desktop-core/src/lib.rs',
  'src-tauri/Cargo.toml',
  'src-tauri/tauri.conf.json',
  'src-tauri/src/lib.rs',
  'src-tauri/icons/32x32.png',
  'src-tauri/icons/128x128.png',
  'src-tauri/icons/128x128@2x.png',
  'src-tauri/icons/icon.png',
  'packages/app/public/manifest.webmanifest',
  'packages/app/public/wasm/quadton_engine.wasm',
  'crates/quadton-text/src/lib.rs',
  'crates/quadton-layout/src/lib.rs',
  'crates/quadton-paint/src/lib.rs',
  'crates/quadton-render/src/lib.rs',
  'crates/quadton-wasm/src/lib.rs',
  'scripts/build-wasm.mjs',
  'scripts/check-wasm.mjs',
  'docs/PLAN.md',
  'api/proxy.rs',
  'server/proxy-server.mjs',
  'vercel.json',
  '.github/workflows/ci.yml',
  '.github/workflows/release.yml',
  '.github/release-notes.md',
  'scripts/collect-release-assets.mjs',
  'LICENSE',
  'README.md',
  'docs/ARCHITECTURE.md',
  'docs/PRIVACY.md',
  'docs/ROADMAP.md',
  'docs/BENCHMARKS.md',
];
for (const f of REQUIRED) {
  if (!fs.existsSync(path.join(root, f))) problems.push(`${f}: required file is missing`);
}

const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const appHeaders = vercel.headers.find((h) => h.source === '/((?!api/).*)');
const csp = appHeaders?.headers.find((h) => h.key === 'content-security-policy')?.value || '';
if (!csp.includes("'wasm-unsafe-eval'")) problems.push("vercel.json: CSP script-src must allow 'wasm-unsafe-eval' for the WASM engine");
const spaRewrite = vercel.rewrites.find((r) => r.source.startsWith('/((?!api/'));
if (spaRewrite && !spaRewrite.source.includes('wasm-demo')) {
  problems.push('vercel.json: SPA rewrite must not catch /wasm-demo.html');
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (rootPkg.license !== 'MIT') problems.push('package.json: license must be MIT');
const appPkg = JSON.parse(fs.readFileSync(path.join(root, 'packages/app/package.json'), 'utf8'));
for (const dep of Object.keys(appPkg.dependencies || {})) {
  if (dep !== '@quadton/engine' && dep !== '@tauri-apps/api') {
    problems.push(`packages/app/package.json: unexpected runtime dependency ${dep}`);
  }
}

// Desktop frontend is UI only: it talks to Rust through the Tauri bridge and
// never imports the TypeScript engine, the Vercel proxy network layer or a
// browser fetch API.
for (const file of [...walk(path.join(root, 'packages/app/src/desktop'), ['.ts']), path.join(root, 'packages/app/desktop.html')]) {
  if (!fs.existsSync(file)) continue;
  const src = stripComments(fs.readFileSync(file, 'utf8'));
  if (/from\s+['"][^'"]*(@quadton\/engine|lib\/network|\/pages\/internal)[^'"]*['"]/.test(src)) {
    report(file, 1, 'desktop-ui-only', 'desktop UI must not import the engine, network layer or browser internal pages');
  }
  if (/\b(localStorage|sessionStorage|indexedDB)\b/.test(src)) {
    report(file, 1, 'desktop-ui-only', 'desktop state belongs in the Rust SQLite store, not web storage');
  }
}
const tauriConfPath = path.join(root, 'src-tauri/tauri.conf.json');
if (fs.existsSync(tauriConfPath)) {
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  const windowUrl = tauriConf.app?.windows?.[0]?.url;
  if (windowUrl !== 'desktop.html') problems.push('src-tauri/tauri.conf.json: main window must load desktop.html');
  const csp = tauriConf.app?.security?.csp || "";
  if (!csp.includes("default-src 'self'") || csp.includes('unsafe-eval')) {
    problems.push('src-tauri/tauri.conf.json: CSP must stay locked down without unsafe-eval');
  }
}
const desktopCss = fs.readFileSync(path.join(root, 'packages/app/src/desktop/desktop.css'), 'utf8');
for (const token of ['#F5F5F7', '#5AC8FA', '#FBD020', '#141416']) {
  if (!desktopCss.toUpperCase().includes(token.toUpperCase())) problems.push(`packages/app/src/desktop/desktop.css: missing brand colour ${token}`);
}

// Internal pages must be reachable from the engine-rendered shell.
const internalSrc = fs.readFileSync(path.join(root, 'packages/app/src/pages/internal.ts'), 'utf8');
for (const page of ['settings', 'history', 'bookmarks', 'downloads', 'privacy', 'gallery', 'about', 'shortcuts']) {
  if (!internalSrc.includes(`case '${page}'`)) problems.push(`packages/app/src/pages/internal.ts: missing internal page case '${page}'`);
}

// Landing page, banner and theme tokens are wired up.
const styles = fs.readFileSync(path.join(root, 'packages/app/src/styles.css'), 'utf8');
for (const token of ['#F5F5F7', '#5AC8FA', '#FBD020', '#141416']) {
  if (!styles.toUpperCase().includes(token.toUpperCase())) problems.push(`packages/app/src/styles.css: missing brand colour ${token}`);
}

if (notes.length) for (const n of notes) console.log(`note: ${n}`);
if (problems.length) {
  console.error(`lint failed with ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`lint OK: ${engineSrc.length} engine files, ${appSrc.length} app files, ${REQUIRED.length} required files, proxy privacy headers present.`);
