# Quadton Browser

**Private by design. Rendered by Quadton.**

Quadton Browser is a privacy-first web browser with its own rendering engine by Quadton. The Rust engine is on `main`: the engine, networking, privacy, storage and OS work are in Rust, while the shell, UI and extensions stay TypeScript. QuickJS runs page scripts natively on desktop and through WebAssembly on the web. The frozen v1 TypeScript engine stays on branch `v1` and tag `v1.0.0-alpha.1`. Pages are fetched through a small locked-down proxy, parsed, styled, laid out and painted by the Quadton engine onto a canvas inside the browser's own shell. No iframes. No telemetry. No cookies stored.

- Repository: <https://github.com/quadton/quadton-browser>
- Live site (Vercel free tier): <https://quadton-browser.vercel.app>
- Licence: MIT
- Version: 1.0.0-alpha.1
- Owner: Genesis (Bunny), Quadton

> **Rust engine rewrite (milestone 6: cutover, installers and release prep).** `main` now carries the Rust engine, Rust proxy, QuickJS page scripts, Tauri desktop app and TypeScript extensions. Production at <https://quadton-browser.vercel.app> serves the Rust WASM engine and `/api/proxy`; the QuickJS and extension demos are at <https://quadton-browser.vercel.app/wasm-demo.html> and the main app. The frozen v1 TypeScript engine stays on branch `v1` and tag `v1.0.0-alpha.1` (`0deae2c`). Milestone 5 (`d40775f`) added the TypeScript extension API and loader (`packages/app/src/extensions/`): strict manifests with explicit permissions (`commands`, `contentStyles`, `storage`, `network`, `tabs`), one sandboxed Web Worker per extension, sanitized CSS, bounded storage, and fetch only through `/api/proxy` (web) or Rust privacy checks + `quadton-net` (desktop). The sample "Reading Tint" extension adds a toolbar command that toggles a warm page tint and remembers its state across reload in the web app. Desktop extension storage is in memory for the session only. Milestone 4 (`467ae5e`) added QuickJS page scripts through `rquickjs` (native + WASM), DOM bindings, events, timers, privacy-checked fetch, relayout/repaint, sandbox limits and a kill watchdog. Milestone 3 (`75e2d703`) added the Tauri 2 desktop shell (`src-tauri`, package `quadton-desktop`), SQLite store (`quadton-store`), and shared `quadton-engine` pipeline wrapped by `quadton-wasm` (prebuilt module at `packages/app/public/wasm/quadton_engine.wasm`).
>
> Milestone 2 (`d778c66`) added the Rust raster pipeline, WebAssembly module and demo. Milestone 1 (`0de7653`) added the Rust workspace (`crates/quadton-*`), the Rust fetch proxy (`api/proxy.rs`), generated TypeScript contracts (`packages/contracts/src/`) and captured v1 parity fixtures (`fixtures/v1/`). TypeScript stays the language for the shell, UI and extensions. Milestone 6 adds a GitHub Actions release workflow for Windows, macOS and Linux installers and a draft prerelease tagged `v3.0.0-alpha.1`; the release stays a draft until Bunny approves publishing. The installers are unsigned. See [docs/PLAN.md](docs/PLAN.md) and [docs/PARITY.md](docs/PARITY.md).

