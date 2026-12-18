// Web Worker host for the Quadton Rust engine compiled to WebAssembly.
// It owns the wasm instance, calls the C ABI and returns RGBA frames to the page.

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
}

type Incoming =
  | { type: 'init'; wasmUrl: string }
  | { type: 'render'; id: number; html: string; css: string; width: number; height: number; scrollY: number };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Incoming>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

const encoder = new TextEncoder();
let engine: EngineExports | null = null;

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

async function init(wasmUrl: string): Promise<void> {
  const response = await fetch(wasmUrl, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`Could not load the WebAssembly module (HTTP ${response.status}).`);
  }
  const bytes = await response.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  engine = instance.exports as unknown as EngineExports;
  if (typeof engine.qt_render !== 'function' || !(engine.memory instanceof WebAssembly.Memory)) {
    throw new Error('The WebAssembly module does not export the Quadton ABI.');
  }
  scope.postMessage({ type: 'ready', bytes: bytes.byteLength });
}

function render(msg: Extract<Incoming, { type: 'render' }>): void {
  if (!engine) throw new Error('The engine is not ready yet.');
  const html = writeString(msg.html);
  const css = msg.css.trim().length > 0 ? writeString(msg.css) : { ptr: 0, len: 0 };
  try {
    const started = performance.now();
    const rc = engine.qt_render(html.ptr, html.len, css.ptr, css.len, msg.width, msg.height, msg.scrollY);
    const elapsedMs = performance.now() - started;
    if (rc !== 0) throw new Error('The engine could not lay out this document.');
    const width = engine.qt_width();
    const height = engine.qt_height();
    const contentHeight = engine.qt_content_height();
    const commandCount = engine.qt_command_count();
    const ptr = engine.qt_pixel_ptr();
    const len = engine.qt_pixel_len();
    if (!ptr || len !== width * height * 4) throw new Error('The engine returned an invalid frame.');
    const pixels = new Uint8Array(engine.memory.buffer, ptr, len).slice();
    scope.postMessage(
      {
        type: 'rendered',
        id: msg.id,
        width,
        height,
        contentHeight,
        commandCount,
        elapsedMs,
        pixels: pixels.buffer,
      },
      [pixels.buffer],
    );
  } finally {
    if (html.len > 0) engine.qt_free(html.ptr, html.len);
    if (css.len > 0) engine.qt_free(css.ptr, css.len);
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
  if (msg.type === 'render') {
    try {
      render(msg);
    } catch (err: unknown) {
      scope.postMessage({
        type: 'error',
        id: msg.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
