# Architecture

Quadton Browser is a TypeScript monorepo with two packages and one shared proxy core.

```
packages/engine   @quadton/engine   pure rendering engine (no DOM, no browser globals, no network)
packages/app      @quadton/app      browser shell (plain TypeScript + CSS, bundled by Vite)
server/           proxy-core.mjs    shared fetch proxy logic (Node http/https + dns)
                  proxy-server.mjs  local server: static dist + /api/proxy + /api/health
api/proxy.rs      Vercel Rust serverless proxy (milestone 1; v1 used api/proxy.js around proxy-core.mjs)
```


## Rust engine rewrite (milestone 3)

`rewrite/rust-engine` adds the Rust engine crates and the Tauri 2 desktop shell. The TypeScript desktop UI
is UI only and calls Rust commands through Tauri IPC. Production stays on the v1 TypeScript engine until
the cutover milestone; see [docs/PLAN.md](PLAN.md).

```
crates/quadton-html          streaming HTML parser and entities
crates/quadton-dom           document tree and DOM operations
crates/quadton-css           tokens, parser, selectors, cascade and computed styles
crates/quadton-text          embedded bitmap font metrics and glyph masks (ASCII 32-126)
crates/quadton-layout        box tree, block/inline/flex/table and positioned layout
crates/quadton-paint         layout -> paint command list
crates/quadton-render        software RGBA8 rasterizer (AA rounded rects, gradients, glyphs, opacity, clips)
crates/quadton-engine        shared render pipeline: title, link boxes, find matches and highlights
crates/quadton-scripts       QuickJS page script host via rquickjs (native + WASM): DOM, events, timers, fetch queue, watchdog
crates/quadton-wasm          C ABI WebAssembly module (cdylib) wrapping quadton-engine
crates/quadton-privacy       proxy URL/IP/header/content-type policy and blocklist
crates/quadton-net           Rust fetch client and fetch proxy core
crates/quadton-store         SQLite local store (rusqlite bundled): settings, history, bookmarks
crates/quadton-desktop-core  Tauri-independent desktop browser core (load, CSS, render, scroll, find, store, extension CSS/fetch)
crates/quadton-contracts     generated TypeScript contract types
src-tauri/                   Tauri 2 host crate (quadton-desktop), commands, window config and icons
api/proxy.rs                 Vercel Rust serverless proxy
packages/app/desktop.html    desktop shell entry loaded by the Tauri window
packages/app/src/desktop    UI-only TypeScript shell (tabs, omnibox, panels, themes, bridge, icons)
packages/app/src/extensions TypeScript extension API, manifest/policy, host, worker sandbox and sample extension
packages/app/src/wasm       demo controller, Web Worker wasm host and offline samples
packages/app/wasm-demo.html  public demo page at /wasm-demo.html
packages/app/public/wasm/quadton_engine.wasm  committed prebuilt module served with the demo
```

Desktop flow:

```
desktop.html + src/desktop/* (UI only)
        │  Tauri IPC invoke (bridge.ts)
        ▼
src-tauri commands (desktop_load_page, desktop_frame, desktop_find, desktop_scroll_page,
                   desktop_pump_page, desktop_click_page, desktop_input_text,
                   desktop_set_extension_css, desktop_extension_fetch,
                   desktop_* history/bookmarks/settings)
        │
        ▼
quadton-desktop-core
  ├─ quadton-privacy validate_target_url + quadton-net ReqwestFetcher (redirects re-validated)
  ├─ linked CSS extraction (max 8) through the same Rust fetcher
  ├─ quadton-engine render_document (native HTML/CSS/layout/paint/rasterize)
  ├─ quadton-scripts QuickJS session per tab (DOM, events, timers, public fetch through quadton-net)
  ├─ extension CSS merged into render/click/find; extension_fetch uses privacy checks + quadton-net
  ├─ per-tab page cache (resolution, scroll, find, raw RGBA frame)
  └─ quadton-store (SQLite in OS app data dir; private tabs skip history and bookmarks)
```

