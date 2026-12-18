// Built-in pages rendered by the Quadton engine (settings, history, bookmarks,
// downloads, privacy report, error pages, gallery shell). Interactive elements
// carry data-action attributes; the shell places accessible overlay buttons on them.

import { BLOCKLIST_VERSION, BUNDLED_BLOCKLIST, CATEGORY_LABELS, type BlockCategory } from '../lib/blocklist';
import { escapeHtml, formatBytes, formatDay, formatTime, prettyUrl } from '../lib/url';
import { siteDataOriginsOf, type PersistedState, type Settings } from '../state/store';
import { buildDemo, isDemoPath } from './demos';

export const APP_VERSION = '1.0.0-alpha.1';
export const PROXY_LIMITS = { timeoutSeconds: 10, maxDownloadMb: 4, maxHtmlMb: 2, maxRedirects: 5 };

export interface InternalTheme {
  bg: string;
  surface: string;
  surface2: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  accentStrong: string;
  accentInk: string;
  chip: string;
  code: string;
  switchOn: string;
  switchOff: string;
  danger: string;
  good: string;
}

export const INTERNAL_THEMES: Record<'light' | 'dark', InternalTheme> = {
  light: {
    bg: '#F5F5F7', surface: '#FFFFFF', surface2: '#EFEFF3', ink: '#1D1D1F', muted: '#6E6E73', line: '#E3E3E8',
    accent: '#5AC8FA', accentStrong: '#0A7FC2', accentInk: '#08283A', chip: '#E7F5FE', code: '#F2F2F6',
    switchOn: '#0A84D6', switchOff: '#C9C9D1', danger: '#C62828', good: '#1B7F3B',
  },
  dark: {
    bg: '#141416', surface: '#1C1C1E', surface2: '#2C2C2E', ink: '#F5F5F7', muted: '#A1A1AA', line: '#3A3A3C',
    accent: '#FBD020', accentStrong: '#FBD020', accentInk: '#1C1C1E', chip: '#2E2A17', code: '#232326',
    switchOn: '#FBD020', switchOff: '#4A4A4E', danger: '#FF6B6B', good: '#5BD37E',
  },
};

