# Roadmap

This roadmap is honest about what v1 alpha is and keeps future work in small, testable steps. Nothing here is a promise of a date.

## Rust engine rewrite (active on `rewrite/rust-engine`)

`main` stays on the frozen v1 TypeScript engine until the rewrite is accepted. The detailed plan is in
[docs/PLAN.md](PLAN.md); one milestone is done per turn:

1. **Milestone 1 — Rust core + proxy (done, `0de7653`).** HTML/DOM/CSS/privacy/net crates, Rust Vercel proxy,
   generated TypeScript contracts, v1 parity fixtures.
2. **Milestone 2 — Pixels + WASM (done, `d778c66`).** Bitmap font, layout, paint command list, software RGBA
   rasterizer and the WASM C ABI; prebuilt `quadton_engine.wasm` driven by a Web Worker; `/wasm-demo.html`
   renders offline samples and live pages through the proxy; wasm32 build and Node smoke check in CI.
3. **Milestone 3 — Desktop shell + engine cutover (done, `75e2d703`).** Tauri 2 desktop shell, Rust
   networking/privacy, SQLite store, and the shared `quadton-engine` pipeline wrapped by `quadton-wasm`.
4. **Milestone 4 — QuickJS page scripts (done, `467ae5e`).** QuickJS through `rquickjs`, built natively and
   to WASM so desktop and the web demo share it. DOM bindings, events, timers, `fetch` only through the
   privacy layer, DOM changes trigger relayout/repaint, sandbox limits, and a timeout/kill watchdog.
5. **Milestone 5 — Extensions (done, `d40775f`).** TypeScript extension API and loader, Web Worker sandbox with
   explicit permissions, sample "Reading Tint" extension (toolbar command + injected CSS) working in the web
   app, desktop Rust wiring for extension CSS and privacy-checked fetch. Extensions stay TypeScript and have
   no direct network or OS access; if moved onto QuickJS later, TypeScript compiles to JS first.
6. **Milestone 6 — v3 cutover + release prep (current).** Merge the rewrite into `main` so Vercel
   production serves the Rust engine and Rust proxy. Build Tauri installers for Windows, macOS and Linux in
   GitHub Actions, attach them to a draft prerelease tagged `v3.0.0-alpha.1`, and include release notes and
   the web demo link. The frozen v1 engine stays on branch `v1` and tag `v1.0.0-alpha.1`. Do **not** publish
   the release until Bunny explicitly approves it.

## v1.0 alpha (frozen on `main` / `v1`)

Shipped in 1.0.0-alpha.1:

- Engine: HTML tokenizer/parser, CSS tokenizer/parser/cascade, block/inline/flex/table/positioned layout, paint command list, reader extraction, streaming `RenderSession`.
- Shell: tabs (reorder, private tabs), omnibox with suggestions, history, bookmarks, downloads, find in page, zoom, reader mode, command palette, shortcuts, light/dark/system themes, onboarding.
- Privacy centre: bundled blocklist, remote blocklist update, per-site and global counters, per-site blocked-host list, private tabs, site-data manager, image permissions, HTTPS-first, strict fetch proxy.
- Speed: streaming first paint, deferred CSS/image loading, lazy below-the-fold images, page shell bundle under 90 KB gzip, benchmark page and Node benchmark.
- Engine-rendered built-in pages and six offline demo pages, with DOM overlay controls for accessibility.
- Tests (Vitest + coverage thresholds), lint rules for engine purity and privacy, CI workflow, documentation.

## v1.1 (next, quality and coverage)

- **Performance**: bring style and layout inside the published budgets on the stress document (avoid recomputing selectors per element, cache style lookups, speed up inline layout and text measurement batching).
- **Layout coverage**: CSS grid subset (explicit rows/columns, gaps), floats, `overflow: hidden` clipping, `max-height`, `vertical-align` refinements.
- **CSS coverage**: `::before`/`::after` with `content`, `:first-child`/`:last-child`/`:nth-child`, `@font-face` with local or proxied fonts, `word-break: break-word`, `text-overflow: ellipsis`.
- **Shell**: quick-links editor on the new tab, tab search in the command palette, session restore as an opt-in setting, download progress for large files, keyboard navigation for overlay controls.
- **Proxy**: optional shared-secret or token mode for public deployments, per-IP rate-limit recipe, `HEAD` support, Brotli/gzip decode upstream (smaller transfers while keeping the size caps).
- **Blocklist**: signed remote updates, category toggles per site, allowlist for false positives.
- **Testing**: browser-level smoke tests for the shell with a headless browser, property tests for the HTML parser, fuzzing for CSS selectors.

## v2 (direction)

- **Sandboxed JavaScript** is now planned in the Rust rewrite as milestone 4: QuickJS (`rquickjs`) with DOM bindings, events, timers, proxy-only fetch, relayout/repaint, sandbox limits and a timeout/kill watchdog. See [docs/PLAN.md](PLAN.md).
- A JavaScript-free forms path: read-only control display now, later a local form preview and explicit POST consent dialog.
- Multiple blocklist subscriptions with automatic updates and staleness hints.
- Opt-in end-to-end encrypted sync of bookmarks and settings.
- Accessible reader typography controls and a print/export-to-PDF path for reader pages.

## Non-goals

- Building a Chromium replacement or running existing browser extensions.
- Bundling a VPN, Tor or proxy network: the fetch proxy is not an anonymity service.
- Ads, telemetry, accounts, AI features, cryptocurrency or paid APIs in the core browser.
- Sharing code or branding with Quadton Doctor or Quadton Nova; those are separate products.

## How to help

Pick an item, open an issue with the behaviour you expect, add tests with the change, and run `npm run check` before opening a pull request. Documentation and demo pages rendered by the engine are easy first contributions: if a page looks wrong in the gallery, it is usually a small engine bug with a clear reproduction.
