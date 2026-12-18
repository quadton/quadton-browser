# Rust engine rewrite plan

Quadton v1 (`main`, tag `v1.0.0-alpha.1`) is the frozen TypeScript engine and Node proxy. The rewrite on
`rewrite/rust-engine` moves the engine, networking, privacy, storage and OS work into Rust while the
frontend shell, UI and extensions stay TypeScript. Production stays on v1 until the cutover milestone.

## Ground rules

- **Rust owns the engine.** HTML/DOM, CSS, layout, paint, rasterization, networking, privacy, storage and
  OS integration live in `crates/quadton-*` and `api/proxy.rs`. No page content is rendered by the v1
  TypeScript engine once a milestone switches the shell over.
- **TypeScript owns the frontend and extensions.** The shell UI, accessibility overlays, settings views and
  extension authoring APIs stay TypeScript. The app has no runtime dependency other than the engine.
- **One milestone per turn.** Each milestone ends with tests, CI green, a working Vercel preview, and a
  report of what is on the branch and what is still off. No milestone starts work for a later one.
- **No Cloudflare or bot-challenge bypass, free tiers only, MIT licence.** No telemetry, accounts, paid APIs
  or keys in files or chat.
- **Production is untouched.** `main` and the production deployment stay on v1 until milestone 6 is
  accepted. Pushing to `rewrite/rust-engine` is allowed for milestone work.
- **Final release only with Bunny's approval.** Preparing a GitHub release is part of milestone 6, but
  publishing it must wait for an explicit "yes" from Bunny in a later turn.

## Milestones

| # | Name | Status | Main scope |
| --- | --- | --- | --- |
| 1 | Rust core + proxy | Done (`0de7653`) | `quadton-html`, `quadton-dom`, `quadton-css`, `quadton-privacy`, `quadton-net`, `quadton-contracts`, `api/proxy.rs`, generated TS contracts, captured v1 parity fixtures, CI Rust job. |
| 2 | Pixels + WASM | Done (`d778c66`) | `quadton-text`, `quadton-layout`, `quadton-paint`, `quadton-render`, `quadton-wasm`; prebuilt WASM artifact committed at `packages/app/public/wasm/quadton_engine.wasm` (rebuild with `npm run build:wasm`); Web Worker demo at `/wasm-demo.html` rendering offline samples and live pages fetched through `/api/proxy`; CSP `'wasm-unsafe-eval'`; Rust tests, WASM smoke check, CI. |
| 3 | Desktop shell + engine cutover | Done (`75e2d703`) | Tauri 2 desktop shell (`src-tauri`, package `quadton-desktop`) with the TypeScript frontend as UI only (`packages/app/desktop.html`, `packages/app/src/desktop/*`); shared native render pipeline crate `quadton-engine`; SQLite store crate `quadton-store`; Tauri-independent `quadton-desktop-core`; desktop loads use Rust `quadton-net` + `quadton-privacy` validation only; tabs, omnibox, find, private mode, history, bookmarks, settings and brand themes; `quadton-wasm` now wraps `quadton-engine`. |
| 4 | QuickJS page scripts | Done (`467ae5e`) | Embed QuickJS via `rquickjs` for page JavaScript, built natively and to WASM so desktop and the web demo run the same script engine. See below. |
| 5 | Extensions | Done (`d40775f`) | TypeScript extension manifest/API/loader and a sample extension (toolbar command + injected CSS) that runs in a Web Worker sandbox in the web app and desktop shell. Extension code has no direct network, storage or OS access; fetch goes through the shared privacy layer. |
| 6 | v3 cutover + release prep | Current | Merge the Rust rewrite into `main` so Vercel production serves the Rust engine and Rust proxy; build Tauri installers for Windows, macOS and Linux in GitHub Actions; attach them to a draft prerelease tagged `v3.0.0-alpha.1` with notes and the web demo link. Do **not** publish until Bunny says yes. |

## Milestone 6 scope (current)