The UI receives raw RGBA frames for `desktop_frame` and paints them on a canvas in the Tauri webview.
Address-bar input is normalised in TypeScript; web URLs go to Rust for validation and fetching. History,
bookmarks and settings are read and changed in SQLite through Rust commands. The window uses a CSP with
`default-src 'self'`, no `unsafe-eval`, `connect-src ipc: http://ipc.localhost` only and
`worker-src 'self'` for the extension sandbox. The Tauri crate is
compiled in the CI `desktop` job after installing WebKitGTK/GTK libraries; the pure crates are tested
without a display.

WASM demo flow: `demo.ts` fetches live pages and linked stylesheets only through `proxyFetch` /
`fetchTextResource` (`/api/proxy`), or picks an offline sample. It sends HTML, combined CSS, viewport size
and scroll offset to `worker.ts`. The worker owns the WebAssembly instance, writes strings with `qt_alloc`, opens a QuickJS page session with
`qt_session_open`, renders with `qt_session_render` and handles clicks, typed text and timer ticks through
the session ABI. Pending public script fetches are delivered with `qt_session_deliver_fetch`; the demo
resolves them only through `/api/proxy`. The worker copies the RGBA frame from `qt_pixel_ptr`/`qt_pixel_len`,
frees buffers with `qt_free` and transfers the pixel buffer back. The page paints the frame with `ImageData`
on a canvas; wheel and keyboard scrolling re-render at the new `scroll_y`. The legacy `qt_render` ABI is
kept for simple pages. The worker uses only same-origin module and asset fetches. CSP adds
`'wasm-unsafe-eval'` in `script-src` and `worker-src 'self'`; the SPA rewrite in `vercel.json` excludes
`wasm-demo.html` and `/wasm/`.

Milestone 4 embeds QuickJS via `rquickjs` (native and WASM) in `quadton-scripts` with DOM bindings, events,
timers, proxy-only fetch/XHR, dirty relayout/repaint, sandbox limits and a timeout/kill watchdog. The module
imports only the QuickJS wall clock (`env.__rquickjs_host_now_us`). Details are in [docs/PLAN.md](PLAN.md).

## Extensions (milestone 5)

Extensions stay TypeScript. `packages/app/src/extensions/` holds the manifest types/validator, author API,
permission and CSS/storage policy, `ExtensionHost` and `extension-worker.ts`; Vite compiles each extension
module into a JS ES module chunk. `ExtensionHost` creates one module Web Worker per extension and enforces
permissions, storage limits, CSS sanitization and network policy on the main thread as well as in the worker.
The worker removes direct network, storage and worker globals before extension code loads; extension code
only sees the `QuadtonExtensionApi` object (`commands`, `contentStyles`, `storage`, `network`, `tabs`).
`network.fetch` sends an RPC to the host, so the web app routes it through `/api/proxy` and the desktop shell
through `desktop_extension_fetch` (Rust privacy checks + `quadton-net`). CSS from `contentStyles` is
sanitized and passed to `PageView.setExtensionCss` (web) or `desktop_set_extension_css` (desktop), which
merges it into engine rendering and repaints open pages. The sample "Reading Tint" extension uses a toolbar
command, injected CSS and storage; its enabled state persists in localStorage in the web app and in memory
for the session in the desktop UI. Extension workers use dynamic `import()` instead of `eval`, so they run
under the web CSP (`worker-src 'self'`, no `unsafe-eval`) and the Tauri CSP (`worker-src 'self'`).

## Engine (`packages/engine`)

The engine is backend-agnostic. It never touches `document`, `window`, canvases, networks or the file system; `scripts/lint.mjs` enforces this. Text measurement and image decoding are injected by the host.

Pipeline (`RenderSession.render`):

