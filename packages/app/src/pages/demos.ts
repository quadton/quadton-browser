// Offline demo pages, rendered by the Quadton engine. All artwork is inline SVG
// data, so these pages need no network at all.

import { escapeHtml } from '../lib/url';
import { APP_VERSION, INTERNAL_THEMES } from './internal';

type Theme = 'light' | 'dark';

function svgData(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/\s{2,}/g, ' ').trim())}`;
}

const ART = {
  hills: svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="420" viewBox="0 0 960 420">
    <rect width="960" height="420" fill="#0B1E2D"/>
    <circle cx="760" cy="110" r="58" fill="#FBD020"/>
    <path d="M0 320 L180 190 L330 280 L470 150 L640 300 L790 210 L960 310 L960 420 L0 420 Z" fill="#174B66"/>
    <path d="M0 370 L140 290 L290 350 L430 260 L600 360 L760 300 L960 370 L960 420 L0 420 Z" fill="#5AC8FA"/>
    <path d="M0 400 L200 360 L420 395 L650 355 L820 395 L960 375 L960 420 L0 420 Z" fill="#0A2A3D"/>
  </svg>`),
  orbit: svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">
    <rect width="640" height="400" fill="#101014"/>
    <circle cx="320" cy="200" r="120" fill="none" stroke="#FBD020" stroke-width="10"/>
    <circle cx="320" cy="200" r="62" fill="#FBD020"/>
    <ellipse cx="320" cy="200" rx="230" ry="70" fill="none" stroke="#5AC8FA" stroke-width="6" transform="rotate(-18 320 200)"/>
    <circle cx="523" cy="146" r="16" fill="#5AC8FA"/>
    <circle cx="110" cy="252" r="9" fill="#F5F5F7"/>
  </svg>`),
  cup: svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#FDE9A8"/>
    <rect x="120" y="110" width="130" height="120" rx="22" fill="#1C1C1E"/>
    <rect x="250" y="140" width="54" height="60" rx="22" fill="none" stroke="#1C1C1E" stroke-width="16"/>
    <rect x="150" y="80" width="70" height="34" rx="10" fill="#FFFFFF"/>
    <circle cx="320" cy="80" r="26" fill="#5AC8FA"/>
  </svg>`),
  grid: svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#E7F5FE"/>
    <rect x="40" y="40" width="140" height="140" rx="24" fill="#5AC8FA"/>
    <rect x="220" y="40" width="140" height="60" rx="18" fill="#0A7FC2"/>
    <rect x="220" y="120" width="140" height="60" rx="18" fill="#FBD020"/>
    <rect x="40" y="200" width="320" height="60" rx="20" fill="#1C1C1E"/>
  </svg>`),
  coin: svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#F5F5F7"/>
    <circle cx="200" cy="150" r="96" fill="#FBD020"/>
    <circle cx="200" cy="150" r="96" fill="none" stroke="#D9AE0B" stroke-width="12"/>
    <path d="M170 95 L230 95 L230 150 Q230 182 200 182 Q170 182 170 150 Z" fill="#1C1C1E"/>
    <rect x="238" y="150" width="22" height="46" rx="6" fill="#1C1C1E"/>
  </svg>`),
  leaf: svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#12331F"/>
    <path d="M200 50 C310 90 320 210 200 250 C80 210 90 90 200 50 Z" fill="#5BD37E"/>
    <rect x="194" y="80" width="12" height="150" rx="6" fill="#12331F"/>
    <path d="M200 150 L130 110 M200 180 L270 140" stroke="#12331F" stroke-width="10" stroke-linecap="round" fill="none"/>
  </svg>`),
  stone: svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#1C1C2E"/>
    <ellipse cx="200" cy="160" rx="120" ry="86" fill="#8E8EA8"/>
    <ellipse cx="170" cy="130" rx="54" ry="30" fill="#B4B4CC" transform="rotate(-16 170 130)"/>
    <circle cx="300" cy="70" r="14" fill="#FBD020"/>
    <circle cx="90" cy="230" r="8" fill="#5AC8FA"/>
  </svg>`),
  portrait: svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#2A1E3F"/>
    <circle cx="200" cy="118" r="56" fill="#FBD020"/>
    <path d="M90 300 Q90 190 200 190 Q310 190 310 300 Z" fill="#5AC8FA"/>
    <rect x="160" y="108" width="16" height="16" rx="8" fill="#2A1E3F"/>
    <rect x="224" y="108" width="16" height="16" rx="8" fill="#2A1E3F"/>
  </svg>`),
  wave: svgData(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="360" viewBox="0 0 960 360">
    <rect width="960" height="360" fill="#0A2A3D"/>
    <path d="M0 200 Q120 140 240 200 T480 200 T720 200 T960 200 L960 360 L0 360 Z" fill="#0A7FC2"/>
    <path d="M0 240 Q120 180 240 240 T480 240 T720 240 T960 240 L960 360 L0 360 Z" fill="#5AC8FA"/>
    <path d="M0 290 Q120 240 240 290 T480 290 T720 290 T960 290 L960 360 L0 360 Z" fill="#FBD020"/>
  </svg>`),
};

