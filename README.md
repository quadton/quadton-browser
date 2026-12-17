# Quadton Browser

**Private by design. Rendered by Quadton.**

Quadton Browser is a privacy-first web browser with its own rendering engine, written in TypeScript by Quadton. Pages are fetched through a small locked-down proxy, parsed, styled, laid out and painted by the Quadton engine onto a canvas inside the browser's own shell. No iframes. No page scripts. No telemetry. No cookies stored.

- Repository: <https://github.com/quadton/quadton-browser>
- Live site (Vercel free tier): <https://quadton-browser.vercel.app>
- Licence: MIT
- Version: 1.0.0-alpha.1
- Owner: Genesis (Bunny), Quadton

> **Alpha status.** This is a working v1 alpha, not a replacement for a mainstream browser. Read [What works and what does not](#what-works-and-what-does-not) before you try it on real sites.

## What works and what does not

### Works in v1 alpha

- **Own engine** (`@quadton/engine`, pure TypeScript, no DOM or browser code):
  - HTML tokenizer and tree-building parser with error recovery, implicit end tags, entities, void and raw-text elements, and a small DOM API.
  - CSS tokenizer, parser, selectors, specificity, cascade, inheritance, shorthands, custom properties (`var()`), `@media` including `prefers-color-scheme`, computed styles, colours, lengths and units.
  - Layout: block flow, inline and inline-block, lists, tables (including `colspan`, `border-collapse`, `border-spacing`), flexbox basics (row/column, wrap, grow/shrink, `gap`, alignment), absolute and fixed positioning, images with intrinsic size and `max-width`.
  - Paint: a backend-agnostic command list (filled rounded rectangles, text, images, clips, transforms) executed on a 2D canvas.
  - Reader extraction (`extractReader`) and a reader page builder (`buildReaderPage`).
  - Synchronous `renderHTML` and an incremental `RenderSession` for streaming pages.
- **Shell** (plain TypeScript + hand-written CSS, small bundle):
  - Tab strip with close, switch, middle-click close and drag to reorder; new tab, private tab; favicon glyphs and loading spinner.
  - Omnibox with history suggestions, search fallback and internal page shortcuts; back, forward, reload and stop.
  - Bookmarks, history, downloads list, find in page with highlights, zoom (50%–250%, per site), reader mode, command palette, keyboard shortcuts.
  - Light and dark themes that follow the system by default and can be switched; brand colours: light grey `#F5F5F7` with sky blue `#5AC8FA`, dark grey with banana yellow `#FBD020`.
  - Privacy: bundled tracker/ad blocklist with optional remote update, per-site and global counters, per-site blocked-host explanation, private tabs that store nothing, site-data manager with per-site clear, image permission per site, HTTPS-first, no telemetry, cookies never stored.
  - Streaming render: HTML is parsed and painted as chunks arrive, CSS and images load after first paint, images below the first screen load lazily.
- **Built-in pages and demos**, all rendered by the Quadton engine on canvas (controls are accessible DOM buttons placed over the engine-drawn controls):
  - `quadton://settings`, `history`, `bookmarks`, `downloads`, `privacy`, `sitedata`, `gallery`, `about`, `shortcuts`
  - Error pages: blocked private address, blocked host, bad scheme, blocked port, DNS failure, timeout, too large, too many redirects, unsupported type, proxy unavailable, upstream error
  - Demo gallery: article with reader mode (`demo/article`), shop grid with flexbox (`demo/shop`), forms and tables (`demo/forms`), CSS showcase (`demo/css`), long page (`demo/long`), image page (`demo/images`), error sample (`demo/error`).
- **Fetch proxy** (`server/proxy-core.mjs`, shared by the local Node server and the Vercel function `api/proxy.js`): GET only, http/https only, ports 80/443 only, no credentials in URLs, private/loopback/link-local/CGNAT/multicast/reserved IPv4 and IPv6 blocked after DNS lookup with the connection pinned to the validated address, redirects re-validated (max 5), 10 s timeout, 4 MB download cap and 2 MB text cap, strict content-type allowlist, upstream response headers replaced by a safe allowlist, `Set-Cookie` and `Referer` never passed, `DNT: 1` and `Sec-GPC: 1` always sent.

### Not in v1 alpha (honest limits)

- **No JavaScript execution in pages.** Pages that need scripts (most web apps, many shops and news sites) render incompletely or not at all. Reader mode and the demo gallery work offline.
- **No form submission.** Form controls are drawn and visible, but you cannot type into or submit them.
- **CSS subset.** No CSS grid, floats, gradients, shadows, transitions, animations, pseudo-elements (`::before`, `::after`, `:hover`), `@font-face` or web fonts, `overflow` clipping or sticky positioning. Unknown properties are ignored.
- **No video, audio, canvas or embedded frames** from pages.
- **No favicon downloads.** Tabs use simple glyph icons instead.
- **No session restore, no sync, no accounts, no extensions store.**
- **Hybrid shell, stated plainly.** Internal pages, error pages and demos are rendered by the engine on a canvas; their clickable controls are real DOM `<button>` elements positioned over the canvas from the engine layout. The new-tab page, the first-run landing screen and the benchmark view are ordinary DOM views styled by the shell. Links on canvas pages are hit-tested from the engine layout.
- **Blocklist size.** The bundled list has under 200 curated domains, not hundreds of thousands. "Update from URL" can add up to 25,000 domains from a hosts-format list through the proxy.
- **The fetch proxy is open to non-browser clients.** It validates destinations and protects private networks, but it does not authenticate callers or hide your IP from sites (sites see the proxy's address). It is not a VPN or an anonymity network. For a busy public deployment, add rate limiting at the platform or edge.
- **Downloads** are handed to the browser's normal download manager; large files over 12 MB are refused.
- **Desktop-first layout.** The shell is responsive, but small screens are not the main target of v1 alpha.

## Quick start (local)

Requirements: Node.js 20 or newer, npm.

```bash
npm install
npm run dev        # Vite dev server on http://localhost:5173, /api/proxy is served by the same handler
```

Or run the production build with the Node server:

```bash
npm run build      # builds the engine and the app into packages/app/dist
npm run proxy      # http://localhost:3000  (app, /api/proxy, /api/health)
```

Checks:

```bash
npm run lint       # architecture and privacy rules (engine purity, proxy-only network, URL allowlist, brand files)
npm run typecheck  # engine and app TypeScript
npm test           # Vitest with coverage thresholds (engine, proxy, blocklist)
npm run build      # engine (tsc) + app (Vite)
npm run bench      # engine benchmark in Node + shell bundle size
npm run check      # lint + typecheck + test + build
npm run icons      # regenerate the brand SVG/PNG assets
```

## Deploy to Vercel (free tier)

The repository is ready for Vercel as one project:

1. In Vercel, choose **Add New → Project** and import `quadton/quadton-browser`.
2. Keep the defaults from `vercel.json`: install `npm install`, build `npm run build`, output directory `packages/app/dist`. The `api/proxy.js` file becomes the serverless function at `/api/proxy`.
3. Deploy. No environment variables are required. Optional: `QUADTON_ALLOWED_ORIGINS` (comma-separated extra origins allowed to call the proxy from a browser).
4. CLI alternative: `npx vercel --prod` from the repository root.

The Vercel function has a 15 s maximum duration and the proxy itself stops at 10 s. No paid services, no keys and no AI features are used.

## Privacy in one paragraph

The app makes network requests only to its own `/api/proxy` endpoint (plus same-origin brand assets and inline demo artwork). It stores settings, bookmarks, history, the downloads list, blocklist additions and counters in `localStorage` on your device only. Private tabs write nothing to storage. Cookies are never stored because the proxy never returns `Set-Cookie` and never forwards `Cookie`. The fetch proxy sends `DNT: 1`, `Sec-GPC: 1`, no `Referer` and no cookies. Full details, including what a hosting provider can see, are in [docs/PRIVACY.md](docs/PRIVACY.md).

## Performance snapshot

Measured on 2026-12-17 in the build container (Node v24.22.1, median of 7 runs) with the benchmark document generated by `scripts/bench.mjs` (21.7 KB HTML, 584 DOM elements, 877 paint commands):

| Stage | Node time | Alpha target |
| --- | --- | --- |
| Parse | 2.77 ms | 6 ms |
| Style | 46.76 ms | 20 ms |
| Layout | 36.39 ms | 20 ms |
| Paint | 6.04 ms | 6 ms |
| **Total** | **123.62 ms** | **60 ms** |

Shell bundle (built assets): JavaScript 278.1 KB raw / 83.5 KB gzip; CSS 19.5 KB raw / 4.3 KB gzip.

Honest reading: parse and paint are inside target; **style and layout are over target** on this stress document (mostly text measurement in style and inline layout in Node) and are the main performance work on the roadmap. Browser numbers on your own device are on `quadton://bench`, which also compares the same budgets. Methodology and budgets are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Repository layout

```
packages/engine/   @quadton/engine: HTML, CSS, layout, paint, reader (no DOM, no browser code)
packages/app/      shell: tabs, omnibox, privacy centre, canvas viewer, internal pages, demos
server/            proxy-core.mjs (shared), proxy-server.mjs (local Node server)
api/proxy.js       Vercel serverless fetch proxy
brand/             icon, wordmark, banners (SVG + PNG), copied to packages/app/public/brand
docs/              architecture, privacy, roadmap, benchmarks
scripts/           lint.mjs, bench.mjs, gen-brand.mjs
.github/workflows/ CI: lint, typecheck, test, build, benchmark smoke run
```

More: [Architecture](docs/ARCHITECTURE.md) · [Privacy](docs/PRIVACY.md) · [Roadmap](docs/ROADMAP.md) · [Benchmarks](docs/BENCHMARKS.md).

## Tests and CI

Vitest covers the engine (HTML tokenizer/parser, CSS, cascade, layout, paint, reader, hit testing, streaming session), the fetch proxy core (URL/IP validation, headers, limits, redirects, error mapping, handler) and the blocklist parser/matcher.

- 6 test files, 156 tests passing on 2026-12-17.
- Coverage: statements 88.93%, branches 79.25%, functions 91%, lines 88.93% (thresholds: lines 70, functions 75, statements 70).
- GitHub Actions workflow `.github/workflows/ci.yml` runs on pushes and pull requests to `main`: `npm ci`, lint, typecheck, test, build, benchmark smoke run.

## Licence

MIT © 2026 Genesis (Bunny), Quadton. See [LICENSE](LICENSE).
