// WASM demo controller: loads real pages through the privacy proxy, hands
// them to the Rust engine + QuickJS worker and paints the returned RGBA frame.

import './demo.css';
import { WASM_SAMPLES, type WasmSample } from './samples';
import { proxyFetch, fetchTextResource, QuadError } from '../lib/network';

interface ScriptErrorInfo {
  kind: string;
  message: string;
}

interface PendingFetch {
  id: number;
  url: string;
  kind: string;
}

interface SessionStatus {
  dirty: boolean;
  stopped: string | null;
  errors: ScriptErrorInfo[];
  pendingFetches: PendingFetch[];
  focused: number | null;
  clockMs: number;
}

interface FrameMessage {
  type: 'frame';
  id: number;
  width: number;
  height: number;
  contentHeight: number;
  commandCount: number;
  elapsedMs: number;
  pixels: ArrayBuffer;
  status?: SessionStatus;
}

type WorkerReply =
  | { type: 'ready'; bytes: number }
  | { type: 'error'; id?: number; message: string }
  | { type: 'status'; id: number; status: SessionStatus }
  | FrameMessage;

const SAMPLE_BASE_URL = 'https://example.com/';

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
}

const canvas = byId<HTMLCanvasElement>('viewport');
const ctx = canvas.getContext('2d', { alpha: false });
const stage = byId<HTMLDivElement>('stage');
const statusEl = byId<HTMLDivElement>('status');
const noteEl = byId<HTMLDivElement>('script-note');
const metaEl = byId<HTMLDivElement>('page-meta');
const scrollEl = byId<HTMLDivElement>('scroll-readout');
const urlForm = byId<HTMLFormElement>('url-form');
const urlInput = byId<HTMLInputElement>('url-input');
const loadBtn = byId<HTMLButtonElement>('load-btn');
const sampleBar = byId<HTMLDivElement>('samples');
const workerBadge = byId<HTMLSpanElement>('worker-badge');

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

let ready = false;
let hasSession = false;
let hasPageScripts = false;
let pageFocused = false;
let currentCss = '';
let currentTitle = '';
let currentSource = '';
let scrollY = 0;
let contentHeight = 0;
let viewHeight = 0;
let inflight = false;
let dirty = false;
let nextId = 0;
let currentRequestId = 0;
let loadAbort: AbortController | null = null;
let resizeTimer = 0;
let lastWidth = 0;
let wheelRaf = 0;
let tickTimer = 0;

function setStatus(text: string, kind: 'info' | 'error' | 'ok' = 'info'): void {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
}

function setMeta(width: number, height: number, content: number, commands: number, ms: number): void {
  const maxScroll = Math.max(0, Math.round(content - height));
  metaEl.textContent = `${width} × ${height} px · page ${Math.round(content)} px tall · ${commands} paint commands · ${ms.toFixed(1)} ms in worker`;
  scrollEl.textContent = `scroll ${Math.round(scrollY)} / ${maxScroll}`;
}

function updateScrollReadout(): void {
  const max = Math.max(0, Math.round(contentHeight - viewHeight));
  scrollEl.textContent = `scroll ${Math.round(scrollY)} / ${max}`;
}

function renderSize(): { width: number; height: number } {
  const stageRect = stage.getBoundingClientRect();
  const width = Math.max(320, Math.min(1100, Math.floor(stageRect.width || 900)));
  const height = Math.max(420, Math.min(720, Math.round(width * 0.66)));
  return { width, height };
}

function requestRender(): void {
  if (!ready || !hasSession) return;
  if (inflight) {
    dirty = true;
    return;
  }
  const { width, height } = renderSize();
  viewHeight = height;
  const max = Math.max(0, contentHeight - height);
  if (scrollY > max) scrollY = max;
  inflight = true;
  currentRequestId = ++nextId;
  lastWidth = width;
  worker.postMessage({
    type: 'render',
    id: currentRequestId,
    css: currentCss,
    width,
    height,
    scrollY,
  });
}

function showFrame(msg: FrameMessage): void {
  if (!ctx) throw new Error('Canvas 2D is not available.');
  const pixels = new Uint8ClampedArray(msg.pixels);
  const image = new ImageData(pixels, msg.width, msg.height);
  if (canvas.width !== msg.width || canvas.height !== msg.height) {
    canvas.width = msg.width;
    canvas.height = msg.height;
  }
  ctx.putImageData(image, 0, 0);
  contentHeight = msg.contentHeight;
  viewHeight = msg.height;
  const max = Math.max(0, contentHeight - viewHeight);
  if (scrollY > max) scrollY = max;
  setMeta(msg.width, msg.height, msg.contentHeight, msg.commandCount, msg.elapsedMs);
}

