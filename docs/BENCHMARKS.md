# Benchmarks and performance budget

Two benchmarks measure the engine:

1. `npm run bench` (`scripts/bench.mjs`) bundles the engine source in memory with esbuild and renders a generated stress document in Node, reporting median timings and the size of the built shell bundle.
2. `quadton://bench` in the app runs the same stress document in your browser with canvas text measurement, reports parse/style/layout/paint time, the last real page timings, DOM element and paint command counts, memory (when exposed), shell asset sizes and a budget table.

Numbers are never uploaded. The browser view calculates everything locally.

## The benchmark document

Generated in memory, no network:

- 12 sections, each with an `h2`, a lead paragraph with inline elements, three body paragraphs, a nested list, three flex cards (flex wrap, gap, borders, radius) and a four-row table.
- 21.7 KB of HTML, 584 DOM elements, 877 paint commands, content height about 10,623 px at a 1,200 px viewport.

## Budgets for v1 alpha

Targets for the stress document on a modern laptop, single thread, full render (parse + style + layout + paint). These are project targets for the alpha, not browser limits.

| Stage | Budget |
| --- | --- |
| Parse | 6 ms |
| Style | 20 ms |
| Layout | 20 ms |
| Paint | 6 ms |
| **Total** | **60 ms** |

A 60 ms full render is not 60 fps yet; it is the alpha target for a 21 KB document so that streaming updates and scrolling stay responsive (scrolling repaints from cached paint commands without re-running layout in the current build; a resize or zoom triggers a full render).

## Measured: Node, 2026-12-17

Environment: build container VM, Node v24.22.1, Linux x64, median of 7 runs, default text measurement (character count heuristic, no canvas). Reproduce with `npm run bench`.

| Stage | Median | Budget | Result |
| --- | --- | --- | --- |
| Parse | 1.73 ms | 6 ms | within |
| Style | 32.10 ms | 20 ms | over |
| Layout | 32.92 ms | 20 ms | over |
| Paint | 7.61 ms | 6 ms | slightly over |
| **Total** | **86.21 ms** | **60 ms** | **over** |

Browser timings differ because text is measured with the browser font stack, which is usually faster than the Node heuristic for repeated strings, and because JIT warm-up differs. The in-app benchmark shows the live numbers for your device and marks each stage against the same budgets.

Style and layout are still the main performance debt on the stress document. Real-page profiling (github.com: 31 linked stylesheets, ~2 MB CSS, 2,120 elements) found and fixed the larger costs: selector matching repeated O(n) sibling lookups, `:root` variable rules were tested against every element, inherited CSS custom properties were copied in full per element, and every render re-parsed all CSS. After those fixes a github.com style pass takes about 0.6 s on a cached second render and about 1.7 s on the first render (including CSS parse). Parsed stylesheets are cached by text and computed styles are reused between renders when only images or scroll change.

## Shell bundle size

From the production build on 2026-12-17 (`npm run build`, Vite 5, gzip level 9 measured by `scripts/bench.mjs`):

| Asset | Raw | Gzip |
| --- | --- | --- |
| JavaScript (engine + shell) | 297.0 KB | 89.7 KB |
| CSS | 22.4 KB | 5.0 KB |

The bundle contains the full engine and the shell; there is no code splitting and no runtime dependency beyond the engine. Brand SVG files are served separately and cached.

Other size limits in the alpha:

- Fetch proxy: 4 MB per download, 2 MB per text response, 10 s timeout, 5 redirects.
- Browser: 12 MB per download, 8 MB per image, 24 images and 48 stylesheets per page (linked sheets plus `@import` chains).
- Proxy rate limit: 300 requests per minute per client address per serverless instance (best effort; returns `429 rate_limited` with `Retry-After`).

## Real-world page timings (Node, 2026-12-17)

Offline fixture of github.com at 1000×700: 31 linked stylesheets (~2 MB CSS), 2,120 elements, 1,865 paint commands, content height about 9,700 px.

| Pass | First render (cold parse cache) | Repeat render (images/scroll) |
| --- | --- | --- |
| Style | 1.7 s | 0.6 s |
| Layout | 0.13 s | 0.08 s |
| Paint | 0.02 s | 0.02 s |

These are desktop-class Node numbers; mobile devices will be slower. Coverage remains honest: pages built by JavaScript will still show the script-required notice.

## Methodology notes

- `scripts/bench.mjs` warms up with one render, then takes the median of 7 full `renderHTML` runs. The browser benchmark warms up once and takes the median of 5.
- Timings use `performance.now()` where available, else `Date.now()`.
- Resource size in the browser comes from the Resource Timing API (`decodedBodySize`, falling back to `transferSize`); it reads 0 for cached assets, which the benchmark view labels as "Cached or unavailable".
- Memory comes from `performance.memory` where the browser exposes it (Chromium); Firefox and Safari do not, and the view says so.
