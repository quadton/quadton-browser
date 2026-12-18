// Web Worker host for the Quadton Rust engine and QuickJS page scripts
// compiled to WebAssembly. It owns the wasm instance, opens scripted page
// sessions, calls the C ABI and returns RGBA frames plus script status.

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

interface EngineExports {
  memory: WebAssembly.Memory;
  qt_alloc(size: number): number;
  qt_free(ptr: number, size: number): void;
  qt_render(
    htmlPtr: number,
    htmlLen: number,
    cssPtr: number,
    cssLen: number,
    width: number,
    height: number,
    scrollY: number,
  ): number;
  qt_pixel_ptr(): number;
  qt_pixel_len(): number;
  qt_width(): number;
  qt_height(): number;
  qt_content_height(): number;
  qt_command_count(): number;
  qt_session_open(
    htmlPtr: number,
    htmlLen: number,
    basePtr: number,
    baseLen: number,
    scriptsPtr: number,
    scriptsLen: number,
    width: number,
    height: number,
    scrollY: number,
    nowMs: number,
  ): number;
  qt_session_render(cssPtr: number, cssLen: number, width: number, height: number, scrollY: number): number;
  qt_session_tick(nowMs: number): number;
  qt_session_click(x: number, y: number, scrollY: number): number;
  qt_session_input_text(ptr: number, len: number): number;
  qt_session_deliver_fetch(
    id: number,
    ok: number,
    status: number,
    bodyPtr: number,
    bodyLen: number,
    errorPtr: number,
    errorLen: number,
  ): number;
  qt_session_status_ptr(): number;
  qt_session_status_len(): number;
  qt_session_close(): void;
}

type Incoming =
  | { type: 'init'; wasmUrl: string }
  | {
      type: 'open';
      id: number;
      html: string;
      baseUrl: string;
      css: string;
      scripts: { url: string; code: string }[];
      width: number;
      height: number;
      scrollY: number;
    }
  | { type: 'render'; id: number; css: string; width: number; height: number; scrollY: number }
  | { type: 'click'; id: number; x: number; y: number; scrollY: number }
  | { type: 'text'; id: number; text: string }
  | { type: 'tick'; id: number; nowMs: number }
  | {
      type: 'fetch-result';
      id: number;
      requestId: number;
      ok: boolean;
      status: number;
      body: string;
      error: string;
    };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Incoming>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let engine: EngineExports | null = null;

interface SessionState {
  css: string;
  width: number;
  height: number;
  scrollY: number;
  lastStatus: SessionStatus | null;
}
let session: SessionState | null = null;

function writeString(text: string): { ptr: number; len: number } {
  if (!engine) return { ptr: 0, len: 0 };
  const bytes = encoder.encode(text);
  const len = bytes.length;
  if (len === 0) return { ptr: 0, len: 0 };
  const ptr = engine.qt_alloc(len);
  if (!ptr) throw new Error('The wasm engine could not allocate memory.');
  new Uint8Array(engine.memory.buffer, ptr, len).set(bytes);
  return { ptr, len };
}

function readStatus(): SessionStatus {
  if (!engine) throw new Error('The engine is not ready yet.');
  const len = engine.qt_session_status_len();
  const ptr = engine.qt_session_status_ptr();
  if (!len || !ptr) {
    return { dirty: false, stopped: null, errors: [], pendingFetches: [], focused: null, clockMs: 0 };
  }
  const bytes = new Uint8Array(engine.memory.buffer, ptr, len).slice();
  try {
    return JSON.parse(decoder.decode(bytes)) as SessionStatus;
  } catch {
    return { dirty: false, stopped: null, errors: [], pendingFetches: [], focused: null, clockMs: 0 };
  }
}

function buildFrame(id: number, elapsedMs: number, status: SessionStatus | null): Record<string, unknown> {
  if (!engine) throw new Error('The engine is not ready yet.');
  const width = engine.qt_width();
  const height = engine.qt_height();
  const contentHeight = engine.qt_content_height();
  const commandCount = engine.qt_command_count();
  const ptr = engine.qt_pixel_ptr();
  const len = engine.qt_pixel_len();
  if (!ptr || len !== width * height * 4) throw new Error('The engine returned an invalid frame.');
  const pixels = new Uint8Array(engine.memory.buffer, ptr, len).slice();
  const message: Record<string, unknown> = {
    type: 'frame',
    id,
    width,
    height,
    contentHeight,
    commandCount,
    elapsedMs,
    pixels: pixels.buffer,
  };
  if (status) message.status = status;
  return message;
}

function postFrame(id: number, elapsedMs: number, status: SessionStatus | null): void {
  const frame = buildFrame(id, elapsedMs, status);
  scope.postMessage(frame, [frame.pixels as ArrayBuffer]);
}

function renderCurrent(css: string, width: number, height: number, scrollY: number): number {
  if (!engine) throw new Error('The engine is not ready yet.');
  const c = css.trim().length > 0 ? writeString(css) : { ptr: 0, len: 0 };
  const started = performance.now();
  try {
    const rc = engine.qt_session_render(c.ptr, c.len, width, height, scrollY);
    const elapsedMs = performance.now() - started;
    if (rc !== 0) throw new Error('The engine could not lay out this document.');
    return elapsedMs;
  } finally {
    if (c.len > 0) engine.qt_free(c.ptr, c.len);
  }
}

