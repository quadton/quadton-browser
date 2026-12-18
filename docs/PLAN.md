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
| 3 | Desktop shell + engine cutover | Current | Tauri 2 desktop shell (`src-tauri`, package `quadton-desktop`) with the TypeScript frontend as UI only (`packages/app/desktop.html`, `packages/app/src/desktop/*`); shared native render pipeline crate `quadton-engine`; SQLite store crate `quadton-store`; Tauri-independent `quadton-desktop-core`; desktop loads use Rust `quadton-net` + `quadton-privacy` validation only; tabs, omnibox, find, private mode, history, bookmarks, settings and brand themes; `quadton-wasm` now wraps `quadton-engine`. |
| 4 | QuickJS page scripts | Planned | Embed QuickJS via `rquickjs` for page JavaScript, built natively and to WASM so desktop and the web demo run the same script engine. See below. |
| 5 | Extensions + polish | Planned | Extensions stay TypeScript; a compile step turns them into QuickJS-compatible scripts/bytecode that run on the same sandboxed QuickJS host as page scripts. Extension APIs (storage, tabs, content scripts) are exposed through Rust with explicit permissions. Shell polish, remaining privacy/UX parity work. |
| 6 | v3 cutover + release prep | Planned | Cut production (`main` / Vercel) over to the Rust engine after the v3 script support work is finished and verified. Build desktop installers (Windows, macOS, Linux) in CI, write release notes, prepare the GitHub release on `quadton/quadton-browser` with installers, notes and the web demo link. Do **not** publish until Bunny says yes. |

## Milestone 3 scope (current)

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
- Extension note: extensions remain TypeScript. Milestone 5 adds a build step that compiles extension
  scripts to quickjs-compatible code/bytecode and runs them on this same host with explicit permissions.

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