export function internalCss(themeName: 'light' | 'dark'): string {
  const t = INTERNAL_THEMES[themeName];
  return `
  :root {
    --bg: ${t.bg}; --surface: ${t.surface}; --surface-2: ${t.surface2}; --ink: ${t.ink}; --muted: ${t.muted};
    --line: ${t.line}; --accent: ${t.accent}; --accent-strong: ${t.accentStrong}; --accent-ink: ${t.accentInk};
    --chip: ${t.chip}; --code: ${t.code}; --switch-on: ${t.switchOn}; --switch-off: ${t.switchOff};
    --danger: ${t.danger}; --good: ${t.good};
  }
  html, body { margin: 0; padding: 0; background-color: var(--bg); }
  body { color: var(--ink); font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; font-size: 15px; line-height: 1.5; }
  a { color: var(--accent-strong); text-decoration: none; }
  h1 { font-size: 28px; font-weight: 800; letter-spacing: -0.02em; margin: 0 0 4px 0; }
  h2 { font-size: 17px; font-weight: 700; margin: 0 0 6px 0; }
  h3 { font-size: 14px; font-weight: 700; margin: 0 0 6px 0; }
  p { margin: 0 0 12px 0; }
  .page { max-width: 940px; margin: 0 auto; padding: 26px 28px 72px 28px; }
  .topbar { display: flex; align-items: center; justify-content: space-between; padding-bottom: 14px; margin-bottom: 24px; border-bottom: 1px solid var(--line); }
  .brand { display: flex; align-items: center; font-size: 17px; font-weight: 800; letter-spacing: -0.02em; color: var(--ink); }
  .brand img { width: 22px; height: 22px; margin-right: 8px; }
  .nav { display: flex; gap: 14px; font-size: 13px; }
  .nav a { color: var(--muted); font-weight: 500; }
  .nav a.on { color: var(--ink); font-weight: 700; }
  .lede { color: var(--muted); font-size: 14px; margin: 0 0 22px 0; max-width: 640px; }
  .card { background-color: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 18px 22px 14px 22px; margin-bottom: 16px; }
  .row { display: flex; align-items: center; justify-content: space-between; padding: 12px 0; border-bottom: 1px solid var(--line); }
  .row.last { border-bottom: none; }
  .row-main { flex: 1; padding-right: 20px; }
  .row-title { font-size: 15px; font-weight: 600; display: block; }
  .row-sub { font-size: 13px; color: var(--muted); display: block; margin-top: 2px; }
  .row-side { display: flex; align-items: center; }
  .switch { display: inline-block; width: 42px; height: 24px; border-radius: 12px; background-color: var(--switch-off); padding: 3px; margin-left: 8px; }
  .switch.on { background-color: var(--switch-on); }
  .knob { display: block; width: 18px; height: 18px; border-radius: 9px; background-color: #ffffff; }
  .switch.on .knob { margin-left: 18px; }
  .seg { display: inline-block; padding: 6px 14px; border-radius: 9px; border: 1px solid transparent; font-size: 13px; font-weight: 600; color: var(--muted); margin-left: 6px; }
  .seg.on { color: var(--accent-strong); border: 1px solid var(--accent-strong); font-weight: 800; }
  .btn { display: inline-block; padding: 8px 15px; border-radius: 10px; background-color: var(--surface-2); color: var(--ink); font-size: 13px; font-weight: 600; border: 1px solid var(--line); margin: 4px 8px 4px 0; }
  .btn.primary { background-color: var(--accent); color: var(--accent-ink); border: 1px solid var(--accent); }
  .btn.danger { color: var(--danger); }
  .chip { display: inline-block; padding: 2px 9px; border-radius: 999px; background-color: var(--chip); color: var(--accent-strong); font-size: 12px; font-weight: 600; }
  .chip.muted { background-color: var(--surface-2); color: var(--muted); }
  .muted { color: var(--muted); }
  .small { font-size: 13px; }
  .mono { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 13px; }
  .item-row { display: flex; align-items: center; justify-content: space-between; padding: 11px 0; border-bottom: 1px solid var(--line); }
  .item-row.last { border-bottom: none; }
  .item-main { flex: 1; padding-right: 16px; }
  .item-title { display: block; font-size: 15px; font-weight: 600; color: var(--ink); overflow-wrap: break-word; }
  .item-sub { display: block; font-size: 12.5px; color: var(--muted); margin-top: 2px; overflow-wrap: break-word; }
  .item-action { display: inline-block; font-size: 12.5px; font-weight: 600; color: var(--muted); padding: 5px 10px; border-radius: 8px; background-color: var(--surface-2); white-space: nowrap; }
  .group-title { font-size: 12px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; margin: 18px 0 2px 2px; }
  .empty { text-align: center; padding: 38px 20px 30px 20px; color: var(--muted); }
  .empty-title { display: block; font-size: 17px; font-weight: 700; color: var(--ink); margin-bottom: 6px; }
  .empty-art { display: block; width: 54px; height: 54px; border-radius: 18px; background-color: var(--chip); margin: 0 auto 14px auto; opacity: 0.92; }
  .stat-grid { display: flex; flex-wrap: wrap; margin: 0 -8px 12px -8px; }
  .stat { flex: 1 1 170px; background-color: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 16px 18px; margin: 8px; }
  .stat-value { display: block; font-size: 30px; font-weight: 800; letter-spacing: -0.02em; }
  .stat-label { display: block; font-size: 12.5px; color: var(--muted); margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); padding: 8px 10px; border-bottom: 1px solid var(--line); font-weight: 700; }
  td { padding: 10px; border-bottom: 1px solid var(--line); font-size: 14px; vertical-align: middle; }
  .tiles { display: flex; flex-wrap: wrap; margin: 0 -8px; }
  .tile { flex: 1 1 250px; background-color: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 18px 20px; margin: 8px; display: block; color: var(--ink); }
  .tile-chip { display: block; font-size: 12px; font-weight: 700; color: var(--accent-strong); margin-bottom: 2px; }
  .tile-title { display: block; font-size: 16px; font-weight: 700; margin-bottom: 4px; color: var(--ink); }
  .tile-desc { display: block; font-size: 13px; color: var(--muted); line-height: 1.45; margin-bottom: 10px; }
  .hero { text-align: center; padding: 26px 20px 30px 20px; }
  .hero-art { display: inline-block; width: 76px; height: 76px; border-radius: 24px; background-color: var(--chip); margin-bottom: 16px; }
  .hero-art.bad { background-color: var(--surface-2); }
  .hero-art-img { display: inline-block; width: 76px; height: 76px; border-radius: 24px; background-color: var(--surface-2); margin-bottom: 16px; opacity: 0.92; }
  .hero h1 { font-size: 30px; margin-bottom: 8px; }
  .hero p { color: var(--muted); max-width: 520px; margin: 0 auto 10px auto; }
  .hero-code { font-size: 12px; color: var(--muted); margin-bottom: 20px; }
  .divider { height: 1px; background-color: var(--line); margin: 14px 0; }
  .footer-note { color: var(--muted); font-size: 12.5px; margin-top: 18px; text-align: center; }
  .site-origin { font-weight: 600; overflow-wrap: break-word; }
  @media (max-width: 640px) {
    .page { padding: 18px 16px 56px 16px; }
    .nav { display: none; }
    .topbar { margin-bottom: 18px; }
    h1 { font-size: 24px; }
    .stat { flex: 1 1 130px; }
  }
  `;
}

function switchHtml(on: boolean, action: string, label: string): string {
  return `<span class="switch${on ? ' on' : ''}" data-action="${escapeHtml(action)}" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${escapeHtml(label)}"><span class="knob"></span></span>`;
}

function btn(label: string, action: string, cls = ''): string {
  return `<span class="btn ${cls}" data-action="${escapeHtml(action)}" role="button">${escapeHtml(label)}</span>`;
}

export interface ShellOptions {
  title: string;
  active?: string;
  theme: 'light' | 'dark';
  body: string;
  extraCss?: string;
}

const NAV_ITEMS: [string, string][] = [
  ['gallery', 'Gallery'],
  ['settings', 'Settings'],
  ['history', 'History'],
  ['bookmarks', 'Bookmarks'],
  ['downloads', 'Downloads'],
  ['privacy', 'Privacy'],
];