1. **HTML tokenizer** (`html/tokenizer.ts`) – streaming tokenizer with states for tags, attributes, comments, doctype, raw-text elements (`script`, `style`, `textarea`, `title`) and character references.
2. **HTML parser** (`html/parser.ts`) – tree builder with implicit close rules (`p`, `li`, `dt/dd`, table parts), void elements, raw-text handling and error recovery. Produces a `QDocument` of `QElement`, `QText`, `QComment` nodes (`dom.ts`) with a small DOM API (`querySelector`, `querySelectorAll`, `classList`, `children`, `textContent`, `cloneNode`).
3. **CSS tokenizer, values and parser** (`css/tokenizer.ts`, `css/values.ts`, `css/properties.ts`, `css/parser.ts`) – rules, at-rules (`@media`), declarations, shorthand expansion (`margin`, `padding`, `border`, `flex`, `gap`, `background`, `font`, ...), colours, lengths, percentages, `calc()`, custom properties and `var()`.
4. **Selectors and cascade** (`css/selectors.ts`, `css/cascade.ts`) – type, class, id, attribute, descendant/child/sibling combinators, selector lists, specificity and source order; inheritance; user-agent stylesheet; `@media` evaluation including `prefers-color-scheme`; computed values normalized to strings (for example `rgb(...)`, `700`, pixel values).
5. **Box tree and layout** (`layout/build.ts`, `layout/layout.ts`, `layout/types.ts`) – builds boxes from styled elements, resolves `display` (block, inline, inline-block, inline-flex, list-item, table parts, none), lays out block flow with margin collapsing, inline formatting with line breaking and text fragments, atomic inlines (images, controls, inline-blocks), lists, tables (`colspan`, `border-collapse`, `border-spacing`), flex rows/columns with wrapping, grow/shrink, gaps and alignment, and absolute/fixed positioning. Results: `Box` tree, `boxes`, `positioned`, `boxForElement`, `contentHeight`.
6. **Paint** (`paint/paint.ts`) – flattens the layout into `PaintCommand` values: `fillRect` (with optional corner radii), `drawText`, `drawImage` (fill or cover), `clip`, `restore`, `pushTransform`, `popTransform`; adds find-in-page highlights; wraps fixed boxes in a scroll transform.
7. **Hit testing, find and reader** (`paint/hit.ts`, `reader.ts`) – `hitTest` maps a page coordinate to the deepest element, `findInLayout` returns text rectangles, `extractReader` picks the main article block and `buildReaderPage` wraps it in a clean engine-rendered document.

Public API (`index.ts`): `renderHTML`, `renderToCommands`, `layoutHTML`, `paintOnly`, `RenderSession`, `collectResourceRequests`, plus all module exports.

## Shell (`packages/app`)

- `src/main.ts` – mounts `BrowserApp`.
- `src/app.ts` – the controller: shell DOM, tabs (history entries per tab, private flag), omnibox and suggestions, find bar, popovers (privacy shield, menu), command palette, landing screen, keyboard shortcuts, theme application, actions from engine-rendered pages, downloads, blocklist updates.
- `src/viewer/page-view.ts` – one canvas-backed page per tab:
  - loads internal pages/demos from `src/pages/*`, or web pages via `proxyFetch` + streaming reader loop into a `RenderSession`;
  - draws `PaintCommand`s on a canvas with `ctx.setTransform(dpr * zoom)` and `ctx.translate(0, -scrollY)`;
  - custom scrollbar, wheel/keyboard scrolling, resize-observer relayout, zoom per origin;
  - CSS `<link>` and image fetching through the proxy with blocklist and permission checks, document-order image queue, lazy loading below the fold;
  - overlays DOM `<button>` elements on engine elements that carry `data-action` (positions come from `layout.boxForElement`), and hit-tests anchors with `hitTest`;
  - error pages, plain-text pages, direct image view, downloads, reader toggle, find in page, theme refresh.
- `src/viewer/renderer.ts` – canvas backend for paint commands and canvas text measurement.
- `src/state/store.ts` – persistent state in `localStorage` under `quadton.browser.v1` with debounced saves: settings, quick links, bookmarks, history (max 600), downloads list (max 100), counters (global and per site with blocked host names), zoom, permissions, custom blocklist domains. Private tabs never call mutating store methods.
- `src/lib/` – `url.ts` (input normalization, HTTPS upgrade, internal URLs, formatting), `blocklist.ts` (bundled list, hosts parser, subdomain matcher), `network.ts` (proxy client, streaming reader, binary download, image decode), `storage.ts` (safe storage wrapper with in-memory fallback).
- `src/pages/internal.ts` – engine HTML for settings, history, bookmarks, downloads, privacy report, site data, gallery, about, shortcuts, error pages, text view, image viewer, download page. `src/pages/demos.ts` – offline demo pages with inline SVG artwork.
- `src/ui/` – DOM helpers and inline SVG icons, new-tab view, benchmark view.
- `src/styles.css` – shell styling with CSS custom properties for the two themes.