- **Cutover**: merge `rewrite/rust-engine` into `main` with a merge commit. The frozen v1 engine
  `0deae2c2c5f89ecf8f0fd7b2fe4703a5ca15b4cb` stays on the `v1` branch and the `v1.0.0-alpha.1` tag; it is not
  moved or rewritten. `main` now builds the Rust engine, WASM demo, Tauri desktop shell and Rust proxy
  function on Vercel. The production deployment must serve the new WASM engine at `/wasm-demo.html` and the
  Rust proxy at `/api/proxy`. If Vercel fails for the Rust engine or Rust proxy, stop and report before any
  fallback such as Render (which needs Bunny's approval first).
- **Installers**: `.github/workflows/release.yml` builds Tauri bundles on GitHub Actions for Linux
  (`ubuntu-latest`), Windows (`windows-latest`) and macOS (`macos-latest`), collects them with
  `scripts/collect-release-assets.mjs`, and attaches them to a draft GitHub release. The release is created
  as a draft prerelease; publishing requires Bunny's approval.
- **Release notes**: `.github/release-notes.md` covers the Rust engine, QuickJS page scripts, Tauri desktop
  app, extensions and the web demo link, plus known limits (unsigned installers, no Cloudflare bypass, desktop
  not yet run in a real window, extension limits and session-only desktop extension storage).
- **Draft release**: tag `v3.0.0-alpha.1`, draft and prerelease, with the Windows, macOS and Linux installers
  attached. The release is left unpublished.
- **Checks**: `main` CI (Node, Rust and desktop jobs), production Vercel deployment status, production site
  checks (app load, WASM worker render, QuickJS scripts, `/api/proxy`), draft release asset inspection, and
  confirmation that `v1` / `v1.0.0-alpha.1` are unchanged.
- **Not in this milestone**: publishing the release, code-signing certificates/notarisation, Render fallback,
  and running the desktop window on a physical display in this container.

## Milestone 5 scope (done, `d40775f`)

- **TypeScript extension API and loader** (`packages/app/src/extensions/`): strict manifest validation
  (`manifest.ts`), author API types (`api.ts`), protocol and permission types (`types.ts`), privacy/CSS/storage
  policy (`policy.ts`), and `ExtensionHost` (`extension-host.ts`) with one sandboxed Web Worker per extension.
  Permissions are explicit: `commands`, `contentStyles`, `storage`, `network`, `tabs`. Every privileged call
  is checked in the worker and again on the main thread. Manifests with undeclared commands, unknown
  permissions, oversized fields or missing modules are rejected quietly.
- **Web Worker sandbox** (`extension-worker.ts`): the worker has no DOM access and removes direct network,
  storage and worker globals (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`,
  `indexedDB`, `caches`, `Worker`, `SharedWorker`, `BroadcastChannel`, `navigator`, `postMessage`, event
  listeners, `close`) before extension code loads. Extension modules are compiled TypeScript ES modules and
  loaded by dynamic `import()` without `eval`/`new Function`, so the web CSP needs no `unsafe-eval`.
  Injected CSS is sanitized (no `@import`, `javascript:` or `expression`, 32 KB cap); storage keys/values are
  bounded; command state is clamped. Network access requires the `network` permission and calls the host
  adapter, which uses `/api/proxy` in the web app and the Rust privacy checks + `quadton-net` in the desktop
  shell. Private/loopback hosts and non-http(s) schemes are rejected before any fetch.
- **Sample extension** (`sample/manifest.ts`, `sample/extension.ts`): "Reading Tint"
  (`sample.reading-tint`) adds a toolbar command (`toggle`) that injects warm CSS into engine-rendered pages
  and remembers its state in extension storage. It appears as a toolbar button, in the app menu and in the
  command palette; clicking it repaints the live canvas on/off, and the enabled state survives reload in the
  web app. `PageView` accepts extension CSS through `setExtensionCss` for both live and static sessions.
- **Desktop wiring**: `quadton-desktop-core` merges extension CSS into render, click hit-testing and find
  layout for every loaded page and applies it to new pages; `set_extension_css` rerenders open pages.
  `extension_fetch` validates with `quadton-privacy` and reads text responses through the Rust fetcher
  (512 KB text cap). Tauri commands `desktop_set_extension_css` and `desktop_extension_fetch` back the
  desktop shell, which runs the same `ExtensionHost` + sample extension and adds `worker-src 'self'` to CSP.
  Desktop extension storage is in memory for this milestone (session only; no SQLite table yet).
- **Checks**: `packages/app/test/extensions.test.ts` (9 tests covering manifest validation, sandbox policy,
  permissions, CSS/storage caps, private URL blocking and sample activation); browser check of the built web
  app (toolbar toggle changes gallery canvas background `#f5f5f7` -> `#fff4d6` and back, state persists after
  reload) and a real worker probe (direct `fetch`/XHR/WebSocket/`importScripts` undefined; undeclared network
  API rejected); `cargo test -p quadton-desktop-core` includes extension CSS/fetch test; `npm run check`.
  The Tauri window cannot run in this container (no display/WebKitGTK), so desktop UI wiring is typechecked,
  bundled and left for the CI desktop job to compile.
- **Not in milestone 5**: extension store/browser UI, QuickJS execution of extensions (extensions run as
  compiled JS in a Web Worker sandbox instead; if they move to QuickJS later, the TypeScript build step runs
  first), installers and release publishing (milestone 6).

## Milestone 4 scope (done, `467ae5e`)

- `crates/quadton-scripts`: QuickJS page script host through `rquickjs` 0.15, built natively and to WASM so
  the desktop app and the web demo share one script engine. JS bootstrap wraps a small host API over the Rust
  DOM (`quadton-dom`): `document`/`window` basics, `querySelector`/`querySelectorAll`/`getElementById`,
  `createElement`/`appendChild`/`removeChild`, `textContent`/`innerHTML` basics, attributes, `classList`,
  `style`, and `addEventListener` for `click`, `submit`, `input`, `DOMContentLoaded` and `load`. Timers
  (`setTimeout`/`setInterval`) and fetch/XHR callbacks stay in JS; the host stores timer metadata and pending
  fetch requests. `fetch` and `XMLHttpRequest` validate the resolved URL with `quadton-privacy` (same scheme,
  port and private-host blocks) before queueing; the desktop core re-validates and sends public requests
  through `quadton-net`, and the web demo sends them only through `/api/proxy`. Private hosts and blocked
  schemes never reach the network. Inline scripts run before `DOMContentLoaded`; public external scripts are
  fetched through the same privacy layer and run before `load`. DOM mutations mark the page dirty and trigger
  relayout/repaint from the live `Document`; a no-change guard keeps timers or handlers that change nothing
  from repainting. Sandbox limits cover script count/size, timers, nodes and stack; the watchdog uses a QuickJS
  interrupt handler plus an operation budget (and wall-clock budget on native) to stop runaway scripts and
  clear timers/fetches without losing the rendered page. Script errors are collected and shown as a quiet
  notice; they never stall other scripts or the browser. Fixtures cover DOM mutation, event handlers, timers,
  fetch blocked to a private host, external script blocking, the watchdog, quiet errors and the no-change
  guard. The WASM demo login sample is script-driven: typing an email enables the Sign in button, clicking it
  shows the signed-in text, and a timer updates the hint.
- `quadton-engine` renders and hit-tests the live `Document`; `quadton-desktop-core` owns one `ScriptSession`
  per loaded tab and adds `tick_page`, `click_page`, `insert_text_page` and async `pump_page` (timers and
  public fetches). The Tauri shell exposes `desktop_pump_page`, `desktop_click_page` and `desktop_input_text`;
  the desktop UI forwards canvas clicks and typing on focused page inputs, pumps timers/fetches, and shows
  script errors or a stopped watchdog as a quiet notice.
- `quadton-wasm` adds session C ABI exports (`qt_session_open`, `qt_session_render`, `qt_session_tick`,
  `qt_session_click`, `qt_session_click_id`, `qt_session_input_id`, `qt_session_input_text`,
  `qt_session_deliver_fetch`, `qt_session_status_ptr`, `qt_session_status_len`, `qt_session_close`) next to
  the legacy render ABI. The module imports only the QuickJS wall clock (`env.__rquickjs_host_now_us`).
  The worker/demo speak the session protocol and only fetch public external scripts through `/api/proxy`.
- Checks: `cargo test -p quadton-scripts`, `quadton-engine`, `quadton-desktop-core`, `quadton-wasm`; clippy,
  fmt, wasm32 build with clang, `scripts/check-wasm.mjs` including the QuickJS login session and blocked
  private fetch, `npm run check`. The Tauri window cannot run in the build container (no display), so desktop
  UI behavior is compiled and typechecked but not seen on screen here.
- Not in milestone 4: extension compilation (milestone 5), installers and release publishing (milestone 6).

## Milestone 3 scope (done, `75e2d703`)

- `crates/quadton-engine`: shared native render pipeline (HTML, CSS, layout, paint, RGBA raster) used by both the
  desktop app and the WASM demo. It extracts the document title, link hit boxes (resolved to absolute URLs in the
  desktop core) and find matches with highlight rectangles.
- `crates/quadton-store`: SQLite local store through `rusqlite` (`bundled` SQLite). Tables for settings, history
  and bookmarks with migrations, validation, search, delete and clear. Private tabs never write to it.
- `crates/quadton-desktop-core`: Tauri-independent browser core. It validates and fetches pages through the Rust
  `quadton-net` fetcher and `quadton-privacy` policy, loads up to 8 linked stylesheets, renders natively, keeps
  per-tab page state for scroll and find cycling, and exposes history, bookmarks, settings and app info commands.
  Tests use a fake fetcher so they run without a network or display.
- `src-tauri`: Tauri 2 crate `quadton-desktop` (workspace member). Commands: `desktop_load_page`,
  `desktop_scroll_page`, `desktop_find`, `desktop_frame` (raw RGBA response), `desktop_close_tab`,
  `desktop_history_list/delete/clear`, `desktop_bookmarks_list/add/remove`, `desktop_settings`,
  `desktop_update_settings`, `desktop_app_info`. The SQLite file lives in the OS app data directory. The window
  loads `desktop.html` with a locked-down CSP (`default-src 'self'`, no `unsafe-eval`, IPC only).
- Desktop UI (`packages/app/desktop.html` and `packages/app/src/desktop/*`, TypeScript only): tab strip,
  address bar with search fallback, back/forward/reload/home, bookmark star, private tabs, find bar, history and
  bookmark panels with search/delete, settings panel (theme cards, save-history switch, homepage, app info), and
  light/dark/system themes using the Quadton brand colours (grey + sky blue, dark grey + banana yellow). The UI
  never imports the engine or network layer; it talks to Rust only through the typed `bridge.ts` wrapper around
  `@tauri-apps/api` `invoke`.
- `quadton-wasm` now wraps `quadton-engine`, so the WASM demo and desktop app share one render pipeline.
- Checks: pure crate tests (`quadton-engine`, `quadton-store`, `quadton-desktop-core`, `quadton-wasm`), clippy on
  the pure crates, and a CI `desktop` job that installs WebKitGTK/GTK libraries, runs the pure tests, clippy for
  the Tauri crate and `npm run desktop:build -- --no-bundle` (frontend plus release binary). The build container
  for this milestone has no WebKitGTK development libraries and no display, so the Tauri window was compiled in
  CI only and was not run on a real screen here.
- Not in milestone 3: QuickJS page scripts (milestone 4), extension compilation (milestone 5), installers and
  release publishing (milestone 6). Installers for all three desktop platforms remain in milestone 6.

## Milestone 2 scope (done, `d778c66`)

- `quadton-text`: embedded bitmap font metrics and glyph masks shared by layout and raster.
- `quadton-layout`: box tree plus block flow, inline runs and wrapping, lists, flex rows, tables and
  positioned boxes.
- `quadton-paint`: layout to paint command list (rounded fills, borders, linear gradients, shadows,
  opacity groups, clips, transforms, text, form controls, image placeholders).
- `quadton-render`: software RGBA rasterizer (anti-aliased rounded rectangles, gradients, glyph text,
  opacity, clip stack, scroll translation).
- `quadton-wasm`: plain C ABI (`qt_alloc`, `qt_free`, `qt_render`, `qt_pixel_ptr`, `qt_pixel_len`,
  `qt_width`, `qt_height`, `qt_content_height`, `qt_command_count`), no wasm-bindgen CLI dependency.
- Web demo: `packages/app/wasm-demo.html` and `packages/app/src/wasm/*`; the worker loads
  `packages/app/public/wasm/quadton_engine.wasm`, renders samples and live pages fetched through
  `/api/proxy` plus linked stylesheets, transfers RGBA frames, and re-renders on scroll and resize.
- Checks: Rust workspace tests, `cargo fmt`, `clippy -D warnings`, wasm32 build, `scripts/check-wasm.mjs`
  smoke test in Node, Vite build with both HTML entry points.

## Milestone 4: QuickJS page scripts

Page JavaScript is required, not optional. The page script engine is **QuickJS**, embedded in Rust through
`rquickjs`, and compiled to WebAssembly so the desktop app and the web demo execute the same engine. No
Node, V8 or browser JS engine is embedded for page scripts. The QuickJS host lives in Rust and talks to the
rest of the engine through explicit bindings.

### Components and order inside the milestone

1. **Engine embedding and lifecycle.** Add an `rquickjs` engine per top-level page (and per same-origin
   frame if frames ever exist). Compile the script host natively and to WASM. Scripts are parsed, compiled
   and run in a context owned by the Rust engine, not the shell. Page `<script>` tags, inline handlers and
   `javascript:` URLs are handled by this host (no browser globals leak from the shell).
2. **DOM bindings.** Expose a bounded DOM API backed by `quadton-dom`: `document.querySelector` /
   `querySelectorAll`, `getElementById`, `createElement`, `createTextNode`, `appendChild`, `removeChild`,
   `getAttribute` / `setAttribute` / `removeAttribute`, `textContent`, `innerHTML` (safe parser subset),
   `className` / `classList`, `style` property access, `addEventListener` / `removeEventListener`, and
   common element properties (`value`, `checked`, `disabled`, `href`, `src`, `id`, `tagName`). Mutations are
   applied to the Rust DOM with change markers; reads return simple JS wrappers, never direct pointers.
3. **Events.** Event dispatch with bubbling/capture basics for `DOMContentLoaded`, `load`, `click`,
   `input`, `change`, `submit`, `keydown`/`keyup`, `focus`/`blur`; `preventDefault` and
   `stopPropagation`; `Event`/`CustomEvent` objects; listener errors are isolated and reported to the page
   console, not the shell. Form submission stays local/explicit and never bypasses the proxy policy.
4. **Timers.** `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`, `queueMicrotask` (and promise
   jobs from QuickJS). Timers are clamped (minimum delay, coalesced when backgrounded), capped in count, and
   driven by the engine scheduler on the main render loop; no unbounded timer queues.
5. **Network through the privacy proxy only.** `fetch` and `XMLHttpRequest` (if supported) in page scripts
   go through the Rust networking layer and `/api/proxy` policy: GET only in this milestone, public
   addresses only, strict content-type and size caps, no cookies, no referer, no credentials; requests from
   page scripts cannot reach localhost, private networks or arbitrary ports. Response bodies are subject to
   the same limits as page loads. Any future POST support needs an explicit consent path and policy update.
6. **DOM changes trigger relayout and repaint.** DOM mutations mark style/layout dirty; the engine
   coalesces changes into a frame, re-runs cascade, layout, paint and raster for the viewport, and transfers
   the new frame. Typing/scrolling/animations do not reparse unchanged HTML.
7. **Sandbox limits.** QuickJS runs with no filesystem, process, OS, environment or shell globals; no
   direct network, storage or native modules; page scripts cannot read the shell's `localStorage`, tab
   state or other origins. Each page has limits on heap memory, stack depth, pending jobs, timers, DOM
   nodes and script size. QuickJS interrupts handle runaway loops. `eval`/`new Function` can be limited or
   disabled by policy; origin isolation and private-tab rules apply (private tabs store nothing).
8. **Timeout and kill for runaway scripts.** A watchdog enforces per-task CPU/time budgets and total page
   script budgets using QuickJS interrupt handlers. On timeout or excessive memory/stack, the script task is
   terminated immediately, the page keeps its last good frame (or shows a small "page script stopped"
   notice), further scripts from that page can be blocked, and the shell remains fully responsive.
   Timeouts are configurable and tested with infinite loops, recursion bombs and timer floods.

### Script engine tests and checks

- Rust unit tests for bindings, mutation dirty tracking, event bubbling, timer clamping and interrupt/kill
  behavior; integration test where a script mutates the DOM and the rendered pixels change after relayout.
- WASM smoke checks confirming the built-in QuickJS engine initializes and a script runs to completion.
- Security tests: blocked filesystem/network access, blocked private URL fetch, infinite loop killed inside
  the timeout, memory cap enforcement, no shell globals exposed.
- Extension note: extensions remain TypeScript. Milestone 5 compiles extension modules to JS ES modules and
  runs them in a sandboxed Web Worker with explicit permissions and proxy-only network access; if an extension
  is later moved onto QuickJS, the TypeScript build step runs first.

## Milestone 6: final release preparation

When milestone 4 script support and the v3 cutover work are finished and accepted:

- Build and attach desktop installers for Windows, macOS and Linux (from the Rust/desktop build in CI).
- Prepare release notes that state what works, what is still a known limit, the privacy model, the web
  demo URL and install instructions.
- Prepare a GitHub release on `quadton/quadton-browser` with the installers, release notes and web demo
  link. **Do not publish it in this turn or as part of ordinary milestone work**; ask Bunny first and
  publish only after an explicit approval.
- Verify the production `main` deployment is updated only at the cutover step and that the v1 tag/main
  history remains intact for rollback.
