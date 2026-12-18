// WASM demo controller: loads real pages through the privacy proxy, hands
// them to the Rust engine worker and paints the returned RGBA frame.

import './demo.css';
import { WASM_SAMPLES, type WasmSample } from './samples';
import { proxyFetch, fetchTextResource, QuadError } from '../lib/network';

interface RenderedMessage {
  type: 'rendered';
  id: number;
  width: number;
  height: number;
  contentHeight: number;
  commandCount: number;
  elapsedMs: number;
  pixels: ArrayBuffer;
}

type WorkerReply =
  | { type: 'ready'; bytes: number }
  | { type: 'error'; id?: number; message: string }
  | RenderedMessage;

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
}

const canvas = byId<HTMLCanvasElement>('viewport');
const ctx = canvas.getContext('2d', { alpha: false });
const stage = byId<HTMLDivElement>('stage');
const statusEl = byId<HTMLDivElement>('status');
const metaEl = byId<HTMLDivElement>('page-meta');
const scrollEl = byId<HTMLDivElement>('scroll-readout');
const urlForm = byId<HTMLFormElement>('url-form');
const urlInput = byId<HTMLInputElement>('url-input');
const loadBtn = byId<HTMLButtonElement>('load-btn');
const sampleBar = byId<HTMLDivElement>('samples');
const workerBadge = byId<HTMLSpanElement>('worker-badge');

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

let ready = false;
let currentHtml = '';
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
  if (!ready || !currentHtml) return;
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
    html: currentHtml,
    css: currentCss,
    width,
    height,
    scrollY,
  });
}

function showFrame(msg: RenderedMessage): void {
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

worker.onmessage = (event: MessageEvent<WorkerReply>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'ready') {
    ready = true;
    workerBadge.textContent = `WASM ready · ${(msg.bytes / 1024 / 1024).toFixed(2)} MB`;
    workerBadge.dataset.state = 'ready';
    setStatus('Rust engine loaded in the Web Worker. Rendering the offline article…', 'info');
    requestRender();
    return;
  }
  if (msg.type === 'error') {
    if (msg.id !== undefined) {
      inflight = false;
      if (dirty) {
        dirty = false;
        requestRender();
      }
    }
    setStatus(msg.message, 'error');
    return;
  }
  if (msg.type === 'rendered') {
    inflight = false;
    if (msg.id === currentRequestId) {
      try {
        showFrame(msg);
        setStatus(`Rendered ${currentTitle || 'page'} with the Rust engine (${msg.elapsedMs.toFixed(1)} ms).`, 'ok');
      } catch (err) {
        setStatus(err instanceof Error ? err.message : 'Could not paint the frame.', 'error');
      }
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
// Samples
// ---------------------------------------------------------------------------

function setActiveSample(id: string): void {
  for (const btn of sampleBar.querySelectorAll<HTMLButtonElement>('button[data-sample]')) {
    btn.setAttribute('aria-pressed', btn.dataset.sample === id ? 'true' : 'false');
  }
}

function showSample(sample: WasmSample): void {
  loadAbort?.abort();
  loadAbort = null;
  loadBtn.disabled = false;
  loadBtn.textContent = 'Load via proxy';
  currentHtml = sample.html;
  currentCss = '';
  currentTitle = sample.label;
  currentSource = `offline sample · ${sample.note}`;
  scrollY = 0;
  contentHeight = 0;
  dirty = false;
  setActiveSample(sample.id);
  setStatus(`Rendering “${sample.label}” locally with the Rust engine…`, 'info');
  requestRender();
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
    let host = finalUrl;
    try {
      host = new URL(finalUrl).hostname;
    } catch {
      // keep URL
    }
    currentHtml = html;
    currentCss = css;
    currentTitle = documentTitle(html, host);
    currentSource = finalUrl;
    scrollY = 0;
    contentHeight = 0;
    dirty = false;
    urlInput.value = finalUrl;
    setStatus(`Rendering ${currentTitle} (${html.length.toLocaleString()} chars${css ? `, ${css.length.toLocaleString()} chars CSS` : ''})…`, 'info');
    requestRender();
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
// Scrolling and resizing
// ---------------------------------------------------------------------------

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
        if (!ready || !currentHtml) return;
        const { width } = renderSize();
        if (width !== lastWidth) requestRender();
      }, 120);
    })
  : null;
observer?.observe(stage);

window.addEventListener('beforeunload', () => {
  loadAbort?.abort();
  worker.terminate();
});

// Start the engine and show the offline article as the first frame.
setActiveSample('article');
currentHtml = WASM_SAMPLES[0].html;
currentCss = '';
currentTitle = WASM_SAMPLES[0].label;
setStatus('Starting the Rust WebAssembly worker…', 'info');
worker.postMessage({
  type: 'init',
  wasmUrl: new URL('/wasm/quadton_engine.wasm', window.location.origin).toString(),
});