Data flow for a web page:

```
omnibox / link / suggestion
        │
        ▼
BrowserApp.navigate(url) ──► tab.entries (history stack) ──► PageView.load(url)
                                                               │
                       https-first upgrade, scheme check       │
                       blocklist check for subresources        ▼
                                               GET /api/proxy?url=…
                                                               │
                       proxy validates URL, resolves DNS, pins address, fetches
                                                               │
                       stream HTML chunks ──► RenderSession.push ──► render (throttled) ──► canvas
                                                               │
                       after finish: collect CSS + images ──► addStylesheet / addImage ──► re-render
```

Static internal pages use the same engine pipeline synchronously. Their `data-action` attributes (for example `toggle:blockAds`, `theme:dark`, `history:remove:<id>`) are sent back to `BrowserApp.handleAction`, which updates the store and calls `PageView.refreshTheme()` to rebuild the page HTML.

## Fetch proxy (`server/proxy-core.mjs`)

`createProxyHandler({ limits, fetchUpstream, allowedOrigins })` returns an async `(req, res)` handler used by both the Node server and the Vercel function.

Request checks, in order:

1. Method must be `GET`.
2. `Origin`, when present, must match the request `Host`, be a localhost origin, or be listed in `allowedOrigins`.
3. `url` query parameter must pass `validateTargetUrl`: absolute `http:`/`https:` URL, no username/password, port 80 or 443 only (and the right port for the scheme), length limit, no whitespace or `%` in the host. Literal IPs must be public. Blocked host names, blocked suffixes (`.local`, `.internal`, `.localhost`, `.lan`, ...) and single-label hosts are rejected.
4. `fetchUpstream` performs the request with Node `http`/`https` and a custom DNS `lookup`: every resolved address is checked with `isPrivateIp`; any private, loopback, link-local, CGNAT, multicast, reserved, documentation, IPv4-mapped, NAT64 or 6to4-embedded private address fails closed (`blocked_private`). The connection is pinned to the first validated address.
5. Redirects (up to 5) are followed manually and every hop is re-validated.
6. Response size is capped (4 MB general, 2 MB textual) and the overall request has a 10 s timeout.
7. Content type must be on the allowlist (HTML, XHTML, CSS, plain text, XML, JSON, common images, fonts, PDF, ZIP, octet-stream).
8. Upstream headers are discarded. The browser receives only: normalized content type, content length, `cache-control: no-store`, `x-content-type-options: nosniff`, `referrer-policy: no-referrer`, a sandboxing CSP (`default-src 'none'; style-src 'unsafe-inline'; sandbox`), `cross-origin-resource-policy: same-origin`, `x-quadton-proxy: 1`, plus `x-quadton-upstream-status` and `x-quadton-final-url`.
9. Errors are JSON `{ error, message }` with `x-quadton-error` and the status from `ERROR_STATUS` (400/403/405/413/415/502/504/508).

Upstream request headers are fixed by `buildRequestHeaders()`: Quadton user agent, conservative `accept`, `accept-language: en;q=0.9`, `accept-encoding: identity`, `dnt: 1`, `sec-gpc: 1`, no-cache hints. No cookies, no referer, no client headers are forwarded.

## Build and bundle

- Engine: `tsc -p packages/engine/tsconfig.build.json` to `packages/engine/dist` (ES2022 modules, declarations, source maps).
- App: Vite 5 with `@quadton/engine` aliased to the engine source so the engine is tree-shaken into the app bundle. Output: one JS file, one CSS file, `index.html`, brand assets and the web manifest.
- The legacy web shell entry has no runtime dependency other than the engine; the engine has none. The desktop shell entry (`desktop.html`) adds `@tauri-apps/api` for typed IPC calls to the Rust backend, and is bundled as a separate Vite input.

## Browser support

Evergreen Chromium, Firefox and Safari with Canvas 2D, `createImageBitmap` (with an `<img>` fallback), ES2020 modules, `ResizeObserver` and CSS custom properties. The shell runs entirely on the client; there is no server-side rendering of the browser UI.