> **Alpha status.** This is a working v1 alpha, not a replacement for a mainstream browser. Read [What works and what does not](#what-works-and-what-does-not) before you try it on real sites.

## What works and what does not

### Works in v1 alpha

- **Own engine** (`@quadton/engine`, pure TypeScript, no DOM or browser code):
  - HTML tokenizer and tree-building parser with error recovery, implicit end tags, entities, void and raw-text elements, and a small DOM API.
  - CSS tokenizer, parser, selectors (including `:is()`, `:where()`, `:not()`, `:has()`, attribute and structural pseudo-classes), specificity, cascade, inheritance, shorthands, custom properties (`var()`, case-sensitive names), `calc()`, `@media` width and `prefers-color-scheme` queries, `light-dark()`, `@supports`/`@layer` as transparent blocks, computed styles, colours (`hex`, `rgb`, `hsl`, named, `light-dark()`), lengths in `px`, `%`, `em`, `rem`, `vw`, `vh`.
  - External stylesheets: every `<link rel="stylesheet">` and `@import` chain resolved against the page URL and applied in cascade order, plus inline `style=""` attributes, with a full user-agent default sheet (headings, margins, lists, links, code/pre, tables, form controls, images `max-width:100%`).
  - Layout: block flow, inline and inline-block, mixed inline runs, lists with markers, tables (including `colspan`, `border-collapse`, `border-spacing`), flexbox basics (row/column, wrap, grow/shrink/basis, `gap`, alignment), basic CSS grid columns (`fr`/`px`/`%`/`auto`, `gap`, `grid-column` span), basic floats with inline content narrowing beside them, relative/absolute/fixed positioning with `z-index`, `overflow` clipping, images sized from HTML attributes and CSS without upscaling, `min/max-width`.
  - Paint: a backend-agnostic command list (filled rounded rectangles, rounded borders, `linear-gradient` backgrounds, `box-shadow`, `opacity` groups, `visibility`, clips, text, images, transforms) executed on a 2D canvas.
  - Reader extraction (`extractReader`) and a reader page builder (`buildReaderPage`).
  - Synchronous `renderHTML` and an incremental `RenderSession` for streaming pages.
- **Shell** (plain TypeScript + hand-written CSS, small bundle):
  - Tab strip with close, switch, middle-click close, drag to reorder and a tab switcher popover for many tabs; home, new tab, private tab; favicon glyphs and loading spinner.
  - Omnibox with history suggestions, search fallback and internal page shortcuts; home, back, forward, reload and stop; command palette button; a consistent inline SVG icon set with tooltips and accessible labels on every icon-only button.
  - Bookmarks, history, downloads list, find in page with highlights, zoom (50%–250%, per site), reader mode, command palette, keyboard shortcuts.
  - Light and dark themes that follow the system by default and can be switched; brand colours: light grey `#F5F5F7` with sky blue `#5AC8FA`, dark grey with banana yellow `#FBD020`.
  - Privacy: bundled tracker/ad blocklist with optional remote update, per-site and global counters, per-site blocked-host explanation, private tabs that store nothing, site-data manager with per-site clear, image permission per site, HTTPS-first, no telemetry, cookies never stored.
  - Streaming render: HTML is parsed and painted as chunks arrive, CSS and images load after first paint, images below the first screen load lazily.
- **Built-in pages and demos**, all rendered by the Quadton engine on canvas (controls are accessible DOM buttons placed over the engine-drawn controls):
  - `quadton://settings`, `history`, `bookmarks`, `downloads`, `privacy`, `sitedata`, `gallery`, `about`, `shortcuts`
  - Error pages: blocked private address, blocked host, bad scheme, blocked port, DNS failure, timeout, too large, too many redirects, unsupported type, proxy unavailable, rate limited, script-required page notice, upstream error
  - Demo gallery: article with reader mode (`demo/article`), shop grid with flexbox (`demo/shop`), forms and tables (`demo/forms`), CSS showcase (`demo/css`), long page (`demo/long`), image page (`demo/images`), error sample (`demo/error`).
- **Fetch proxy**: in milestone 1 the Vercel function `api/proxy.rs` uses the Rust `quadton-net` and `quadton-privacy` crates. The frozen v1 `server/proxy-core.mjs` stays on `main` / `v1` for the legacy Node server. Both are GET only, http/https only, ports 80/443 only, with no credentials in URLs; private/loopback/link-local/CGNAT/multicast/reserved IPv4 and IPv6 are blocked after DNS lookup and the connection is pinned to validated addresses; redirects are re-validated (max 5); 10 s timeout; 16 MB download cap and 12 MB text cap; a best-effort per-IP rate limit (300 requests per minute, `429 rate_limited` with `Retry-After`); strict content-type allowlist; upstream response headers replaced by a safe allowlist; `Set-Cookie` and `Referer` never passed; `DNT: 1` and `Sec-GPC: 1` always sent.

### Not in v1 alpha (honest limits)

- **No JavaScript execution in pages.** Pages that need scripts (most web apps, many shops and news sites) render incompletely or not at all. Reader mode and the demo gallery work offline.
- **No form submission.** Form controls are drawn and visible, but you cannot type into or submit them.
- **CSS subset.** Layout covers basic CSS grid columns, basic floats, flexbox basics and positioning, but not full grid areas/auto-placement, float shapes, `columns`, `sticky` or `overflow:auto` scrolling inside a page. No transitions, animations, pseudo-elements (`::before`, `::after`, `:hover`/`:focus` never match), `@font-face` or web fonts. Unknown properties are ignored. Real pages with many stylesheets take a moment to style (about 1–2 s for a page the size of github.com on first load in the browser).
- **No video, audio, canvas or embedded frames** from pages.
- **No favicon downloads.** Tabs use simple glyph icons instead.
- **No session restore, no sync, no accounts, no extensions store.**
- **Hybrid shell, stated plainly.** Internal pages, error pages and demos are rendered by the engine on a canvas; their clickable controls are real DOM `<button>` elements positioned over the canvas from the engine layout. The new-tab page, the first-run landing screen and the benchmark view are ordinary DOM views styled by the shell. Links on canvas pages are hit-tested from the engine layout.
- **Blocklist size.** The bundled list has under 200 curated domains, not hundreds of thousands. "Update from URL" can add up to 25,000 domains from a hosts-format list through the proxy.
- **The fetch proxy is open to non-browser clients.** It validates destinations, protects private networks and applies a best-effort per-IP rate limit (300 requests per minute per instance; serverless instances each keep their own window), but it does not authenticate callers or hide your IP from sites (sites see the proxy's address). It is not a VPN or an anonymity network.
- **Downloads** are handed to the browser's normal download manager; large files over 12 MB are refused.
- **Desktop-first layout.** The shell is responsive, but small screens are not the main target of v1 alpha.

## Quick start (local)

Requirements: Node.js 20 or newer, npm.

```bash
npm install
npm run dev        # Vite dev server on http://localhost:5173, /api/proxy is served by the same handler
# WASM demo: http://localhost:5173/wasm-demo.html (uses the committed wasm module; rebuild with npm run build:wasm)
```

Or run the production build with the Node server:

```bash
npm run build      # builds the engine and the app into packages/app/dist
npm run proxy      # http://localhost:3000  (app, /api/proxy, /api/health)
```

Desktop app (Tauri 2, Linux needs the WebKitGTK/GTK development libraries):

```bash
npm run desktop:dev     # tauri dev: starts the Vite frontend and the native Tauri window
npm run desktop:build   # tauri build: frontend + Rust release binary + installer bundles
npm run desktop:build -- --no-bundle   # frontend + Rust release binary only
```

In a container without a display or WebKitGTK libraries, use the pure Rust crates and the frontend preview instead:

```bash
cargo test -p quadton-engine -p quadton-store -p quadton-desktop-core -p quadton-wasm
npm run build && npm run preview -w @quadton/app   # opens /desktop.html as a browser preview (no backend)
```

Checks:

```bash
npm run lint       # architecture and privacy rules (engine purity, proxy-only network, URL allowlist, brand files)
npm run typecheck  # engine and app TypeScript
npm test           # Vitest with coverage thresholds (engine, proxy, blocklist)
npm run build      # engine (tsc) + app (Vite)
npm run bench      # engine benchmark in Node + shell bundle size
npm run check      # lint + typecheck + test + build + WASM smoke check
npm run check:wasm # smoke test the committed WASM module in Node (ABI + pixels)
npm run build:wasm # rebuild the Rust engine for wasm32 and copy it to public/wasm (needs Rust + wasm32 target)
npm run icons      # regenerate the brand SVG/PNG assets
```

Rust workspace checks (milestone 3; `quadton-desktop` needs the Tauri system libraries, so the pure checks exclude it):

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --exclude quadton-desktop -- -D warnings
cargo test --workspace --exclude quadton-desktop   # fixtures, engine/layout/paint/render tests, store, desktop core, wasm ABI tests, writes packages/contracts/src/
cargo check -p quadton-dom -p quadton-html -p quadton-css -p quadton-privacy -p quadton-text -p quadton-layout -p quadton-paint -p quadton-render -p quadton-engine -p quadton-wasm --target wasm32-unknown-unknown
npm run build:wasm                     # cargo build -p quadton-wasm --target wasm32-unknown-unknown --release + copy
node scripts/check-wasm.mjs            # Node smoke test of packages/app/public/wasm/quadton_engine.wasm
cargo clippy -p quadton-desktop --all-targets -- -D warnings   # with WebKitGTK/GTK libs installed
npm run desktop:build -- --no-bundle    # with WebKitGTK/GTK libs installed
cargo build --bin proxy                # Vercel Rust function binary
node_modules/.bin/vite-node scripts/capture-v1-fixtures.mjs   # recapture v1 fixtures
```

## Deploy to Vercel (free tier)

The repository is ready for Vercel as one project:

1. In Vercel, choose **Add New → Project** and import `quadton/quadton-browser`.
2. Keep the defaults from `vercel.json`: install `npm install`, build `npm run build`, output directory `packages/app/dist`. The committed `quadton_engine.wasm` is copied into `dist/wasm` by Vite. The `api/proxy.rs` Rust binary becomes the serverless function at `/api/proxy` (the frozen v1 branch uses `api/proxy.js`).
3. Deploy. The WASM demo is available at `/wasm-demo.html`. No environment variables are required. Optional: `QUADTON_ALLOWED_ORIGINS` (comma-separated extra origins allowed to call the proxy from a browser).
4. CLI alternative: `npx vercel --prod` from the repository root.

The Vercel function has a 15 s maximum duration and the proxy itself stops at 10 s. No paid services, no keys and no AI features are used.

## Privacy in one paragraph

The app makes network requests only to its own `/api/proxy` endpoint (plus same-origin brand assets and inline demo artwork). It stores settings, bookmarks, history, the downloads list, blocklist additions and counters in `localStorage` on your device only. Private tabs write nothing to storage. Cookies are never stored because the proxy never returns `Set-Cookie` and never forwards `Cookie`. The fetch proxy sends `DNT: 1`, `Sec-GPC: 1`, no `Referer` and no cookies. Full details, including what a hosting provider can see, are in [docs/PRIVACY.md](docs/PRIVACY.md).

## Performance snapshot

Measured on 2026-12-17 in the build container (Node v24.22.1, median of 7 runs) with the benchmark document generated by `scripts/bench.mjs` (21.7 KB HTML, 584 DOM elements, 877 paint commands):

| Stage | Node time | Alpha target |
| --- | --- | --- |
| Parse | 1.73 ms | 6 ms |
| Style | 32.10 ms | 20 ms |
| Layout | 32.92 ms | 20 ms |
| Paint | 7.61 ms | 6 ms |
| **Total** | **86.21 ms** | **60 ms** |

Shell bundle (built assets): JavaScript 297.0 KB raw / 89.7 KB gzip; CSS 22.4 KB raw / 5.0 KB gzip.

Honest reading: parse and paint are inside target; **style and layout are over target** on this stress document (mostly text measurement in style and inline layout in Node) and are the main performance work on the roadmap. Browser numbers on your own device are on `quadton://bench`, which also compares the same budgets. Methodology and budgets are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Repository layout

```
packages/engine/   @quadton/engine: HTML, CSS, layout, paint, reader (no DOM, no browser code)
packages/app/      shell: tabs, omnibox, privacy centre, canvas viewer, internal pages, demos
                   desktop.html + src/desktop/*: UI-only Tauri desktop shell
packages/contracts/ generated TypeScript contract types (ts-rs)
server/            proxy-core.mjs (frozen v1), proxy-server.mjs (local Node server)
api/proxy.rs       Vercel Rust serverless fetch proxy
crates/            Rust workspace: contracts, dom, html, css, privacy, net, text, layout, paint, render, engine, wasm, store, desktop-core
src-tauri/         Tauri 2 desktop host (package quadton-desktop), config, capabilities and icons
fixtures/v1/       captured v1 fixture outputs for Rust parity tests
brand/             icon, wordmark, banners (SVG + PNG), copied to packages/app/public/brand
docs/              architecture, privacy, roadmap, benchmarks, parity
scripts/           lint.mjs, bench.mjs, gen-brand.mjs, gen-rust-data.mjs, capture-v1-fixtures.mjs
.github/workflows/ CI: v1 Node checks and Rust fmt/clippy/test/wasm checks
```

More: [Architecture](docs/ARCHITECTURE.md) · [Privacy](docs/PRIVACY.md) · [Roadmap](docs/ROADMAP.md) · [Benchmarks](docs/BENCHMARKS.md).

## Tests and CI

Vitest covers the engine (HTML tokenizer/parser, CSS, cascade, layout, paint, reader, hit testing, streaming session), the fetch proxy core (URL/IP validation, headers, limits, redirects, error mapping, handler) and the blocklist parser/matcher.

- 7 test files, 187 tests in the frozen v1 suite, including real-world coverage: user-agent defaults, links, external stylesheets and `@import`, inline styles, `light-dark()`, `@supports`/`@layer`, mixed inline runs, images, floats, grid basics, flex wrap, positioning, CSS variables, `calc()`, media queries, `:has()`, font shorthand, gradients, opacity, box-shadow, visibility, overflow clips, `noscript`, lazy `data-src`, and the proxy rate limit.
- Milestone 1 ports the HTML, CSS, blocklist and proxy tests to Rust and adds captured v1 fixture parity tests in `fixtures/v1/`; the mapping is in [docs/PARITY.md](docs/PARITY.md). Milestone 2 adds Rust tests for the bitmap font, layout, paint commands, rasterizer and WASM C ABI, plus a Node smoke test that instantiates the committed `.wasm` module and checks rendered pixels.
- Coverage thresholds: lines 70, functions 75, statements 70 (run `npm test` for the current numbers; new tests raised engine coverage).
- GitHub Actions workflow `.github/workflows/ci.yml` keeps the v1 Node checks (`npm ci`, lint, typecheck, test, build, benchmark), adds WASM demo and desktop shell output checks, a Rust job (`cargo fmt`, `clippy -D warnings` and `cargo test` excluding the Tauri crate, generated contract diff, wasm32 check for the portable crates, WASM release build + smoke check, proxy binary build), and a `desktop` job that installs WebKitGTK/GTK libraries, runs the pure engine/store/desktop-core tests, clippy for `quadton-desktop` and builds the Tauri app without installers for `main` and `rewrite/**` branches. `.github/workflows/release.yml` builds the Windows, macOS and Linux installers and attaches them to a draft prerelease.

## Licence

MIT © 2026 Genesis (Bunny), Quadton. See [LICENSE](LICENSE).
