# Roadmap

This roadmap is honest about what v1 alpha is and keeps future work in small, testable steps. Nothing here is a promise of a date.

## v1.0 alpha (this repository)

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

- Optional **sandboxed JavaScript**, off by default and opt-in per site, isolated from the shell (no DOM, no storage, no network except through the proxy allowlist).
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