export function pageShell(opts: ShellOptions): string {
  const t = INTERNAL_THEMES[opts.theme];
  const nav = NAV_ITEMS.map(([page, label]) => `<a href="quadton://${page}" class="${opts.active === page ? 'on' : ''}">${label}</a>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(opts.title)} \u2014 Quadton</title><style>${internalCss(opts.theme)}${opts.extraCss ?? ''}</style></head>
  <body><div class="page">
    <div class="topbar">
      <a class="brand" href="quadton://newtab"><img src="/brand/icon.svg" alt="">quadton</a>
      <span class="nav">${nav}</span>
    </div>
    ${opts.body}
    <div class="footer-note">Quadton Browser ${APP_VERSION} \u00b7 ${opts.theme === 'dark' ? 'Dark' : 'Light'} theme \u00b7 No telemetry</div>
  </div></body></html>`;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function settingsPage(ctx: { theme: 'light' | 'dark'; state: PersistedState; blocklistSize: number; bundledSize: number }): string {
  const s: Settings = ctx.state.settings;
  const themeSeg = (mode: 'light' | 'dark' | 'system', label: string) =>
    `<span class="seg${s.theme === mode ? ' on' : ''}" data-action="theme:${mode}" role="button">${label}</span>`;
  const updateInfo = ctx.state.blocklistUpdatedAt
    ? `Custom list updated ${new Date(ctx.state.blocklistUpdatedAt).toLocaleDateString()}${ctx.state.blocklistSource ? ` from <span class="mono">${escapeHtml(ctx.state.blocklistSource)}</span>` : ''}`
    : 'Using the bundled list only.';
  const body = `
    <h1>Settings</h1>
    <p class="lede">Everything is stored on this device only. Quadton Browser has no accounts, no sync and no telemetry.</p>

    <div class="card">
      <h2>Appearance</h2>
      <div class="row last">
        <div class="row-main"><span class="row-title">Theme</span><span class="row-sub">Follow the system or pick a theme. Light uses sky blue, dark uses banana yellow.</span></div>
        <div class="row-side">${themeSeg('light', 'Light')}${themeSeg('dark', 'Dark')}${themeSeg('system', 'System')}</div>
      </div>
    </div>

    <div class="card">
      <h2>Privacy</h2>
      <div class="row">
        <div class="row-main"><span class="row-title">Block ads and trackers</span><span class="row-sub">Requests to ${ctx.blocklistSize.toLocaleString()} known ad, analytics and tracking domains are stopped before they leave your device.</span></div>
        <div class="row-side">${switchHtml(s.blockAds, 'toggle:blockAds', 'Block ads and trackers')}</div>
      </div>
      <div class="row">
        <div class="row-main"><span class="row-title">HTTPS-first</span><span class="row-sub">Typed addresses and plain http links are upgraded to https when the site is not local.</span></div>
        <div class="row-side">${switchHtml(s.httpsFirst, 'toggle:httpsFirst', 'HTTPS-first')}</div>
      </div>
      <div class="row">
        <div class="row-main"><span class="row-title">Open new tabs as private tabs</span><span class="row-sub">Private tabs keep no history, bookmarks or site data. They are cleared when closed.</span></div>
        <div class="row-side">${switchHtml(s.privateByDefault, 'toggle:privateByDefault', 'Private tabs by default')}</div>
      </div>
      <div class="row last">
        <div class="row-main"><span class="row-title">Lazy image loading</span><span class="row-sub">Images outside the first screen load after the text is on screen.</span></div>
        <div class="row-side">${switchHtml(s.lazyImages, 'toggle:lazyImages', 'Lazy image loading')}</div>
      </div>
    </div>

    <div class="card">
      <h2>Blocklist</h2>
      <div class="row">
        <div class="row-main"><span class="row-title">Tracker and ad blocklist</span><span class="row-sub">${ctx.blocklistSize.toLocaleString()} domains blocked (${ctx.bundledSize} bundled, list version ${BLOCKLIST_VERSION}, ${ctx.state.blocklistExtra.length.toLocaleString()} from custom lists). ${updateInfo}</span></div>
        <div class="row-side">${btn('Update from URL', 'blocklist:update')}${btn('Reset', 'blocklist:reset')}</div>
      </div>
      <div class="row last">
        <div class="row-main"><span class="row-title">Cookies</span><span class="row-sub">Cookies are never stored. The fetch proxy removes Set-Cookie headers and never sends Cookie headers to sites.</span></div>
        <div class="row-side"><span class="chip">Always on</span></div>
      </div>
    </div>

    <div class="card">
      <h2>Browsing data</h2>
      <div class="row">
        <div class="row-main"><span class="row-title">Site data</span><span class="row-sub">${siteDataOriginsOf(ctx.state).length} site(s) have local data: zoom levels, image permissions, visit counts and history entries.</span></div>
        <div class="row-side">${btn('Manage site data', 'nav:quadton://sitedata')}</div>
      </div>
      <div class="row">
        <div class="row-main"><span class="row-title">History and downloads lists</span><span class="row-sub">${ctx.state.history.length} history entries, ${ctx.state.downloads.length} downloads, ${ctx.state.bookmarks.length} bookmarks.</span></div>
        <div class="row-side">${btn('Clear history', 'history:clear', 'danger')}${btn('Clear downloads', 'downloads:clear')}</div>
      </div>
      <div class="row">
        <div class="row-main"><span class="row-title">Privacy statistics</span><span class="row-sub">${ctx.state.counters.blocked.toLocaleString()} requests blocked out of ${ctx.state.counters.requests.toLocaleString()} requests.</span></div>
        <div class="row-side">${btn('Reset statistics', 'privacy:reset')}</div>
      </div>
      <div class="row last">
        <div class="row-main"><span class="row-title">Reset settings</span><span class="row-sub">Restore the default settings. Bookmarks, history and downloads stay.</span></div>
        <div class="row-side">${btn('Reset settings', 'settings:reset')}</div>
      </div>
    </div>

    <div class="card">
      <h2>Search</h2>
      <div class="row last">
        <div class="row-main"><span class="row-title">Search engine</span><span class="row-sub">DuckDuckGo HTML endpoint. Searches go through the fetch proxy; no API key or account is used.</span></div>
        <div class="row-side"><span class="chip">DuckDuckGo</span></div>
      </div>
    </div>

    <div class="card">
      <h2>About and help</h2>
      <div class="row last">
        <div class="row-main"><span class="row-title">Quadton Browser ${APP_VERSION}</span><span class="row-sub">Open source under the MIT licence. Rendered by the Quadton engine.</span></div>
        <div class="row-side">${btn('Shortcuts', 'nav:quadton://shortcuts')}${btn('About', 'nav:quadton://about')}</div>
      </div>
    </div>
  `;
  return pageShell({ title: 'Settings', active: 'settings', theme: ctx.theme, body });
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export function historyPage(ctx: { theme: 'light' | 'dark'; state: PersistedState }): string {
  const entries = ctx.state.history.slice(0, 200);
  let body = `<h1>History</h1><p class="lede">${ctx.state.history.length} entries, stored only in this browser. Private tabs never add entries here.</p>`;
  if (!entries.length) {
    body += `<div class="card empty"><img class="empty-art" src="/brand/icon.svg" alt=""><span class="empty-title">No history yet</span>Pages you visit in a normal tab will show up here.</div>`;
  } else {
    body += `<div class="card" style="padding-top: 8px; padding-bottom: 8px;">`;
    let lastDay = '';
    let index = 0;
    for (const h of entries) {
      const day = formatDay(h.time);
      if (day !== lastDay) {
        body += `<div class="group-title">${escapeHtml(day)}</div>`;
        lastDay = day;
      }
      index++;
      const last = index === entries.length ? ' last' : '';
      body += `<div class="item-row${last}">
        <a class="item-main" href="${escapeHtml(h.url)}"><span class="item-title">${escapeHtml(h.title || h.url)}</span><span class="item-sub">${escapeHtml(prettyUrl(h.url))} \u00b7 ${formatTime(h.time)}${h.visits > 1 ? ` \u00b7 ${h.visits} visits` : ''}</span></a>
        <span class="item-action" data-action="history:remove:${escapeHtml(h.id)}" role="button">Remove</span>
      </div>`;
    }
    body += `</div>`;
    body += `<div>${btn('Clear all history', 'history:clear', 'danger')}</div>`;
  }
  return pageShell({ title: 'History', active: 'history', theme: ctx.theme, body });
}

// ---------------------------------------------------------------------------
// Bookmarks
// ---------------------------------------------------------------------------

export function bookmarksPage(ctx: { theme: 'light' | 'dark'; state: PersistedState }): string {
  const items = ctx.state.bookmarks;
  let body = `<h1>Bookmarks</h1><p class="lede">${items.length} bookmark${items.length === 1 ? '' : 's'}. Press Ctrl/Cmd+B or use the star to bookmark a page.</p>`;
  if (!items.length) {
    body += `<div class="card empty"><img class="empty-art" src="/brand/icon.svg" alt=""><span class="empty-title">No bookmarks yet</span>Open a page and select the star in the toolbar.</div>`;
  } else {
    body += `<div class="card" style="padding-top: 8px; padding-bottom: 8px;">`;
    items.forEach((b, i) => {
      const last = i === items.length - 1 ? ' last' : '';
      const href = b.url.startsWith('quadton://') ? b.url : b.url;
      body += `<div class="item-row${last}">
        <a class="item-main" href="${escapeHtml(href)}"><span class="item-title">${escapeHtml(b.title || b.url)}</span><span class="item-sub">${escapeHtml(prettyUrl(b.url))}</span></a>
        <span class="item-action" data-action="bookmarks:remove:${escapeHtml(b.id)}" role="button">Remove</span>
      </div>`;
    });
    body += `</div><div>${btn('Remove all bookmarks', 'bookmarks:clear', 'danger')}</div>`;
  }
  return pageShell({ title: 'Bookmarks', active: 'bookmarks', theme: ctx.theme, body });
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

export function downloadsPage(ctx: { theme: 'light' | 'dark'; state: PersistedState }): string {
  const items = ctx.state.downloads;
  let body = `<h1>Downloads</h1><p class="lede">${items.length} download${items.length === 1 ? '' : 's'}. Files are saved by your browser; this list is kept locally.</p>`;
  if (!items.length) {
    body += `<div class="card empty"><img class="empty-art" src="/brand/icon.svg" alt=""><span class="empty-title">No downloads yet</span>Select a link to a PDF, ZIP or other file to download it through the proxy.</div>`;
  } else {
    body += `<div class="card" style="padding-top: 8px; padding-bottom: 8px;">`;
    items.forEach((d, i) => {
      const last = i === items.length - 1 ? ' last' : '';
      const status = d.status === 'done' ? 'Completed' : 'Failed';
      body += `<div class="item-row${last}">
        <span class="item-main"><span class="item-title">${escapeHtml(d.filename)}</span><span class="item-sub">${escapeHtml(prettyUrl(d.url))} \u00b7 ${formatBytes(d.size)} \u00b7 ${status} \u00b7 ${new Date(d.time).toLocaleString()}</span></span>
        <span class="item-action" data-action="downloads:remove:${escapeHtml(d.id)}" role="button">Remove</span>
      </div>`;
    });
    body += `</div><div>${btn('Clear downloads list', 'downloads:clear', 'danger')}</div>`;
  }
  return pageShell({ title: 'Downloads', active: 'downloads', theme: ctx.theme, body });
}

// ---------------------------------------------------------------------------
// Privacy report
// ---------------------------------------------------------------------------

export function privacyPage(ctx: { theme: 'light' | 'dark'; state: PersistedState; blocklistSize: number; bundledSize: number }): string {
  const c = ctx.state.counters;
  const sites = Object.entries(c.perSite).sort((a, b) => b[1].blocked - a[1].blocked || b[1].requests - a[1].requests).slice(0, 50);
  const pct = c.requests > 0 ? Math.round((c.blocked / c.requests) * 100) : 0;

  const categories = new Map<BlockCategory, number>();
  for (const e of BUNDLED_BLOCKLIST) categories.set(e.category, (categories.get(e.category) ?? 0) + 1);
  const categoryRows = [...categories.entries()]
    .map(([cat, n]) => `<tr><td>${escapeHtml(CATEGORY_LABELS[cat])}</td><td>${n}</td></tr>`)
    .join('');

  const siteRows = sites.length
    ? sites
        .map(([origin, s]) => {
          const hosts = s.blockedHosts.slice(0, 4).map((h) => `<span class="chip muted" style="margin-right: 4px;">${escapeHtml(h)}</span>`).join('');
          return `<tr>
            <td class="site-origin">${escapeHtml(origin.replace(/^https?:\/\//, ''))}<span class="item-sub">${hosts || 'No trackers seen yet'}</span></td>
            <td>${s.blocked}</td>
            <td>${s.requests}</td>
            <td><span class="item-action" data-action="site:clear:${encodeURIComponent(origin)}" role="button">Clear data</span></td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="4" class="muted">No sites recorded yet. Browse to a page and check the shield icon.</td></tr>`;

  const body = `
    <h1>Privacy report</h1>
    <p class="lede">Quadton Browser sends no telemetry, stores no cookies and asks every site for no-referrer, Do Not Track and Global Privacy Control. This report is calculated on your device.</p>

    <div class="stat-grid">
      <div class="stat"><span class="stat-value">${c.blocked.toLocaleString()}</span><span class="stat-label">Requests blocked</span></div>
      <div class="stat"><span class="stat-value">${c.requests.toLocaleString()}</span><span class="stat-label">Requests seen</span></div>
      <div class="stat"><span class="stat-value">${pct}%</span><span class="stat-label">Blocked share</span></div>
      <div class="stat"><span class="stat-value">${ctx.blocklistSize.toLocaleString()}</span><span class="stat-label">Domains on the blocklist</span></div>
    </div>

    <div class="card">
      <h2>What was blocked on each site</h2>
      <p class="small muted">Requests to listed ad, analytics, tracking, social and fingerprinting domains are stopped before they are sent. Hosts listed below were blocked for that site.</p>
      <table>
        <thead><tr><th>Site</th><th>Blocked</th><th>Requests</th><th></th></tr></thead>
        <tbody>${siteRows}</tbody>
      </table>
      <div style="margin-top: 14px;">${btn('Reset statistics', 'privacy:reset', 'danger')}${btn('Clear all site data', 'sites:clear-all')}</div>
    </div>

    <div class="card">
      <h2>How Quadton protects you</h2>
      <div class="row"><div class="row-main"><span class="row-title">No telemetry</span><span class="row-sub">The app makes no analytics calls. It only contacts our own /api/proxy endpoint for addresses you open.</span></div></div>
      <div class="row"><div class="row-main"><span class="row-title">Strict fetch proxy</span><span class="row-sub">Only http and https on ports 80 and 443. Private, local and cloud-metadata addresses are blocked after DNS lookup. Redirects are re-checked. Responses are capped at ${PROXY_LIMITS.maxDownloadMb} MB and ${PROXY_LIMITS.timeoutSeconds} seconds.</span></div></div>
      <div class="row"><div class="row-main"><span class="row-title">Headers</span><span class="row-sub">Every fetch sends DNT: 1 and Sec-GPC: 1, never sends a Referer or Cookie, and the proxy drops Set-Cookie and other dangerous response headers.</span></div></div>
      <div class="row"><div class="row-main"><span class="row-title">Private tabs</span><span class="row-sub">Nothing from a private tab is written to disk: no history, no counters, no cache after the tab closes.</span></div></div>
      <div class="row last"><div class="row-main"><span class="row-title">JavaScript is off</span><span class="row-sub">The engine does not run scripts in v1 alpha. That removes most cross-site tracking, and it also means some sites look incomplete.</span></div></div>
    </div>

    <div class="card">
      <h2>Bundled blocklist categories (${ctx.bundledSize} domains, version ${BLOCKLIST_VERSION})</h2>
      <table><thead><tr><th>Category</th><th>Domains</th></tr></thead><tbody>${categoryRows}</tbody></table>
      <p class="small muted" style="margin-top: 12px;">Custom lists: ${ctx.state.blocklistExtra.length.toLocaleString()} domains. Add more in ${`<a href="quadton://settings">Settings</a>`}.</p>
    </div>
  `;
  return pageShell({ title: 'Privacy report', active: 'privacy', theme: ctx.theme, body });
}

// ---------------------------------------------------------------------------
// Site data manager (per-site clear)
// ---------------------------------------------------------------------------

export function siteDataPage(ctx: { theme: 'light' | 'dark'; state: PersistedState }): string {
  const origins = siteDataOriginsOf(ctx.state);
  const rows = origins.length
    ? origins
        .map((origin) => {
          const perms = ctx.state.permissions[origin] ?? {};
          const bits: string[] = [];
          if (perms.images) bits.push(`images: ${perms.images}`);
          if (ctx.state.zoom[origin]) bits.push(`zoom: ${Math.round(ctx.state.zoom[origin] * 100)}%`);
          const hist = ctx.state.history.filter((h) => {
            try {
              const u = new URL(h.url);
              return `${u.protocol}//${u.host}` === origin;
            } catch {
              return false;
            }
          }).length;
          if (hist) bits.push(`${hist} history`);
          const blocked = ctx.state.counters.perSite[origin]?.blocked ?? 0;
          if (blocked) bits.push(`${blocked} blocked`);
          return `<tr>
            <td class="site-origin">${escapeHtml(origin)}<span class="item-sub">${escapeHtml(bits.join(' \u00b7 ') || 'No data')}</span></td>
            <td><span class="item-action" data-action="site:clear:${encodeURIComponent(origin)}" role="button">Clear</span></td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="2" class="muted">No site data is stored. Cookies are never stored at all.</td></tr>`;
  const body = `
    <h1>Site data</h1>
    <p class="lede">Cookies are never stored, so there is no cookie jar to clear. Site data here means local zoom levels, image permissions, history entries and blocked-request counters for a site.</p>
    <div class="card">
      <table>
        <thead><tr><th>Site</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div style="margin-top: 14px;">${btn('Clear all site data', 'sites:clear-all', 'danger')}${btn('Back to settings', 'nav:quadton://settings')}</div>
    </div>
  `;
  return pageShell({ title: 'Site data', active: 'settings', theme: ctx.theme, body });
}

// ---------------------------------------------------------------------------
// Error pages
// ---------------------------------------------------------------------------

export interface ErrorInfo {
  code: string;
  title: string;
  message: string;
  url: string;
  detail?: string;
}

export function errorInfo(code: string, url: string, extra?: string): ErrorInfo {
  switch (code) {
    case 'blocked_private':
      return { code, title: 'This address is private', message: 'Quadton blocks local, private-network and cloud-metadata addresses in the fetch proxy. That protects your network and your cloud accounts from malicious pages.', url, detail: extra };
    case 'blocked_host':
      return { code, title: 'This host is blocked', message: 'The fetch proxy refuses local host names such as localhost or *.internal.', url };
    case 'blocked_scheme':
      return { code, title: 'This address cannot be opened', message: 'Only http and https addresses can be loaded. Other schemes such as file:, ftp: or javascript: are not supported.', url };
    case 'blocked_port':
      return { code, title: 'This port is not allowed', message: 'The fetch proxy only connects to the standard web ports 80 and 443.', url };
    case 'dns_error':
      return { code, title: 'Site not found', message: 'The site name could not be resolved. Check the spelling of the address or your internet connection.', url };
    case 'timeout':
      return { code, title: 'The site took too long', message: `No answer arrived within ${PROXY_LIMITS.timeoutSeconds} seconds. The site may be down or very slow.`, url };
    case 'too_large':
      return { code, title: 'The page is too large', message: `The fetch proxy caps downloads at ${PROXY_LIMITS.maxDownloadMb} MB and pages at ${PROXY_LIMITS.maxHtmlMb} MB.`, url };
    case 'too_many_redirects':
      return { code, title: 'Too many redirects', message: `The site redirected more than ${PROXY_LIMITS.maxRedirects} times.`, url };
    case 'unsupported_type':
      return { code, title: 'This file type is not supported', message: 'The fetch proxy only passes web pages, stylesheets, images, fonts and common download files. Scripts and plugin content are refused.', url };
    case 'proxy_unavailable':
      return { code, title: 'The fetch proxy is not available', message: 'The page needs the /api/proxy endpoint. On a local machine, run "npm run proxy". On Vercel, make sure api/proxy.js is deployed.', url, detail: extra };
    case 'bad_url':
      return { code, title: 'This address is not valid', message: 'The address is malformed. Check it and try again.', url, detail: extra };
    case 'network_error':
      return { code, title: 'You appear to be offline', message: 'The fetch proxy could not be reached. Check your connection and try again.', url, detail: extra };
    case 'rate_limited':
      return { code, title: 'Too many requests', message: 'The fetch proxy limits how many requests one address can make each minute. Wait a few seconds, then try again.', url, detail: extra };
    case 'script_required':
      return { code, title: 'This page needs JavaScript', message: 'The page sent almost no HTML content and depends on scripts to build itself. Quadton does not run page scripts, so there is nothing to show. Try another address or open the gallery to see pages that work without scripts.', url };
    case 'bot_challenge':
      return { code, title: 'This site blocks automated access', message: 'This site blocks automated access. Quadton does not try to pass bot checks. Try another address or open this site in a regular browser.', url };
    case 'upstream_error':
    default:
      return { code, title: 'The site could not be reached', message: 'The site refused the request or returned an error. It may be down, or it may block automated fetches.', url, detail: extra };
  }
}

export function errorPage(info: ErrorInfo, theme: 'light' | 'dark'): string {
  const body = `
    <div class="hero">
      <img class="hero-art-img" src="/brand/icon.svg" alt="">
      <h1>${escapeHtml(info.title)}</h1>
      <p>${escapeHtml(info.message)}</p>
      <div class="hero-code mono">${escapeHtml(info.code)}${info.url ? ` \u00b7 ${escapeHtml(prettyUrl(info.url))}` : ''}</div>
      <div>${btn('Try again', 'reload', 'primary')}${btn('New tab', 'home')}${btn('Open gallery', 'nav:quadton://gallery')}</div>
      <p class="small muted" style="margin-top: 22px;">No JavaScript runs in Quadton v1 alpha, so some real sites will look incomplete or refuse to work. The local gallery shows what the engine can do.</p>
    </div>
  `;
  return pageShell({ title: info.title, theme, body });
}

// ---------------------------------------------------------------------------
// Gallery (index)
// ---------------------------------------------------------------------------

export function galleryPage(theme: 'light' | 'dark'): string {
  const tiles: [string, string, string, string][] = [
    ['quadton://demo/article', 'Article and reader mode', 'A long magazine-style article with bylines, pull quotes, lists and images. Select Reader in the toolbar to strip it to the text.', 'Reading'],
    ['quadton://demo/shop', 'Shop grid with flexbox', 'Product cards built with flexbox, wrapping, gaps, rounded images and absolute badges.', 'Flexbox'],
    ['quadton://demo/forms', 'Forms and tables', 'Text fields, checkboxes, radio buttons, selects, textareas, buttons and a data table with border spacing and colspan.', 'Forms'],
    ['quadton://demo/css', 'CSS showcase', 'Colours, gradients-free rounded cards, borders, text styles, inline elements, lists, quotes, code blocks and alternating table rows.', 'Style'],
    ['quadton://demo/long', 'Long page', 'Hundreds of paragraphs to test scrolling, progressive rendering and memory use.', 'Scrolling'],
    ['quadton://demo/images', 'Image page', 'SVG artwork loaded through the engine image pipeline, with captions, intrinsic sizes and max-width scaling.', 'Images'],
    ['quadton://bench', 'Benchmark', 'Measure parse, style, layout and paint time, memory use and the shell bundle size on this device.', 'Speed'],
    ['quadton://demo/error', 'Error page sample', 'See how Quadton explains blocked sites, DNS failures and bad addresses.', 'Errors'],
  ];
  const cards = tiles
    .map(([href, title, desc, chip]) => `<a class="tile" href="${href}"><span class="tile-chip">${escapeHtml(chip)}</span><span class="tile-title">${escapeHtml(title)}</span><span class="tile-desc">${escapeHtml(desc)}</span></a>`)
    .join('');
  const body = `
    <h1>Engine gallery</h1>
    <p class="lede">These pages are rendered by the Quadton engine on a canvas, with no network and no iframes. Every page here works offline.</p>
    <div class="tiles">${cards}</div>
    <div class="card" style="margin-top: 16px;">
      <h2>Try a real site</h2>
      <p class="small muted">Type an address in the toolbar. Pages are fetched through the Quadton proxy, stripped of scripts and rendered by our engine. Many sites will look incomplete because JavaScript does not run in v1 alpha.</p>
    </div>
  `;
  return pageShell({ title: 'Gallery', active: 'gallery', theme, body });
}

// ---------------------------------------------------------------------------
// About and shortcuts
// ---------------------------------------------------------------------------

export function aboutPage(theme: 'light' | 'dark'): string {
  const body = `
    <h1>About Quadton Browser</h1>
    <p class="lede">Version ${APP_VERSION}. A privacy-first web browser with its own rendering engine, built in TypeScript by Quadton.</p>
    <div class="card">
      <h2>What is inside</h2>
      <div class="row"><div class="row-main"><span class="row-title">Quadton engine</span><span class="row-sub">HTML tokenizer and parser with error recovery, CSS cascade, layout (block, inline, flexbox basics, tables, positioning) and a paint command list. The engine core has no DOM or browser code.</span></div></div>
      <div class="row"><div class="row-main"><span class="row-title">Canvas shell</span><span class="row-sub">Tabs, omnibox, bookmarks, history, downloads, find in page, zoom, reader mode, command palette and themes, all in plain TypeScript.</span></div></div>
      <div class="row"><div class="row-main"><span class="row-title">Fetch proxy</span><span class="row-sub">A small Node endpoint, local or serverless, that validates every address, blocks private networks and caps time and size.</span></div></div>
      <div class="row last"><div class="row-main"><span class="row-title">Open source</span><span class="row-sub">MIT licence. Source at github.com/quadton/quadton-browser.</span></div></div>
    </div>
    <div class="card">
      <h2>Honest limits of v1 alpha</h2>
      <p class="small muted">No JavaScript execution, no form submission, no animations or pseudo-elements, and no video or audio. Layout covers block, inline, flexbox basics, basic CSS grid columns, tables, floats and positioning. Styling covers external stylesheets and @import, CSS variables, calc(), media queries for width and colour scheme, gradients, shadows and opacity. Complex web apps that depend on scripts will still look incomplete.</p>
      <div>${btn('Read the privacy report', 'nav:quadton://privacy')}${btn('Open settings', 'nav:quadton://settings')}</div>
    </div>
  `;
  return pageShell({ title: 'About', theme, body });
}

export function shortcutsPage(theme: 'light' | 'dark'): string {
  const rows: [string, string][] = [
    ['Ctrl/Cmd + T', 'New tab'],
    ['Ctrl/Cmd + Shift + P', 'New private tab'],
    ['Ctrl/Cmd + W', 'Close tab'],
    ['Ctrl/Cmd + L', 'Focus the address bar'],
    ['Ctrl/Cmd + K', 'Command palette'],
    ['Ctrl/Cmd + F', 'Find in page'],
    ['Ctrl/Cmd + B', 'Bookmark the current page'],
    ['Ctrl/Cmd + R or F5', 'Reload'],
    ['Alt + Left / Alt + Right', 'Back and forward'],
    ['Ctrl/Cmd + + / - / 0', 'Zoom in, out and reset'],
    ['Ctrl/Cmd + 1 to 9', 'Switch to tab'],
    ['Ctrl/Cmd + Tab', 'Next tab'],
    ['Page Down / Space', 'Scroll down'],
    ['Page Up / Shift + Space', 'Scroll up'],
    ['Home / End', 'Top and bottom of the page'],
    ['Escape', 'Close panels, stop loading or leave find'],
    ['?', 'Open this list when no text field is focused'],
  ];
  const trs = rows.map(([k, v]) => `<tr><td class="mono">${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join('');
  const body = `<h1>Keyboard shortcuts</h1><p class="lede">Every control is reachable from the keyboard.</p><div class="card"><table><thead><tr><th>Shortcut</th><th>Action</th></tr></thead><tbody>${trs}</tbody></table></div>`;
  return pageShell({ title: 'Shortcuts', theme, body });
}

export interface InternalPageContext {
  theme: 'light' | 'dark';
  state: PersistedState;
  blocklistSize: number;
}

/** Build an internal page for a quadton:// path. Returns null for unknown paths. */
export function buildInternalPage(path: string, ctx: InternalPageContext): { html: string; title: string } | null {
  const full = { ...ctx, bundledSize: BUNDLED_BLOCKLIST.length };
  switch (path) {
    case 'settings':
      return { html: settingsPage(full), title: 'Settings' };
    case 'history':
      return { html: historyPage({ theme: ctx.theme, state: ctx.state }), title: 'History' };
    case 'bookmarks':
      return { html: bookmarksPage({ theme: ctx.theme, state: ctx.state }), title: 'Bookmarks' };
    case 'downloads':
      return { html: downloadsPage({ theme: ctx.theme, state: ctx.state }), title: 'Downloads' };
    case 'privacy':
      return { html: privacyPage(full), title: 'Privacy report' };
    case 'sitedata':
      return { html: siteDataPage({ theme: ctx.theme, state: ctx.state }), title: 'Site data' };
    case 'gallery':
      return { html: galleryPage(ctx.theme), title: 'Gallery' };
    case 'about':
      return { html: aboutPage(ctx.theme), title: 'About' };
    case 'shortcuts':
      return { html: shortcutsPage(ctx.theme), title: 'Shortcuts' };
    default:
      if (isDemoPath(path)) {
        return { html: buildDemo(path, ctx.theme), title: demoTitle(path) };
      }
      return null;
  }
}

function demoTitle(path: string): string {
  const titles: Record<string, string> = {
    'demo/article': 'Why a smaller browser is a safer browser',
    'demo/shop': 'Quadton Supply',
    'demo/forms': 'Forms and tables',
    'demo/css': 'CSS showcase',
    'demo/long': 'Long page',
    'demo/images': 'Image page',
    'demo/error': 'Error page sample',
  };
  return titles[path] ?? 'Demo';
}

/** Plain text page wrapper (text/plain, JSON, XML). */
export function plainTextPage(text: string, title: string, theme: 'light' | 'dark'): string {
  const t = INTERNAL_THEMES[theme];
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    html, body { margin: 0; padding: 0; background-color: ${t.bg}; }
    pre { margin: 0; padding: 22px 26px; white-space: pre-wrap; overflow-wrap: break-word; color: ${t.ink}; font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 14px; line-height: 1.55; }
  </style></head><body><pre>${escapeHtml(text.slice(0, 500_000))}</pre></body></html>`;
}

/** Viewer page for a directly opened image URL. */
export function imageViewerPage(src: string, title: string, theme: 'light' | 'dark'): string {
  const t = INTERNAL_THEMES[theme];
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
    html, body { margin: 0; padding: 0; background-color: ${t.bg}; }
    .wrap { padding: 28px; text-align: center; }
    .frame { display: inline-block; padding: 12px; background-color: ${t.surface}; border: 1px solid ${t.line}; border-radius: 16px; }
    img { display: block; max-width: 100%; }
    .cap { margin-top: 14px; color: ${t.muted}; font-family: system-ui, sans-serif; font-size: 13px; overflow-wrap: break-word; }
  </style></head><body><div class="wrap"><div class="frame"><img src="${escapeHtml(src)}" alt=""></div><div class="cap">${escapeHtml(title)}</div></div></body></html>`;
}