function demoTop(theme: Theme, active: string): string {
  const links: [string, string, string][] = [
    ['article', 'Article', 'quadton://demo/article'],
    ['shop', 'Shop', 'quadton://demo/shop'],
    ['forms', 'Forms', 'quadton://demo/forms'],
    ['css', 'CSS', 'quadton://demo/css'],
    ['long', 'Long page', 'quadton://demo/long'],
    ['images', 'Images', 'quadton://demo/images'],
  ];
  const nav = links.map(([key, label, href]) => `<a href="${href}" class="${key === active ? 'on' : ''}">${label}</a>`).join('');
  return `<div class="demobar"><a class="demobrand" href="quadton://gallery">Gallery</a><span class="demonav">${nav}</span></div>`;
}

function demoDoc(opts: { title: string; theme: Theme; css: string; body: string; active: string }): string {
  const t = INTERNAL_THEMES[opts.theme];
  const base = `
  :root { --bg: ${t.bg}; --surface: ${t.surface}; --surface-2: ${t.surface2}; --ink: ${t.ink}; --muted: ${t.muted}; --line: ${t.line}; --accent: ${t.accent}; --accent-strong: ${t.accentStrong}; --accent-ink: ${t.accentInk}; --chip: ${t.chip}; --code: ${t.code}; }
  html, body { margin: 0; padding: 0; background-color: var(--bg); }
  body { color: var(--ink); font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; font-size: 16px; line-height: 1.6; }
  a { color: var(--accent-strong); text-decoration: none; }
  .demobar { display: flex; align-items: center; justify-content: space-between; max-width: 980px; margin: 0 auto; padding: 16px 24px; font-size: 13px; }
  .demobrand { font-weight: 800; color: var(--ink); font-size: 14px; }
  .demonav a { color: var(--muted); margin-left: 14px; font-weight: 500; }
  .demonav a.on { color: var(--ink); font-weight: 700; }
  .crumbs { max-width: 980px; margin: 0 auto; padding: 0 24px; font-size: 12px; color: var(--muted); }
  @media (max-width: 640px) { .demonav { display: none; } }
  `;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(opts.title)} \u2014 Quadton demo</title><style>${base}${opts.css}</style></head><body>${demoTop(opts.theme, opts.active)}${opts.body}</body></html>`;
}

// ---------------------------------------------------------------------------
// 1. Article (reader mode demo)
// ---------------------------------------------------------------------------

export function articleDemo(theme: Theme): string {
  const t = INTERNAL_THEMES[theme];
  const css = `
  .hero { max-width: 980px; margin: 0 auto; padding: 18px 24px 0 24px; }
  .kicker { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent-strong); margin-bottom: 10px; }
  h1 { font-size: 44px; line-height: 1.12; letter-spacing: -0.03em; font-weight: 800; margin: 0 0 16px 0; max-width: 760px; }
  .standfirst { font-size: 19px; line-height: 1.5; color: var(--muted); max-width: 680px; margin: 0 0 20px 0; }
  .byline { display: flex; align-items: center; margin-bottom: 8px; font-size: 13.5px; color: var(--muted); }
  .avatar { width: 36px; height: 36px; border-radius: 18px; background-color: var(--accent); margin-right: 10px; }
  .byline b { color: var(--ink); display: block; font-size: 14px; }
  .hero-img { display: block; width: 100%; max-width: 980px; margin: 20px auto 8px auto; border-radius: 20px; }
  .hero-wrap { max-width: 980px; margin: 0 auto; padding: 0 0; }
  .cap { max-width: 980px; margin: 0 auto 26px auto; padding: 0 24px; font-size: 12.5px; color: var(--muted); }
  .article { max-width: 700px; margin: 0 auto; padding: 0 24px 70px 24px; }
  .article p { margin: 0 0 20px 0; font-size: 17.5px; line-height: 1.68; }
  .article h2 { font-size: 25px; letter-spacing: -0.02em; margin: 34px 0 12px 0; line-height: 1.25; }
  .dropcap { float: none; }
  .first::first-letter { font-weight: 800; }
  blockquote { margin: 26px 0; padding: 4px 0 4px 22px; border-left: 4px solid var(--accent); font-size: 23px; line-height: 1.4; font-weight: 600; letter-spacing: -0.01em; color: var(--ink); }
  blockquote cite { display: block; font-size: 13px; font-weight: 500; color: var(--muted); font-style: normal; margin-top: 8px; }
  ul, ol { margin: 0 0 20px 0; padding-left: 26px; }
  li { margin-bottom: 8px; font-size: 17px; line-height: 1.6; }
  code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 14px; background-color: var(--code); padding: 2px 6px; border-radius: 6px; }
  pre { background-color: var(--code); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px; white-space: pre-wrap; font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 13.5px; line-height: 1.55; margin: 0 0 22px 0; }
  figure { margin: 26px 0; }
  figure img { display: block; width: 100%; border-radius: 16px; }
  figcaption { font-size: 12.5px; color: var(--muted); margin-top: 8px; }
  .pill { display: inline-block; padding: 4px 11px; border-radius: 999px; background-color: var(--chip); color: var(--accent-strong); font-size: 12px; font-weight: 600; margin-right: 6px; }
  .tags { margin-top: 30px; padding-top: 18px; border-top: 1px solid var(--line); }
  @media (max-width: 640px) { h1 { font-size: 31px; } .standfirst { font-size: 17px; } .article p { font-size: 16.5px; } blockquote { font-size: 20px; } }
  `;
  const body = `
  <div class="hero">
    <span class="kicker">Engineering</span>
    <h1>Why a smaller browser is a safer browser</h1>
    <p class="standfirst">Modern browsers are operating systems. Quadton takes the opposite road: a small engine that renders clear pages, stores nothing it does not need and runs no page scripts.</p>
    <div class="byline"><span class="avatar"></span><span><b>Genesis (Bunny)</b>Founder, Quadton \u00b7 8 min read</span></div>
  </div>
  <div class="hero-wrap"><img class="hero-img" src="${ART.hills}" alt="Abstract hills at dusk"></div>
  <div class="cap">A landscape drawn in SVG and painted by the Quadton engine with a single image draw call.</div>
  <div class="article">
    <p class="first">Every page you open asks your browser to run code from a stranger. Most of the time that code is harmless. Sometimes it reads your screen, your keystrokes or your location, and often it follows you from site to site without asking.</p>
    <p>Quadton Browser v1 alpha starts from a different place. The rendering engine understands HTML and CSS, draws pixels on a canvas and does not execute JavaScript. The fetch proxy strips cookies and tracking headers. Private tabs write nothing to disk.</p>
    <h2>What a small engine gives you</h2>
    <p>A smaller engine is easier to reason about. We can list every feature it supports, and we can say with honesty what it does not support yet. That clarity is the point of an alpha release.</p>
    <ul>
      <li><b>Fewer attack surfaces.</b> No script engine, no plugin system, no cookie jar, no service workers.</li>
      <li><b>Predictable speed.</b> Rendering a page is a fixed pipeline: parse, style, lay out, paint.</li>
      <li><b>Lower memory.</b> The shell bundle is a few hundred kilobytes, not hundreds of megabytes.</li>
    </ul>
    <blockquote>If a feature cannot be explained in one page, it should not be on by default.<cite>Quadton design rule</cite></blockquote>
    <h2>Reading the web again</h2>
    <p>News sites are heavy. Between the ads, the consent walls and the video players, the article is often the smallest part of the download. Reader mode asks the engine for the main text block and rebuilds it as a clean page.</p>
    <figure>
      <img src="${ART.wave}" alt="Layered waves">
      <figcaption>Select Reader in the toolbar to strip this article to its text and images.</figcaption>
    </figure>
    <p>The reader extraction looks for the element with the highest density of paragraph text, keeps headings, lists, quotes, tables and images, and drops navigation, ads and scripts. The rebuilt page uses the same engine and the same theme colours.</p>
    <h2>What comes next</h2>
    <ol>
      <li>More layout coverage: floats, CSS grid basics and better tables.</li>
      <li>Optional JavaScript in a sandbox, off by default.</li>
      <li>Faster incremental reflow for very long pages.</li>
      <li>User-installed blocklists with signed updates.</li>
    </ol>
    <p>None of these need a tracking business model. The browser is free and open source under the MIT licence. There is nothing to monetise because there is nothing collected.</p>
    <pre>renderHTML(html, { viewportWidth: 980, viewportHeight: 800 })
  // parseMs 2.1 \u00b7 styleMs 1.4 \u00b7 layoutMs 3.8 \u00b7 paintMs 0.9</pre>
    <p>You can check the numbers on your own device on the <a href="quadton://bench">benchmark page</a>, or see the full engine story in the <a href="quadton://about">about page</a>.</p>
    <div class="tags"><span class="pill">Privacy</span><span class="pill">Engine</span><span class="pill">Alpha</span></div>
  </div>`;
  void t;
  return demoDoc({ title: 'Why a smaller browser is a safer browser', theme, css, body, active: 'article' });
}

// ---------------------------------------------------------------------------
// 2. Shop grid (flexbox)
// ---------------------------------------------------------------------------

export function shopDemo(theme: Theme): string {
  const css = `
  .shop-head { max-width: 980px; margin: 0 auto; padding: 12px 24px 6px 24px; display: flex; align-items: flex-end; justify-content: space-between; }
  .shop-head h1 { font-size: 32px; font-weight: 800; letter-spacing: -0.03em; margin: 0 0 4px 0; }
  .shop-head p { color: var(--muted); font-size: 14px; margin: 0; }
  .filter { display: inline-block; padding: 6px 13px; border-radius: 999px; background-color: var(--surface-2); color: var(--muted); font-size: 12.5px; font-weight: 600; margin-left: 6px; }
  .filter.on { background-color: var(--accent); color: var(--accent-ink); }
  .grid { display: flex; flex-wrap: wrap; gap: 18px; max-width: 980px; margin: 0 auto; padding: 18px 24px 70px 24px; }
  .card { flex: 1 1 250px; background-color: var(--surface); border: 1px solid var(--line); border-radius: 20px; padding: 14px; position: relative; }
  .card img { display: block; width: 100%; border-radius: 14px; }
  .badge { position: absolute; top: 24px; left: 24px; display: inline-block; padding: 4px 10px; border-radius: 999px; background-color: var(--accent); color: var(--accent-ink); font-size: 11px; font-weight: 700; letter-spacing: 0.03em; }
  .badge.dark { background-color: #1C1C1E; color: #FBD020; }
  .name { display: block; font-size: 16px; font-weight: 700; margin: 14px 2px 2px 2px; }
  .desc { display: block; font-size: 13px; color: var(--muted); margin: 0 2px 10px 2px; }
  .row { display: flex; align-items: center; justify-content: space-between; padding: 0 2px 4px 2px; }
  .price { font-size: 18px; font-weight: 800; letter-spacing: -0.01em; }
  .old { font-size: 13px; color: var(--muted); text-decoration: line-through; margin-left: 6px; }
  .add { display: inline-block; padding: 8px 14px; border-radius: 10px; background-color: var(--ink); color: var(--bg); font-size: 13px; font-weight: 700; }
  .note { max-width: 980px; margin: 0 auto; padding: 0 24px 60px 24px; color: var(--muted); font-size: 12.5px; }
  @media (max-width: 640px) { .shop-head { display: block; } .shop-head h1 { font-size: 26px; } .card { flex: 1 1 100%; } }
  `;
  const items: [string, string, string, string, string, string, string][] = [
    [ART.cup, 'Morning Cup', 'Ceramic mug with a matte glaze.', '18.00', '24.00', 'Sale', ''],
    [ART.grid, 'Layout Blocks', 'Stackable desk tiles, set of four.', '32.00', '', 'New', 'dark'],
    [ART.orbit, 'Orbit Poster', 'Printed on recycled 200 gsm paper.', '14.50', '', '', ''],
    [ART.coin, 'Banana Coin', 'A brass token for good luck.', '9.00', '12.00', 'Sale', ''],
    [ART.leaf, 'Leaf Notebook', 'Dot grid, 160 pages, lay-flat.', '16.00', '', 'New', 'dark'],
    [ART.stone, 'Stone Paperweight', 'Cast concrete with a soft finish.', '22.00', '', '', ''],
    [ART.portrait, 'Portrait Print', 'Four colour risograph, A3 size.', '28.00', '', '', ''],
    [ART.hills, 'Hills Print', 'Wide landscape print, A2 size.', '35.00', '', 'Limited', 'dark'],
  ];
  const cards = items
    .map(([img, name, desc, price, old, badge, badgeCls]) => {
      return `<div class="card">
        <img src="${img}" alt="${escapeHtml(name)}">
        ${badge ? `<span class="badge ${badgeCls}">${badge}</span>` : ''}
        <span class="name">${escapeHtml(name)}</span>
        <span class="desc">${escapeHtml(desc)}</span>
        <div class="row"><span><span class="price">$${price}</span>${old ? `<span class="old">$${old}</span>` : ''}</span><span class="add">Add to cart</span></div>
      </div>`;
    })
    .join('');
  const body = `
  <div class="shop-head">
    <div><h1>Quadton Supply</h1><p>Eight small objects for a calm desk. Static demo store, no checkout.</p></div>
    <div><span class="filter on">All</span><span class="filter">Desk</span><span class="filter">Prints</span></div>
  </div>
  <div class="grid">${cards}</div>
  <div class="note">Demo note: this page tests flexbox wrap, gap, flex-grow, absolute badges and image painting. Buttons are visual only and do not submit.</div>`;
  return demoDoc({ title: 'Quadton Supply', theme, css, body, active: 'shop' });
}

// ---------------------------------------------------------------------------
// 3. Forms and tables
// ---------------------------------------------------------------------------

export function formsDemo(theme: Theme): string {
  const css = `
  .wrap { max-width: 880px; margin: 0 auto; padding: 14px 24px 70px 24px; }
  h1 { font-size: 32px; font-weight: 800; letter-spacing: -0.03em; margin: 0 0 6px 0; }
  .lede { color: var(--muted); font-size: 14.5px; margin: 0 0 22px 0; max-width: 600px; }
  .card { background-color: var(--surface); border: 1px solid var(--line); border-radius: 18px; padding: 20px 22px; margin-bottom: 18px; }
  h2 { font-size: 17px; font-weight: 700; margin: 0 0 12px 0; }
  label { display: block; font-size: 13px; font-weight: 600; margin: 0 0 5px 0; }
  .field { margin-bottom: 14px; }
  .two { display: flex; gap: 14px; }
  .two .field { flex: 1 1 0px; }
  input[type="text"], input[type="email"], select, textarea { width: 100%; box-sizing: border-box; padding: 9px 11px; border: 1px solid #B9BCC6; border-radius: 9px; background-color: #FFFFFF; color: #1D1D1F; font-family: inherit; font-size: 14px; }
  input[type="text"], input[type="email"], select { height: 38px; }
  textarea { height: 92px; }
  .check { display: inline-block; margin-right: 16px; font-size: 14px; }
  .check input { margin-right: 6px; }
  .actions { margin-top: 6px; }
  button, input[type="submit"] { font-family: inherit; font-size: 14px; font-weight: 600; border-radius: 10px; padding: 9px 18px; margin-right: 8px; border: 1px solid #B9BCC6; background-color: var(--surface-2); color: var(--ink); }
  .primary { background-color: #0A84D6; border: 1px solid #0A84D6; color: #FFFFFF; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); padding: 9px 10px; border-bottom: 1px solid var(--line); }
  td { padding: 10px; border-bottom: 1px solid var(--line); font-size: 14px; }
  .num { text-align: right; }
  .tag { display: inline-block; padding: 2px 9px; border-radius: 999px; background-color: var(--chip); color: var(--accent-strong); font-size: 12px; font-weight: 600; }
  .tag.off { background-color: var(--surface-2); color: var(--muted); }
  .spaced { border-collapse: separate; border-spacing: 6px; margin-top: 6px; }
  .spaced td { border: 1px solid var(--line); border-radius: 8px; text-align: center; background-color: var(--surface); }
  .spaced th { border: none; text-align: center; }
  @media (max-width: 640px) { .two { display: block; } h1 { font-size: 26px; } }
  `;
  const body = `
  <div class="wrap">
    <h1>Forms and tables</h1>
    <p class="lede">The engine draws native form controls, tables, colspan and border spacing. Controls are display-only in v1 alpha: forms are not submitted.</p>

    <div class="card">
      <h2>Contact form</h2>
      <div class="two">
        <div class="field"><label for="f-name">Full name</label><input id="f-name" type="text" placeholder="Ada Lovelace" value=""></div>
        <div class="field"><label for="f-email">Email</label><input id="f-email" type="email" placeholder="ada@example.com" value=""></div>
      </div>
      <div class="two">
        <div class="field"><label for="f-topic">Topic</label><select id="f-topic"><option>General question</option><option selected>Bug report</option><option>Privacy request</option><option>Partnership</option></select></div>
        <div class="field"><label for="f-pass">Password field</label><input id="f-pass" type="password" value="quadton"></div>
      </div>
      <div class="field"><label for="f-msg">Message</label><textarea id="f-msg" placeholder="Tell us what happened...">The shop demo page looks great in the engine.</textarea></div>
      <div class="field"><span class="check"><input type="checkbox" checked> Send me a copy</span><span class="check"><input type="checkbox"> Add me to the newsletter</span></div>
      <div class="field"><span class="check"><input type="radio" name="plan" checked> Free</span><span class="check"><input type="radio" name="plan"> Supporter</span><span class="check"><input type="radio" name="plan"> Team</span></div>
      <div class="actions"><button class="primary">Send message</button><button>Save draft</button><button disabled>Disabled</button></div>
    </div>

    <div class="card">
      <h2>Privacy budget by feature</h2>
      <table>
        <thead><tr><th>Feature</th><th class="num">Requests</th><th class="num">Local data</th><th>Status</th></tr></thead>
        <tbody>
          <tr><td>Engine rendering</td><td class="num">0</td><td class="num">0 bytes</td><td><span class="tag">Offline</span></td></tr>
          <tr><td>Fetch proxy</td><td class="num">1 per page</td><td class="num">0 bytes</td><td><span class="tag">Required</span></td></tr>
          <tr><td>Blocklist</td><td class="num">0</td><td class="num">Bundled</td><td><span class="tag">Local</span></td></tr>
          <tr><td>Telemetry</td><td class="num">0</td><td class="num">0 bytes</td><td><span class="tag off">None</span></td></tr>
          <tr><td>Cookies</td><td class="num">0</td><td class="num">0 bytes</td><td><span class="tag off">Never stored</span></td></tr>
          <tr><td colspan="4"><b>Total for a normal page view:</b> one proxied request, zero tracking identifiers stored.</td></tr>
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>Border spacing and alignment</h2>
      <table class="spaced">
        <thead><tr><th>Mon</th><th>Tue</th><th>Wed</th><th>Thu</th><th>Fri</th></tr></thead>
        <tbody>
          <tr><td>Render</td><td>Style</td><td>Layout</td><td>Paint</td><td>Ship</td></tr>
          <tr><td>Parse</td><td>Cascade</td><td>Flex</td><td>Canvas</td><td>Test</td></tr>
        </tbody>
      </table>
    </div>
  </div>`;
  return demoDoc({ title: 'Forms and tables', theme, css, body, active: 'forms' });
}

// ---------------------------------------------------------------------------
// 4. CSS showcase
// ---------------------------------------------------------------------------

export function cssDemo(theme: Theme): string {
  const css = `
  .wrap { max-width: 920px; margin: 0 auto; padding: 14px 24px 70px 24px; }
  h1 { font-size: 32px; font-weight: 800; letter-spacing: -0.03em; margin: 0 0 6px 0; }
  .lede { color: var(--muted); font-size: 14.5px; margin: 0 0 22px 0; }
  .swatches { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 20px; }
  .swatch { flex: 1 1 110px; border-radius: 14px; padding: 14px 12px 12px 12px; height: 54px; font-size: 12px; font-weight: 700; }
  .card { background-color: var(--surface); border: 1px solid var(--line); border-radius: 18px; padding: 20px 22px; margin-bottom: 16px; }
  .card h2 { font-size: 17px; margin: 0 0 10px 0; }
  .p1 { font-size: 14px; margin: 0 0 6px 0; }
  .p2 { font-size: 17px; line-height: 1.65; margin: 0 0 6px 0; }
  .p3 { font-size: 21px; font-weight: 600; letter-spacing: -0.01em; margin: 0 0 6px 0; }
  .p4 { font-size: 13px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 0 0 8px 0; }
  .p5 { font-size: 15px; text-align: justify; color: var(--muted); margin: 0 0 8px 0; }
  .mono { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
  .serif { font-family: Georgia, "Times New Roman", serif; font-size: 18px; font-style: italic; }
  .line { width: 100%; height: 4px; border-radius: 2px; background-color: var(--accent); margin: 6px 0; }
  .line.short { width: 40%; }
  .line.mid { width: 70%; height: 8px; background-color: var(--ink); }
  .quote { margin: 8px 0 0 0; padding: 4px 0 4px 18px; border-left: 4px solid var(--accent); font-size: 18px; font-weight: 600; }
  code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 13px; background-color: var(--code); padding: 2px 6px; border-radius: 5px; }
  pre { background-color: var(--code); border-radius: 12px; padding: 14px 16px; font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 13px; line-height: 1.55; white-space: pre-wrap; margin: 10px 0 0 0; }
  .cols { display: flex; gap: 16px; }
  .col { flex: 1 1 0px; }
  .tile { background-color: var(--surface-2); border-radius: 12px; padding: 14px; font-size: 13px; color: var(--muted); margin-bottom: 10px; }
  .tile b { display: block; color: var(--ink); font-size: 14px; margin-bottom: 2px; }
  ul, ol { margin: 6px 0 0 0; padding-left: 24px; }
  li { margin-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); font-size: 13.5px; }
  tbody tr.alt td { background-color: var(--surface-2); }
  .mark { background-color: #FBD020; color: #1C1C1E; padding: 0 3px; border-radius: 3px; }
  .del { text-decoration: line-through; color: var(--muted); }
  .ins { text-decoration: underline; }
  @media (max-width: 640px) { .cols { display: block; } .col { margin-bottom: 8px; } h1 { font-size: 26px; } }
  `;
  const swatches: [string, string, string][] = [
    ['#FBD020', '#1C1C1E', 'Banana yellow'], ['#5AC8FA', '#08283A', 'Sky blue'], ['#F5F5F7', '#1D1D1F', 'Light grey'],
    ['#1C1C1E', '#F5F5F7', 'Dark grey'], ['#FDE9A8', '#1C1C1E', 'Cream'], ['#0A7FC2', '#FFFFFF', 'Deep blue'],
  ];
  const body = `
  <div class="wrap">
    <h1>CSS showcase</h1>
    <p class="lede">A tour of what the engine's CSS cascade, selectors and paint layer can do. No grid, gradients or shadows yet, by design.</p>
    <div class="swatches">
      ${swatches.map(([bg, fg, label]) => `<div class="swatch" style="background-color: ${bg}; color: ${fg};">${label}</div>`).join('')}
    </div>

    <div class="card">
      <h2>Typography</h2>
      <p class="p1">14px body text for secondary copy and captions.</p>
      <p class="p2">17px paragraph text with a 1.65 line height. Good line height matters more than any font choice, and the engine applies it to every line box.</p>
      <p class="p3">21px semibold subheading with tighter letter spacing.</p>
      <p class="p4">Small caps label with letter spacing</p>
      <p class="p5">Justified text is aligned on both edges by spreading the spaces between words on each line. It works well for wide columns and less well for narrow ones.</p>
      <p class="serif">A serif italic aside, set in Georgia.</p>
      <p class="mono">Mono: render(html) -&gt; { layout, commands }</p>
      <div class="quote">Design is not just what it looks like. Design is how it works.</div>
    </div>

    <div class="card">
      <h2>Rules, borders and spacing</h2>
      <div class="line"></div>
      <div class="line mid"></div>
      <div class="line short"></div>
      <p class="p1" style="margin-top: 14px;">Borders on all sides, border radius, and padding:</p>
      <div class="cols" style="margin-top: 8px;">
        <div class="col"><div style="border: 2px solid var(--accent); border-radius: 14px; padding: 14px; font-size: 13px;">2px sky border, 14px radius</div></div>
        <div class="col"><div style="border: 1px dashed var(--muted); border-radius: 10px; padding: 14px; font-size: 13px;">1px dashed border</div></div>
        <div class="col"><div style="border: 1px solid var(--line); border-radius: 0px; padding: 14px; font-size: 13px;">Square corners</div></div>
      </div>
    </div>

    <div class="card">
      <h2>Inline semantics</h2>
      <p class="p2">Text can be <b>bold</b>, <i>italic</i>, <a href="quadton://gallery">a link</a>, <code>inline code</code>, <span class="mark">highlighted</span>, <span class="del">removed</span>, <span class="ins">inserted</span>, H<sub>2</sub>O and x<sup>2</sup>. Long inline runs wrap at spaces and keep their decoration on every line fragment.</p>
    </div>

    <div class="card">
      <h2>Lists</h2>
      <div class="cols">
        <div class="col">
          <b class="p1">Unordered</b>
          <ul><li>Tokenizer</li><li>Parser</li><li>Cascade<ul><li>Selectors</li><li>Specificity</li></ul></li><li>Layout</li></ul>
        </div>
        <div class="col">
          <b class="p1">Ordered</b>
          <ol><li>Fetch through proxy</li><li>Stream and parse</li><li>Style and lay out</li><li>Paint on canvas</li></ol>
        </div>
      </div>
    </div>

    <div class="card">
      <h2>Table with alternating rows</h2>
      <table>
        <thead><tr><th>Stage</th><th>Input</th><th>Output</th></tr></thead>
        <tbody>
          <tr><td>Tokenize</td><td>HTML text</td><td>Tokens</td></tr>
          <tr class="alt"><td>Parse</td><td>Tokens</td><td>DOM tree</td></tr>
          <tr><td>Cascade</td><td>DOM + CSS</td><td>Computed styles</td></tr>
          <tr class="alt"><td>Layout</td><td>Style tree</td><td>Boxes</td></tr>
          <tr><td>Paint</td><td>Boxes</td><td>Canvas commands</td></tr>
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>Code block</h2>
      <pre>/* Theme colours are CSS custom properties */
:root {
  --bg: ${INTERNAL_THEMES[theme].bg};
  --accent: ${INTERNAL_THEMES[theme].accent};
  --ink: ${INTERNAL_THEMES[theme].ink};
}</pre>
    </div>
  </div>`;
  return demoDoc({ title: 'CSS showcase', theme, css, body, active: 'css' });
}

// ---------------------------------------------------------------------------
// 5. Long page
// ---------------------------------------------------------------------------

export function longDemo(theme: Theme): string {
  const css = `
  .wrap { max-width: 720px; margin: 0 auto; padding: 14px 24px 80px 24px; }
  h1 { font-size: 32px; font-weight: 800; letter-spacing: -0.03em; margin: 0 0 6px 0; }
  .lede { color: var(--muted); font-size: 14.5px; margin: 0 20px 22px 0; }
  h2 { font-size: 21px; margin: 30px 0 8px 0; letter-spacing: -0.01em; }
  p { font-size: 16px; line-height: 1.65; margin: 0 0 14px 0; }
  .marker { display: inline-block; padding: 2px 9px; border-radius: 999px; background-color: var(--chip); color: var(--accent-strong); font-size: 12px; font-weight: 700; margin-bottom: 6px; }
  `;
  const topics = ['Rendering', 'Privacy', 'Layout', 'Streaming', 'Colour', 'Type', 'Memory', 'Testing', 'Themes', 'Caching'];
  const sentences = [
    'A long page tests scrolling, incremental rendering and paint cost at the same time.',
    'The engine lays out the whole document, then paints only the commands the viewport needs.',
    'Each section here adds real content, so the scroll height grows with every block.',
    'Measured on this device, the timings appear on the benchmark page in the gallery.',
    'Text wraps at the column width, and line height stays stable from top to bottom.',
    'If scrolling feels slow, the paint layer is the first place to look for work to skip.',
  ];
  let body = `<div class="wrap"><h1>A long page</h1><p class="lede">Ten sections with several paragraphs each. Scroll with the mouse wheel, the arrow keys, Page Down or the scrollbar. Use Ctrl/Cmd+F to test find in page.</p>`;
  for (let s = 1; s <= 10; s++) {
    body += `<span class="marker">Section ${s} of 10</span><h2>${s}. ${topics[s - 1]}</h2>`;
    for (let p = 0; p < 5; p++) {
      const a = sentences[(s + p) % sentences.length];
      const b = sentences[(s * 2 + p + 1) % sentences.length];
      body += `<p>${a} ${b} Paragraph ${s}.${p + 1} of 50 on this page. The budget for a full layout of a page this size is well under sixteen milliseconds on a modern laptop, and the benchmark view shows the live numbers for your device.</p>`;
    }
  }
  body += `</div>`;
  return demoDoc({ title: 'Long page', theme, css, body, active: 'long' });
}

// ---------------------------------------------------------------------------
// 6. Images
// ---------------------------------------------------------------------------

export function imagesDemo(theme: Theme): string {
  const css = `
  .wrap { max-width: 940px; margin: 0 auto; padding: 14px 24px 70px 24px; }
  h1 { font-size: 32px; font-weight: 800; letter-spacing: -0.03em; margin: 0 0 6px 0; }
  .lede { color: var(--muted); font-size: 14.5px; margin: 0 0 20px 0; max-width: 620px; }
  .grid { display: flex; flex-wrap: wrap; gap: 16px; }
  figure { flex: 1 1 270px; margin: 0; background-color: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 12px; }
  figure img { display: block; width: 100%; border-radius: 10px; }
  figcaption { font-size: 12.5px; color: var(--muted); margin-top: 8px; line-height: 1.45; }
  figcaption b { color: var(--ink); display: block; font-size: 14px; margin-bottom: 2px; }
  .banner { display: block; width: 100%; border-radius: 18px; margin-bottom: 18px; }
  .sizes { display: flex; align-items: flex-end; gap: 18px; margin-top: 20px; background-color: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 18px; }
  .sizes img { border-radius: 10px; display: block; }
  @media (max-width: 640px) { .sizes { display: block; } .sizes img { margin-bottom: 12px; } h1 { font-size: 26px; } }
  `;
  const items: [string, string, string][] = [
    [ART.hills, 'Hills at dusk', 'Wide SVG art scaled to the column width.'],
    [ART.orbit, 'Orbit', 'Dark artwork with a yellow ring and a sky blue orbit.'],
    [ART.cup, 'Morning cup', 'Warm cream background, rounded shapes.'],
    [ART.grid, 'Layout blocks', 'Flat colour blocks on a light blue field.'],
    [ART.coin, 'Banana coin', 'A yellow token with a dark q on it.'],
    [ART.leaf, 'Leaf', 'Green leaf on a deep green field.'],
    [ART.stone, 'Stone', 'An ellipse with a highlight.'],
    [ART.portrait, 'Portrait', 'Simple portrait silhouette.'],
  ];
  const body = `
  <div class="wrap">
    <h1>Image page</h1>
    <p class="lede">All artwork here is inline SVG data decoded through the browser image pipeline, then painted into the canvas by the engine. Artwork below the first screen loads lazily when lazy loading is on.</p>
    <img class="banner" src="${ART.wave}" alt="Layered waves banner">
    <div class="grid">
      ${items.map(([src, title, cap]) => `<figure><img src="${src}" alt="${escapeHtml(title)}"><figcaption><b>${escapeHtml(title)}</b>${escapeHtml(cap)}</figcaption></figure>`).join('')}
    </div>
    <div class="sizes">
      <img src="${ART.coin}" width="56" height="56" alt="Small coin">
      <img src="${ART.coin}" width="88" height="88" alt="Medium coin">
      <img src="${ART.leaf}" width="64" height="64" alt="Small leaf">
      <span style="font-size: 13px; color: var(--muted);">Explicit width and height attributes: 56, 88 and 64 pixels. The engine scales the decoded image.</span>
    </div>
  </div>`;
  return demoDoc({ title: 'Image page', theme, css, body, active: 'images' });
}

/** Generic demo error page, rendered by the engine like any other error. */
export function demoErrorPage(theme: Theme): string {
  const t = INTERNAL_THEMES[theme];
  const body = `<div style="max-width: 560px; margin: 40px auto; text-align: center; padding: 0 24px;">
    <div style="width: 72px; height: 72px; border-radius: 24px; background-color: ${t.surface2}; display: inline-block; margin-bottom: 16px;"></div>
    <h1 style="font-size: 28px; margin: 0 0 8px 0; letter-spacing: -0.02em;">This is what a blocked page looks like</h1>
    <p style="color: ${t.muted}; font-size: 15px; line-height: 1.55; margin: 0 0 22px 0;">When the fetch proxy refuses a request, the engine renders a plain error page with the reason code, the address and three ways out: try again, open a new tab or visit the gallery.</p>
    <span style="display: inline-block; padding: 9px 16px; border-radius: 10px; background-color: ${t.accent}; color: ${t.accentInk}; font-weight: 600; font-size: 14px; margin-right: 8px;" data-action="nav:quadton://gallery">Open gallery</span>
    <span style="display: inline-block; padding: 9px 16px; border-radius: 10px; background-color: ${t.surface2}; color: ${t.ink}; font-weight: 600; font-size: 14px;" data-action="nav:quadton://demo/shop">Shop demo</span>
  </div>`;
  return demoDoc({ title: 'Error page sample', theme, css: '', body, active: '' });
}

export const DEMO_PAGES: Record<string, (theme: Theme) => string> = {
  'demo/article': articleDemo,
  'demo/shop': shopDemo,
  'demo/forms': formsDemo,
  'demo/css': cssDemo,
  'demo/long': longDemo,
  'demo/images': imagesDemo,
  'demo/error': demoErrorPage,
};

export function isDemoPath(path: string): boolean {
  return Object.prototype.hasOwnProperty.call(DEMO_PAGES, path);
}

export function buildDemo(path: string, theme: Theme): string {
  const fn = DEMO_PAGES[path];
  return fn ? fn(theme) : demoErrorPage(theme);
}

void APP_VERSION;
