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
| Parse | 2.77 ms | 6 ms | within |
| Style | 46.76 ms | 20 ms | over |
| Layout | 36.39 ms | 20 ms | over |
| Paint | 6.04 ms | 6 ms | at limit |
| **Total** | **123.62 ms** | **60 ms** | **over** |

Browser timings differ because text is measured with the browser font stack, which is usually faster than the Node heuristic for repeated strings, and because JIT warm-up differs. The in-app benchmark shows the live numbers for your device and marks each stage against the same budgets.

Honest conclusion: parse and paint are where they should be for an alpha; style and layout are the main performance debt. Likely causes: selector matching walks ancestors for every element and property lookups rebuild values in hot layout loops. Both are listed first in [ROADMAP.md](ROADMAP.md) v1.1.

## Shell bundle size

From the production build on 2026-12-17 (`npm run build`, Vite 5, gzip level 9 measured by `scripts/bench.mjs`):

| Asset | Raw | Gzip |
| --- | --- | --- |
| JavaScript (engine + shell) | 278.1 KB | 83.5 KB |
| CSS | 19.5 KB | 4.3 KB |

The bundle contains the full engine and the shell; there is no code splitting and no runtime dependency beyond the engine. Brand SVG files are served separately and cached.

Other size limits in the alpha:

- Fetch proxy: 4 MB per download, 2 MB per text response, 10 s timeout, 5 redirects.
- Browser: 12 MB per download, 8 MB per image, 24 images and 4 stylesheets per page.

## Methodology notes

- `scripts/bench.mjs` warms up with one render, then takes the median of 7 full `renderHTML` runs. The browser benchmark warms up once and takes the median of 5.
- Timings use `performance.now()` where available, else `Date.now()`.
- Resource size in the browser comes from the Resource Timing API (`decodedBodySize`, falling back to `transferSize`); it reads 0 for cached assets, which the benchmark view labels as "Cached or unavailable".
- Memory comes from `performance.memory` where the browser exposes it (Chromium); Firefox and Safari do not, and the view says so.