async function init(wasmUrl: string): Promise<void> {
  const response = await fetch(wasmUrl, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`Could not load the WebAssembly module (HTTP ${response.status}).`);
  }
  const bytes = await response.arrayBuffer();
  const imports = {
    env: {
      // rquickjs on wasm imports a clock for Date.now/new Date; QuickJS itself
      // runs inside the wasm sandbox with no other host functions.
      __rquickjs_host_now_us: () => Date.now() * 1000,
    },
  };
  const { instance } = await WebAssembly.instantiate(bytes, imports);
  engine = instance.exports as unknown as EngineExports;
  if (typeof engine.qt_render !== 'function' || !(engine.memory instanceof WebAssembly.Memory)) {
    throw new Error('The WebAssembly module does not export the Quadton ABI.');
  }
  if (typeof engine.qt_session_open !== 'function') {
    throw new Error('The WebAssembly module does not export the QuickJS session ABI.');
  }
  scope.postMessage({ type: 'ready', bytes: bytes.byteLength });
}

function openPage(msg: Extract<Incoming, { type: 'open' }>): void {
  if (!engine) throw new Error('The engine is not ready yet.');
  engine.qt_session_close();
  const html = writeString(msg.html);
  const base = writeString(msg.baseUrl);
  const scriptsText = msg.scripts.length > 0 ? writeString(JSON.stringify(msg.scripts)) : { ptr: 0, len: 0 };
  try {
    const rc = engine.qt_session_open(
      html.ptr,
      html.len,
      base.ptr,
      base.len,
      scriptsText.ptr,
      scriptsText.len,
      msg.width,
      msg.height,
      msg.scrollY,
      Date.now(),
    );
    if (rc !== 0) {
      const status = readStatus();
      throw new Error(status.stopped || 'Could not start the page script engine.');
    }
  } finally {
    if (html.len > 0) engine.qt_free(html.ptr, html.len);
    if (base.len > 0) engine.qt_free(base.ptr, base.len);
    if (scriptsText.len > 0) engine.qt_free(scriptsText.ptr, scriptsText.len);
  }
  session = { css: msg.css, width: msg.width, height: msg.height, scrollY: msg.scrollY, lastStatus: null };
  const elapsedMs = renderCurrent(msg.css, msg.width, msg.height, msg.scrollY);
  const status = readStatus();
  session.lastStatus = status;
  postFrame(msg.id, elapsedMs, status);
}

function afterAction(id: number, started: number): void {
  if (!engine || !session) throw new Error('No page session is open.');
  const status = readStatus();
  session.lastStatus = status;
  if (status.dirty) {
    const renderStarted = performance.now();
    const elapsedMs = renderCurrent(session.css, session.width, session.height, session.scrollY);
    status.dirty = false;
    postFrame(id, renderStarted ? elapsedMs : performance.now() - started, status);
  } else {
    scope.postMessage({ type: 'status', id, status });
  }
}

function handle(msg: Incoming): void {
  if (msg.type === 'init') return;
  if (!engine) throw new Error('The engine is not ready yet.');
  if (msg.type === 'open') {
    openPage(msg);
    return;
  }
  if (!session) throw new Error('No page session is open.');
  const started = performance.now();
  if (msg.type === 'render') {
    session.css = msg.css;
    session.width = msg.width;
    session.height = msg.height;
    session.scrollY = msg.scrollY;
    const elapsedMs = renderCurrent(msg.css, msg.width, msg.height, msg.scrollY);
    postFrame(msg.id, elapsedMs, null);
    return;
  }
  if (msg.type === 'click') {
    session.scrollY = msg.scrollY;
    engine.qt_session_click(msg.x, msg.y, msg.scrollY);
    afterAction(msg.id, started);
    return;
  }
  if (msg.type === 'text') {
    const text = writeString(msg.text);
    try {
      if (text.len > 0) engine.qt_session_input_text(text.ptr, text.len);
    } finally {
      if (text.len > 0) engine.qt_free(text.ptr, text.len);
    }
    afterAction(msg.id, started);
    return;
  }
  if (msg.type === 'tick') {
    engine.qt_session_tick(msg.nowMs);
    const status = readStatus();
    session.lastStatus = status;
    if (status.dirty) {
      const renderStarted = performance.now();
      const elapsedMs = renderCurrent(session.css, session.width, session.height, session.scrollY);
      status.dirty = false;
      postFrame(msg.id, elapsedMs, status);
    } else if (status.pendingFetches.length > 0 || status.errors.length > 0 || status.stopped || status.focused !== null) {
      scope.postMessage({ type: 'status', id: msg.id, status });
    }
    return;
  }
  if (msg.type === 'fetch-result') {
    const body = msg.ok ? writeString(msg.body) : { ptr: 0, len: 0 };
    const error = !msg.ok ? writeString(msg.error || 'The request failed.') : { ptr: 0, len: 0 };
    try {
      engine.qt_session_deliver_fetch(
        msg.requestId,
        msg.ok ? 1 : 0,
        msg.status,
        body.ptr,
        body.len,
        error.ptr,
        error.len,
      );
    } finally {
      if (body.len > 0) engine.qt_free(body.ptr, body.len);
      if (error.len > 0) engine.qt_free(error.ptr, error.len);
    }
    afterAction(msg.id, started);
    void started;
  }
}

scope.onmessage = (event: MessageEvent<Incoming>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'init') {
    init(msg.wasmUrl).catch((err: unknown) => {
      scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    });
    return;
  }
  try {
    handle(msg);
  } catch (err: unknown) {
    scope.postMessage({
      type: 'error',
      id: 'id' in msg ? msg.id : undefined,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
