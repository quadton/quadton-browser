// Benchmark view: measures the engine and the shell on the current device.

import { renderHTML, walkElements, type RenderTimings } from '@quadton/engine';
import { h, clear, svgIcon } from './dom';
import { measureTextCanvas } from '../viewer/renderer';
import { formatBytes } from '../lib/url';
import { APP_VERSION } from '../pages/internal';

export interface BenchHost {
  getLastTimings(): RenderTimings | null;
  getLastPageInfo(): { title: string; nodes: number } | null;
}

interface BenchResult {
  htmlBytes: number;
  nodes: number;
  commands: number;
  contentHeight: number;
  timings: RenderTimings;
  runs: number;
  memory: number | null;
  jsBytes: number;
  cssBytes: number;
  htmlDocumentBytes: number;
  resources: number;
}

function stressHtml(sections: number): string {
  const rows: string[] = [];
  for (let s = 0; s < sections; s++) {
    rows.push(`<h2>Section ${s + 1}: rendering at speed</h2>`);
    rows.push(`<p class="lead">Paragraph <b>${s + 1}</b> with <a href="quadton://gallery">a link</a>, <code>inline code</code> and enough words to wrap across several lines in the article column so line breaking, text measurement and paint commands are exercised for real.</p>`);
    for (let p = 0; p < 3; p++) {
      rows.push(`<p>The engine tokenizes HTML, parses it into a DOM, resolves the CSS cascade, lays out block and inline boxes and produces a flat list of paint commands. This paragraph exists to add real text to the benchmark document, with numbers like ${s * 17 + p} and words of different lengths.</p>`);
    }
    rows.push(`<ul><li>Tokenizer item ${s}</li><li>Parser item ${s}</li><li>Layout item ${s}</li></ul>`);
    rows.push(`<div class="cards">${[0, 1, 2]
      .map((c) => `<div class="card"><span class="tag">Card ${c + 1}</span><h3>Flex child</h3><p>Flexbox row with wrapping, gaps and borders for section ${s + 1}.</p></div>`)
      .join('')}</div>`);
    rows.push(`<table><thead><tr><th>Stage</th><th>Work</th><th>Budget</th></tr></thead><tbody><tr><td>Parse</td><td>${s + 1}</td><td>4 ms</td></tr><tr><td>Style</td><td>${s + 1}</td><td>4 ms</td></tr><tr><td>Layout</td><td>${s + 1}</td><td>8 ms</td></tr><tr><td>Paint</td><td>${s + 1}</td><td>2 ms</td></tr></tbody></table>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>Benchmark document</title><style>
  html, body { margin: 0; padding: 0; background-color: #f5f5f7; }
  body { color: #1d1d1f; font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; font-size: 16px; line-height: 1.6; }
  .wrap { max-width: 820px; margin: 0 auto; padding: 24px; }
  h2 { font-size: 22px; margin: 26px 0 8px 0; letter-spacing: -0.01em; }
  p { margin: 0 0 12px 0; }
  code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 13px; background-color: #ececf1; padding: 1px 5px; border-radius: 5px; }
  a { color: #0a7fc2; text-decoration: none; }
  .cards { display: flex; flex-wrap: wrap; gap: 12px; margin: 12px 0; }
  .card { flex: 1 1 220px; background-color: #ffffff; border: 1px solid #e3e3e8; border-radius: 14px; padding: 14px; }
  .card h3 { font-size: 15px; margin: 6px 0 4px 0; }
  .tag { display: inline-block; padding: 2px 8px; border-radius: 999px; background-color: #e7f5fe; color: #0a7fc2; font-size: 11px; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; }
  th, td { text-align: left; padding: 7px 9px; border-bottom: 1px solid #e3e3e8; font-size: 14px; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #6e6e73; }
  </style></head><body><div class="wrap"><h1>Benchmark document</h1>${rows.join('')}</div></body></html>`;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function runBench(): BenchResult {
  const html = stressHtml(12);
  const opts = { viewportWidth: 1200, viewportHeight: 800, measureText: measureTextCanvas };
  // Warm up once, then take the median of five full runs.
  const first = renderHTML(html, opts);
  let nodes = 0;
  walkElements(first.document, () => {
    nodes++;
  });
  const parse: number[] = [];
  const style: number[] = [];
  const layout: number[] = [];
  const paint: number[] = [];
  const total: number[] = [];
  let commands = first.commands.length;
  let contentHeight = first.layout.contentHeight;
  for (let i = 0; i < 5; i++) {
    const out = renderHTML(html, opts);
    parse.push(out.timings.parseMs);
    style.push(out.timings.styleMs);
    layout.push(out.timings.layoutMs);
    paint.push(out.timings.paintMs);
    total.push(out.timings.totalMs);
    commands = out.commands.length;
    contentHeight = out.layout.contentHeight;
  }
  const timings: RenderTimings = {
    parseMs: median(parse),
    styleMs: median(style),
    layoutMs: median(layout),
    paintMs: median(paint),
    totalMs: median(total),
  };
  const perf = performance as Performance & { memory?: { usedJSHeapSize: number } };
  const memory = perf.memory ? perf.memory.usedJSHeapSize : null;
  let jsBytes = 0;
  let cssBytes = 0;
  let resources = 0;
  try {
    for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
      const url = entry.name;
      const size = entry.decodedBodySize || entry.transferSize || 0;
      if (url.endsWith('.js') || entry.initiatorType === 'script') {
        jsBytes += size;
        resources++;
      } else if (url.endsWith('.css') || entry.initiatorType === 'link') {
        cssBytes += size;
        resources++;
      }
    }
  } catch {
    // Resource timing not available.
  }
  let htmlDocumentBytes = 0;
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (nav) htmlDocumentBytes = nav.decodedBodySize || 0;
  } catch {
    // ignore
  }
  return {
    htmlBytes: new Blob([html]).size,
    nodes,
    commands,
    contentHeight,
    timings,
    runs: 5,
    memory,
    jsBytes,
    cssBytes,
    htmlDocumentBytes,
    resources,
  };
}

export function renderBench(container: HTMLElement, host: BenchHost): void {
  clear(container);
  const result = runBench();
  const last = host.getLastTimings();
  const budget: [string, number, number][] = [
    ['Parse', result.timings.parseMs, 6],
    ['Style', result.timings.styleMs, 20],
    ['Layout', result.timings.layoutMs, 20],
    ['Paint', result.timings.paintMs, 6],
    ['Total', result.timings.totalMs, 60],
  ];
  const fmt = (n: number): string => `${n.toFixed(2)} ms`;

  const rows = budget
    .map(([label, value, limit]) => {
      const ok = value <= limit;
      return h('tr', {},
        h('td', { text: label }),
        h('td', { class: 'num mono', text: fmt(value) }),
        h('td', { class: 'mono', text: `${limit} ms` }),
        h('td', {}, h('span', { class: `bench-pill ${ok ? 'ok' : 'over'}`, text: ok ? 'Within budget' : 'Over budget' })),
      );
    });

  const lastBlock = last
    ? h('div', { class: 'bench-card' },
        h('h3', { text: 'Last real page' }),
        h('p', { class: 'bench-note', text: host.getLastPageInfo()?.title || 'Current or previous page' }),
        h('div', { class: 'bench-grid' },
          h('div', {}, h('span', { class: 'bench-k', text: 'Parse' }), h('span', { class: 'bench-v', text: fmt(last.parseMs) })),
          h('div', {}, h('span', { class: 'bench-k', text: 'Style' }), h('span', { class: 'bench-v', text: fmt(last.styleMs) })),
          h('div', {}, h('span', { class: 'bench-k', text: 'Layout' }), h('span', { class: 'bench-v', text: fmt(last.layoutMs) })),
          h('div', {}, h('span', { class: 'bench-k', text: 'Paint' }), h('span', { class: 'bench-v', text: fmt(last.paintMs) })),
          h('div', {}, h('span', { class: 'bench-k', text: 'Total' }), h('span', { class: 'bench-v', text: fmt(last.totalMs) })),
        ),
      )
    : null;

  const el = h('div', { class: 'bench-view' },
    h('div', { class: 'bench-inner' },
      h('div', { class: 'bench-head' },
        h('div', {},
          h('span', { class: 'bench-kicker', html: `${svgIcon('grid', 14)} Benchmarks` }),
          h('h1', { text: 'Engine benchmark' }),
          h('p', { class: 'bench-lede', text: 'Measured on this device, just now. The stress document is generated in memory: 12 sections with headings, paragraphs, lists, flex cards and tables.' }),
        ),
        h('button', { class: 'btn primary', type: 'button', onClick: () => renderBench(container, host) }, 'Run again'),
      ),
      h('div', { class: 'bench-stats' },
        h('div', { class: 'bench-stat' }, h('span', { class: 'bench-big', text: fmt(result.timings.totalMs) }), h('span', { class: 'bench-k', text: 'Full render (median of 5)' })),
        h('div', { class: 'bench-stat' }, h('span', { class: 'bench-big', text: formatBytes(result.htmlBytes) }), h('span', { class: 'bench-k', text: 'HTML input' })),
        h('div', { class: 'bench-stat' }, h('span', { class: 'bench-big', text: result.nodes.toLocaleString() }), h('span', { class: 'bench-k', text: 'DOM elements' })),
        h('div', { class: 'bench-stat' }, h('span', { class: 'bench-big', text: result.commands.toLocaleString() }), h('span', { class: 'bench-k', text: 'Paint commands' })),
      ),
      h('div', { class: 'bench-card' },
        h('h3', { text: `Stress document: parse, style, layout and paint (median of ${result.runs} runs)` }),
        h('table', { class: 'bench-table' },
          h('thead', {}, h('tr', {}, h('th', { text: 'Stage' }), h('th', { text: 'Measured' }), h('th', { text: 'Budget' }), h('th', { text: 'Result' }))),
          h('tbody', {}, ...rows),
        ),
        h('p', { class: 'bench-note', text: `Content height ${Math.round(result.contentHeight)} px in a 1200 px viewport. Budgets are the targets published in docs/BENCHMARKS.md, not browser limits.` }),
      ),
      lastBlock,
      h('div', { class: 'bench-card' },
        h('h3', { text: 'Shell and memory' }),
        h('div', { class: 'bench-grid' },
          h('div', {}, h('span', { class: 'bench-k', text: 'JavaScript size' }), h('span', { class: 'bench-v', text: result.jsBytes ? formatBytes(result.jsBytes) : 'Cached or unavailable' })),
          h('div', {}, h('span', { class: 'bench-k', text: 'CSS size' }), h('span', { class: 'bench-v', text: result.cssBytes ? formatBytes(result.cssBytes) : 'Inline or cached' })),
          h('div', {}, h('span', { class: 'bench-k', text: 'HTML document' }), h('span', { class: 'bench-v', text: result.htmlDocumentBytes ? formatBytes(result.htmlDocumentBytes) : 'Cached or unavailable' })),
          h('div', {}, h('span', { class: 'bench-k', text: 'JS heap in use' }), h('span', { class: 'bench-v', text: result.memory ? formatBytes(result.memory) : 'Not exposed by this browser' })),
          h('div', {}, h('span', { class: 'bench-k', text: 'CPU threads' }), h('span', { class: 'bench-v', text: String(navigator.hardwareConcurrency || 'unknown') })),
        ),
        h('p', { class: 'bench-note', text: 'Size figures use the browser Resource Timing API and are 0 when assets come from the memory cache. Reload with the network panel open for exact transfer sizes.' }),
      ),
      h('div', { class: 'bench-card' },
        h('h3', { text: 'Environment' }),
        h('p', { class: 'bench-note mono', text: `${APP_VERSION} \u00b7 ${navigator.userAgent}` }),
        h('p', { class: 'bench-note', text: 'Benchmarks measure single-threaded engine work in your browser. Results vary with CPU, power mode and browser. Numbers are never sent anywhere.' }),
      ),
    ),
  );
  container.appendChild(el);
}