function describeScriptErrors(status: SessionStatus): string {
  if (status.stopped) return `Script stopped: ${status.stopped}`;
  if (status.errors.length > 0) return `Script notice: ${status.errors[status.errors.length - 1].message}`;
  if (status.focused !== null) return 'Page input focused. Type on the keyboard to send input events.';
  if (hasPageScripts) return 'QuickJS page scripts active.';
  return '';
}

function handleStatus(status: SessionStatus): void {
  pageFocused = status.focused !== null;
  const note = describeScriptErrors(status);
  noteEl.hidden = note.length === 0;
  noteEl.textContent = note;
  for (const request of status.pendingFetches) {
    void deliverScriptFetch(request);
  }
}

async function deliverScriptFetch(request: PendingFetch): Promise<void> {
  const signal = loadAbort?.signal;
  const messageId = ++nextId;
  try {
    const res = await proxyFetch(request.url, signal, { credentials: 'same-origin' });
    const status = Number(res.headers.get('x-quadton-upstream-status') || res.status) || 200;
    let body = await res.text();
    if (body.length > 512 * 1024) body = body.slice(0, 512 * 1024);
    if (signal?.aborted) return;
    worker.postMessage({
      type: 'fetch-result',
      id: messageId,
      requestId: request.id,
      ok: true,
      status,
      body,
      error: '',
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError' || signal?.aborted) return;
    const message = err instanceof QuadError ? err.message : err instanceof Error ? err.message : 'The request failed.';
    worker.postMessage({
      type: 'fetch-result',
      id: messageId,
      requestId: request.id,
      ok: false,
      status: 0,
      body: '',
      error: message,
    });
  }
}

worker.onmessage = (event: MessageEvent<WorkerReply>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'ready') {
    ready = true;
    workerBadge.textContent = `WASM + QuickJS · ${(msg.bytes / 1024 / 1024).toFixed(2)} MB`;
    workerBadge.dataset.state = 'ready';
    setStatus('Rust engine and QuickJS loaded in the Web Worker.', 'info');
    showSample(WASM_SAMPLES[0]);
    return;
  }
  if (msg.type === 'error') {
    if (msg.id !== undefined && msg.id === currentRequestId) inflight = false;
    setStatus(msg.message, 'error');
    if (dirty) {
      dirty = false;
      requestRender();
    }
    return;
  }
  if (msg.type === 'status') {
    handleStatus(msg.status);
    return;
  }
  if (msg.type === 'frame') {
    if (msg.id === currentRequestId) inflight = false;
    try {
      showFrame(msg);
      if (msg.status) handleStatus(msg.status);
      if (msg.id === currentRequestId) {
        setStatus(`Rendered ${currentTitle || 'page'} with the Rust engine and QuickJS (${msg.elapsedMs.toFixed(1)} ms).`, 'ok');
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not paint the frame.', 'error');
    }
    if (dirty) {
      dirty = false;
      requestRender();
    }
  }
};

worker.onerror = (event) => {
  inflight = false;
  setStatus(`Web Worker error: ${event.message || 'failed to start'}`, 'error');
};

// ---------------------------------------------------------------------------
// Samples and session opening
// ---------------------------------------------------------------------------

function setActiveSample(id: string): void {
  for (const btn of sampleBar.querySelectorAll<HTMLButtonElement>('button[data-sample]')) {
    btn.setAttribute('aria-pressed', btn.dataset.sample === id ? 'true' : 'false');
  }
}

function openSession(html: string, css: string, baseUrl: string, scripts: { url: string; code: string }[]): void {
  if (!ready) return;
  hasSession = true;
  hasPageScripts = /<script\b/i.test(html);
  pageFocused = false;
  currentCss = css;
  scrollY = 0;
  contentHeight = 0;
  dirty = false;
  const { width, height } = renderSize();
  viewHeight = height;
  lastWidth = width;
  inflight = true;
  currentRequestId = ++nextId;
  worker.postMessage({
    type: 'open',
    id: currentRequestId,
    html,
    baseUrl,
    css,
    scripts,
    width,
    height,
    scrollY,
  });
}

function showSample(sample: WasmSample): void {
  if (!ready) return;
  loadAbort?.abort();
  loadAbort = null;
  loadBtn.disabled = false;
  loadBtn.textContent = 'Load via proxy';
  currentTitle = sample.label;
  currentSource = `offline sample · ${sample.note}`;
  setActiveSample(sample.id);
  setStatus(`Opening “${sample.label}” with the Rust engine and QuickJS…`, 'info');
  openSession(sample.html, '', SAMPLE_BASE_URL, []);
}

for (const sample of WASM_SAMPLES) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sample-btn';
  btn.dataset.sample = sample.id;
  btn.textContent = sample.label;
  btn.title = sample.note;
  btn.setAttribute('aria-pressed', 'false');
  btn.addEventListener('click', () => showSample(sample));
  sampleBar.appendChild(btn);
}

// ---------------------------------------------------------------------------
// Live pages through the privacy proxy
// ---------------------------------------------------------------------------

function extractStylesheets(html: string, baseUrl: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: string[] = [];
  for (const link of Array.from(doc.querySelectorAll('link[rel]'))) {
    const rel = (link.getAttribute('rel') || '').toLowerCase().split(/\s+/);
    if (!rel.includes('stylesheet')) continue;
    if (link.hasAttribute('disabled')) continue;
    const href = (link.getAttribute('href') || '').trim();
    if (!href || href.startsWith('data:') || href.startsWith('javascript:')) continue;
    let abs = '';
    try {
      abs = new URL(href, baseUrl).href;
    } catch {
      continue;
    }
    if (!/^https?:/i.test(abs)) continue;
    if (!out.includes(abs)) out.push(abs);
    if (out.length >= 8) break;
  }
  return out;
}

function extractScripts(html: string, baseUrl: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: string[] = [];
  for (const script of Array.from(doc.querySelectorAll('script[src]'))) {
    const kind = (script.getAttribute('type') || '').split(';')[0].trim().toLowerCase();
    const classic =
      kind === '' ||
      kind === 'text/javascript' ||
      kind === 'application/javascript' ||
      kind === 'text/ecmascript' ||
      kind === 'application/ecmascript';
    if (!classic) continue;
    const src = (script.getAttribute('src') || '').trim();
    if (!src) continue;
    let abs = '';
    try {
      abs = new URL(src, baseUrl).href;
    } catch {
      continue;
    }
    if (!/^https?:/i.test(abs)) continue;
    if (!out.includes(abs)) out.push(abs);
    if (out.length >= 8) break;
  }
  return out;
}

function documentTitle(html: string, fallback: string): string {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const title = (doc.querySelector('title')?.textContent || '').trim().replace(/\s+/g, ' ');
    if (title) return title.slice(0, 100);
    const h1 = (doc.querySelector('h1')?.textContent || '').trim().replace(/\s+/g, ' ');
    if (h1) return h1.slice(0, 100);
  } catch {
    // fall back to hostname
  }
  return fallback;
}

function friendlyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  return 'https:' + '//' + trimmed;
}

async function loadLivePage(raw: string): Promise<void> {
  const target = friendlyUrl(raw);
  if (!/^https?:\/\//i.test(target)) {
    setStatus('Enter an http:// or https:// address.', 'error');
    return;
  }
  loadAbort?.abort();
  const controller = new AbortController();
  loadAbort = controller;
  loadBtn.disabled = true;
  loadBtn.textContent = 'Loading…';
  setActiveSample('');
  setStatus(`Fetching ${target} through /api/proxy…`, 'info');
  try {
    // Same-origin cookies let protected preview deployments authenticate to /api/proxy;
    // the proxy still forwards no cookies upstream.
    const res = await proxyFetch(target, controller.signal, { credentials: 'same-origin' });
    if (controller.signal.aborted) return;
    let finalUrl = target;
    const finalHeader = res.headers.get('x-quadton-final-url');
    if (finalHeader) {
      try {
        finalUrl = decodeURIComponent(finalHeader);
      } catch {
        finalUrl = target;
      }
    }
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (contentType && contentType !== 'text/html' && contentType !== 'application/xhtml+xml' && contentType !== 'text/plain') {
      throw new QuadError('unsupported_type', `The proxy returned ${contentType}. Only HTML pages can be rendered in this demo.`);
    }
    const html = await res.text();
    if (controller.signal.aborted) return;
    if (!html.trim()) throw new QuadError('upstream_error', 'The page was empty.');
    const sheets = extractStylesheets(html, finalUrl);
    let css = '';
    if (sheets.length > 0) {
      setStatus(`Fetching ${sheets.length} linked stylesheet${sheets.length === 1 ? '' : 's'} through /api/proxy…`, 'info');
      const parts = await Promise.all(sheets.map((href) => fetchTextResource(href, controller.signal, { credentials: 'same-origin' })));
      if (controller.signal.aborted) return;
      css = parts.filter((part) => part.trim().length > 0).join('\n');
    }
    const scriptUrls = extractScripts(html, finalUrl);
    const scripts: { url: string; code: string }[] = [];
    if (scriptUrls.length > 0) {
      setStatus(`Fetching ${scriptUrls.length} linked script${scriptUrls.length === 1 ? '' : 's'} through /api/proxy…`, 'info');
      const codes = await Promise.all(
        scriptUrls.map((url) =>
          fetchTextResource(url, controller.signal, { credentials: 'same-origin' }).catch(() => ''),
        ),
      );
      if (controller.signal.aborted) return;
      for (let i = 0; i < scriptUrls.length; i += 1) {
        const code = codes[i];
        if (code && code.trim().length > 0) scripts.push({ url: scriptUrls[i], code });
      }
    }
    let host = finalUrl;
    try {
      host = new URL(finalUrl).hostname;
    } catch {
      // keep URL
    }
    currentTitle = documentTitle(html, host);
    currentSource = finalUrl;
    urlInput.value = finalUrl;
    setStatus(`Rendering ${currentTitle} (${html.length.toLocaleString()} chars${css ? `, ${css.length.toLocaleString()} chars CSS` : ''}) with QuickJS…`, 'info');
    openSession(html, css, finalUrl, scripts);
    loadBtn.disabled = false;
    loadBtn.textContent = 'Load via proxy';
  } catch (err) {
    if ((err as Error).name === 'AbortError' || controller.signal.aborted) return;
    const message = err instanceof QuadError ? err.message : err instanceof Error ? err.message : 'The page could not be loaded.';
    setStatus(message, 'error');
    loadBtn.disabled = false;
    loadBtn.textContent = 'Load via proxy';
  }
}

urlForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void loadLivePage(urlInput.value);
});

// ---------------------------------------------------------------------------
// Page input, scrolling and resizing
// ---------------------------------------------------------------------------

canvas.addEventListener('click', (event) => {
  if (!ready || !hasSession) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const { width, height } = renderSize();
  const x = (event.clientX - rect.left) * (width / rect.width);
  const y = (event.clientY - rect.top) * (height / rect.height);
  worker.postMessage({ type: 'click', id: ++nextId, x, y, scrollY });
});

stage.addEventListener(
  'wheel',
  (event) => {
    if (contentHeight <= viewHeight) return;
    event.preventDefault();
    let dy = event.deltaY;
    if (event.deltaMode === 1) dy *= 18;
    else if (event.deltaMode === 2) dy *= viewHeight;
    const max = Math.max(0, contentHeight - viewHeight);
    const next = Math.max(0, Math.min(max, scrollY + dy));
    if (next === scrollY) return;
    scrollY = next;
    updateScrollReadout();
    if (wheelRaf) return;
    wheelRaf = requestAnimationFrame(() => {
      wheelRaf = 0;
      requestRender();
    });
  },
  { passive: false },
);

window.addEventListener('keydown', (event) => {
  if (document.activeElement === urlInput) return;
  const mod = event.ctrlKey || event.metaKey;
  if (pageFocused && !mod && !event.altKey && event.key.length === 1) {
    event.preventDefault();
    worker.postMessage({ type: 'text', id: ++nextId, text: event.key });
    return;
  }
  const page = Math.max(120, viewHeight || 600);
  let dy = 0;
  if (event.key === 'PageDown' || event.key === ' ') dy = page * 0.88;
  else if (event.key === 'PageUp') dy = -page * 0.88;
  else if (event.key === 'Home') dy = -contentHeight;
  else if (event.key === 'End') dy = contentHeight;
  else if (event.key === 'ArrowDown') dy = 48;
  else if (event.key === 'ArrowUp') dy = -48;
  if (!dy || contentHeight <= viewHeight) return;
  event.preventDefault();
  const max = Math.max(0, contentHeight - viewHeight);
  scrollY = Math.max(0, Math.min(max, scrollY + dy));
  updateScrollReadout();
  requestRender();
});

const observer = typeof ResizeObserver !== 'undefined'
  ? new ResizeObserver(() => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = 0;
        if (!ready || !hasSession) return;
        const { width } = renderSize();
        if (width !== lastWidth) requestRender();
      }, 120);
    })
  : null;
observer?.observe(stage);

tickTimer = window.setInterval(() => {
  if (!ready || !hasSession) return;
  worker.postMessage({ type: 'tick', id: ++nextId, nowMs: Date.now() });
}, 250);

window.addEventListener('beforeunload', () => {
  loadAbort?.abort();
  if (tickTimer) window.clearInterval(tickTimer);
  worker.terminate();
});

setActiveSample('login');
noteEl.hidden = true;
setStatus('Starting the Rust + QuickJS WebAssembly worker…', 'info');
worker.postMessage({
  type: 'init',
  wasmUrl: new URL('/wasm/quadton_engine.wasm', window.location.origin).toString(),
});
