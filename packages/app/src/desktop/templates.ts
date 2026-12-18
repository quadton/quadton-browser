// HTML templates for the desktop shell. All user/page data is escaped.

import { escapeHtml, formatDay, formatTime, prettyUrl } from '../lib/url';
import { icons } from './icons';
import type { AppInfo, AppSettings, BookmarkEntry, HistoryEntry, ThemeMode } from './types';

export type PanelKind = 'history' | 'bookmarks' | 'settings';

export interface PanelSnapshot {
  kind: PanelKind;
  query: string;
  history: HistoryEntry[];
  bookmarks: BookmarkEntry[];
  settings: AppSettings;
  info: AppInfo | null;
  error: string | null;
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

export function startPageHtml(): string {
  return `<div class="dt-start-inner">
    <div class="dt-hero">
      <img class="dt-hero-icon" src="/brand/icon.svg" alt="" />
      <p class="dt-eyebrow">Quadton Browser · Desktop</p>
      <h1>A private window<br />into the web.</h1>
      <p class="dt-lede">Pages render with the Rust engine on your computer. Network requests pass through Quadton's privacy layer, and your history and bookmarks stay in a local SQLite store.</p>
      <form id="dt-start-form" class="dt-start-search" autocomplete="off">
        <input id="dt-start-input" type="text" placeholder="Enter an address or search…" aria-label="Search or enter address" spellcheck="false" autocomplete="off" />
        <button type="submit" class="dt-primary-btn">Go</button>
      </form>
    </div>
    <div class="dt-quick">
      <button type="button" class="dt-quick-card" data-action="open-panel" data-panel="history">
        <span class="dt-quick-ic">${icons.history}</span>
        <strong>History</strong>
        <span>Recent pages from normal tabs</span>
      </button>
      <button type="button" class="dt-quick-card" data-action="open-panel" data-panel="bookmarks">
        <span class="dt-quick-ic">${icons.bookmarks}</span>
        <strong>Bookmarks</strong>
        <span>Saved pages in your local store</span>
      </button>
      <button type="button" class="dt-quick-card" data-action="new-private">
        <span class="dt-quick-ic">${icons.mask}</span>
        <strong>Private tab</strong>
        <span>No history and no bookmarks</span>
      </button>
      <button type="button" class="dt-quick-card" data-action="open-panel" data-panel="settings">
        <span class="dt-quick-ic">${icons.settings}</span>
        <strong>Settings</strong>
        <span>Themes, homepage and history</span>
      </button>
    </div>
    <div class="dt-engine-strip">
      <span><b>Rust engine</b> native pixels</span>
      <span><b>Privacy layer</b> Rust network rules</span>
      <span><b>SQLite</b> local store</span>
      <span><b>TypeScript</b> shell UI</span>
    </div>
  </div>`;
}

export function shellHtml(): string {
  return `<div class="dt-app">
    <header class="dt-chrome">
      <div class="dt-tabstrip">
        <div class="dt-brand-mark"><img src="/brand/icon.svg" alt="" /></div>
        <div class="dt-tabs" id="dt-tabs" role="tablist" aria-label="Tabs"></div>
        <button type="button" class="dt-icon-btn dt-new-tab" data-action="new-tab" title="New tab (Ctrl+T)" aria-label="New tab">${icons.plus}</button>
        <div class="dt-tabstrip-spacer"></div>
        <button type="button" class="dt-private-chip" data-action="new-private" title="New private tab (Ctrl+Shift+P)">${icons.mask}<span>Private</span></button>
      </div>
      <div class="dt-toolbar">
        <div class="dt-nav-buttons">
          <button type="button" id="dt-back" class="dt-icon-btn" data-action="back" title="Back (Alt+Left)" aria-label="Back">${icons.back}</button>
          <button type="button" id="dt-forward" class="dt-icon-btn" data-action="forward" title="Forward (Alt+Right)" aria-label="Forward">${icons.forward}</button>
          <button type="button" id="dt-reload" class="dt-icon-btn" data-action="reload" title="Reload (Ctrl+R)" aria-label="Reload">${icons.reload}</button>
          <button type="button" class="dt-icon-btn" data-action="go-home" title="Home" aria-label="Home">${icons.home}</button>
        </div>
        <form id="dt-url-form" class="dt-omnibox" autocomplete="off">
          <span class="dt-site-icon" id="dt-site-icon">${icons.shield}</span>
          <input id="dt-url-input" class="dt-url-input" type="text" placeholder="Search or enter address" aria-label="Address bar" spellcheck="false" autocomplete="off" />
          <button type="button" id="dt-bookmark-btn" class="dt-icon-btn dt-star" data-action="toggle-bookmark" title="Bookmark (Ctrl+D)" aria-label="Bookmark this page">${icons.star}</button>
        </form>
        <div class="dt-toolbar-actions">
          <div id="dt-ext-commands" class="dt-ext-commands" role="group" aria-label="Extension commands" hidden></div>
          <button type="button" class="dt-icon-btn" data-action="open-find" title="Find in page (Ctrl+F)" aria-label="Find in page">${icons.find}</button>
          <span class="dt-toolbar-sep"></span>
          <button type="button" class="dt-icon-btn" data-action="open-panel" data-panel="history" title="History (Ctrl+H)" aria-label="History">${icons.history}</button>
          <button type="button" class="dt-icon-btn" data-action="open-panel" data-panel="bookmarks" title="Bookmarks (Ctrl+Shift+O)" aria-label="Bookmarks">${icons.bookmarks}</button>
          <button type="button" class="dt-icon-btn" data-action="open-panel" data-panel="settings" title="Settings (Ctrl+,)" aria-label="Settings">${icons.settings}</button>
        </div>
      </div>
      <div id="dt-progress" class="dt-progress" hidden></div>
    </header>
    <main class="dt-main">
      <section class="dt-viewport-wrap" id="dt-viewport-wrap">
        <canvas id="dt-canvas" class="dt-canvas" aria-label="Page content rendered by the Rust engine" hidden></canvas>
        <div id="dt-start" class="dt-start">${startPageHtml()}</div>
        <div id="dt-loading" class="dt-loading" hidden><div class="dt-spinner"></div><span>Loading through the Rust privacy layer…</span></div>
        <div id="dt-error" class="dt-error" hidden></div>
        <div class="dt-banners">
          <div id="dt-preview-banner" class="dt-notice" hidden>${icons.alert}<span>Browser preview · native engine runs in the Tauri app</span></div>
          <div id="dt-private-banner" class="dt-notice dt-private-banner" hidden>${icons.mask}<span>Private tab · history and bookmarks are off</span></div>
          <div id="dt-script-note" class="dt-notice dt-script-note" hidden></div>
        </div>
        <div id="dt-findbar" class="dt-findbar" hidden>
          <span class="dt-find-icon">${icons.find}</span>
          <input id="dt-find-input" type="text" placeholder="Find in page" aria-label="Find in page" spellcheck="false" autocomplete="off" />
          <span id="dt-find-count" class="dt-find-count"></span>
          <button type="button" class="dt-icon-btn" data-action="find-prev" title="Previous match (Shift+Enter)" aria-label="Previous match">${icons.arrowUp}</button>
          <button type="button" class="dt-icon-btn" data-action="find-next" title="Next match (Enter)" aria-label="Next match">${icons.arrowDown}</button>
          <button type="button" class="dt-icon-btn" data-action="find-close" title="Close find bar (Escape)" aria-label="Close find bar">${icons.close}</button>
        </div>
      </section>
      <aside id="dt-panel" class="dt-panel" hidden>
        <div class="dt-panel-backdrop" data-action="close-panel"></div>
        <div class="dt-panel-sheet" role="dialog" aria-modal="true" aria-labelledby="dt-panel-title">
          <header class="dt-panel-header">
            <div>
              <p class="dt-eyebrow" id="dt-panel-eyebrow">Quadton · local SQLite</p>
              <h2 id="dt-panel-title">History</h2>
            </div>
            <button type="button" class="dt-icon-btn" data-action="close-panel" aria-label="Close panel" title="Close (Esc)">${icons.close}</button>
          </header>
          <div id="dt-panel-body" class="dt-panel-body"></div>
        </div>
      </aside>
      <div id="dt-toast" class="dt-toast" role="status" aria-live="polite"></div>
    </main>
    <footer class="dt-statusbar">
      <span id="dt-status-left" class="dt-status-left">New tab</span>
      <span class="dt-status-spacer"></span>
      <span id="dt-status-right" class="dt-status-meta"></span>
    </footer>
  </div>`;
}

export function errorCardHtml(message: string, url: string, withRetry: boolean): string {
  const retry = withRetry
    ? `<div class="dt-error-actions"><button type="button" class="dt-primary-btn" data-action="retry">Try again</button></div>`
    : '';
  const shownUrl = url && url !== 'quadton://newtab' ? `<div class="dt-error-url">${escapeHtml(url)}</div>` : '';
  return `<div class="dt-error-card">
    <div class="dt-error-ic">${icons.alert}</div>
    <h2>This page could not be loaded</h2>
    ${shownUrl}
    <p>${escapeHtml(message)}</p>
    <p>Quadton blocks local and private network addresses. If this is a public site, check the address and your connection.</p>
    ${retry}
  </div>`;
}

function emptyState(icon: string, title: string, note: string): string {
  return `<div class="dt-empty">${icon}<strong>${escapeHtml(title)}</strong><span>${escapeHtml(note)}</span></div>`;
}

function matchesQuery(query: string, url: string, title: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return url.toLowerCase().includes(q) || title.toLowerCase().includes(q);
}

export function historyListHtml(entries: HistoryEntry[], query: string): string {
  const filtered = entries.filter((entry) => matchesQuery(query, entry.url, entry.title));
  if (filtered.length === 0) {
    return query.trim()
      ? emptyState(icons.find, 'No matching history', 'Try a different search.')
      : emptyState(icons.history, 'No history yet', 'Pages you visit in normal tabs appear here.');
  }
  return filtered
    .map(
      (entry) => `<div class="dt-list-item">
        <button type="button" class="dt-list-open" data-action="history-open" data-id="${entry.id}">
          <span class="dt-list-title">${escapeHtml(entry.title || entry.url)}</span>
          <span class="dt-list-url">${escapeHtml(prettyUrl(entry.url))}</span>
          <span class="dt-list-meta">${escapeHtml(formatDay(entry.visitedAt))} · ${escapeHtml(formatTime(entry.visitedAt))}</span>
        </button>
        <button type="button" class="dt-icon-btn dt-delete" data-action="history-delete" data-id="${entry.id}" title="Remove from history" aria-label="Remove from history">${icons.trash}</button>
      </div>`,
    )
    .join('');
}

export function bookmarksListHtml(entries: BookmarkEntry[], query: string): string {
  const filtered = entries.filter((entry) => matchesQuery(query, entry.url, entry.title));
  if (filtered.length === 0) {
    return query.trim()
      ? emptyState(icons.find, 'No matching bookmarks', 'Try a different search.')
      : emptyState(icons.bookmarks, 'No bookmarks yet', 'Press Ctrl+D or use the star on a page.');
  }
  return filtered
    .map(
      (entry) => `<div class="dt-list-item">
        <button type="button" class="dt-list-open" data-action="bookmark-open" data-id="${entry.id}">
          <span class="dt-list-title">${escapeHtml(entry.title || entry.url)}</span>
          <span class="dt-list-url">${escapeHtml(prettyUrl(entry.url))}</span>
          <span class="dt-list-meta">Saved ${escapeHtml(formatDay(entry.createdAt))}</span>
        </button>
        <button type="button" class="dt-icon-btn dt-delete" data-action="bookmark-delete" data-id="${entry.id}" title="Remove bookmark" aria-label="Remove bookmark">${icons.trash}</button>
      </div>`,
    )
    .join('');
}

export function defaultSettings(): AppSettings {
  return { theme: 'system', saveHistory: true, homepage: 'quadton://newtab' };
}

function themeCard(mode: ThemeMode, name: string, note: string, selected: ThemeMode): string {
  const active = mode === selected;
  return `<button type="button" class="dt-theme-card${active ? ' selected' : ''}" data-action="set-theme" data-theme="${mode}" aria-pressed="${active ? 'true' : 'false'}">
    <span class="dt-theme-swatch ${mode}"></span>
    <span class="dt-theme-name">${escapeHtml(name)}${active ? icons.check : ''}</span>
    <span class="dt-note">${escapeHtml(note)}</span>
  </button>`;
}

export function panelListHtml(panel: PanelSnapshot): string {
  if (panel.kind === 'history') return historyListHtml(panel.history, panel.query);
  if (panel.kind === 'bookmarks') return bookmarksListHtml(panel.bookmarks, panel.query);
  return '';
}

export function panelBodyHtml(panel: PanelSnapshot): string {
  if (panel.error) {
    return `<div class="dt-empty">${icons.alert}<strong>Could not load this panel</strong><span>${escapeHtml(panel.error)}</span></div>`;
  }
  if (panel.kind === 'history') {
    return `<div class="dt-panel-search">${icons.find}<input id="dt-panel-search" type="search" placeholder="Search history" aria-label="Search history" value="${escapeAttr(panel.query)}" autocomplete="off" spellcheck="false" /></div>
      <div class="dt-panel-list" id="dt-panel-list">${historyListHtml(panel.history, panel.query)}</div>
      <div class="dt-panel-footer">
        <span class="dt-note">Private tabs never add history.</span>
        <button type="button" class="dt-link-btn" data-action="history-clear">${icons.trash} Clear all</button>
      </div>`;
  }
  if (panel.kind === 'bookmarks') {
    return `<div class="dt-panel-search">${icons.find}<input id="dt-panel-search" type="search" placeholder="Search bookmarks" aria-label="Search bookmarks" value="${escapeAttr(panel.query)}" autocomplete="off" spellcheck="false" /></div>
      <div class="dt-panel-list" id="dt-panel-list">${bookmarksListHtml(panel.bookmarks, panel.query)}</div>
      <p class="dt-note">Bookmarks live in your local SQLite store. Private tabs cannot add bookmarks.</p>`;
  }
  const settings = panel.settings;
  const info = panel.info;
  const infoRows = info
    ? `<div class="dt-info-row"><dt>Engine</dt><dd>${escapeHtml(info.engine)}</dd></div>
       <div class="dt-info-row"><dt>Networking</dt><dd>${escapeHtml(info.networking)}</dd></div>
       <div class="dt-info-row"><dt>Storage</dt><dd>${escapeHtml(info.storage)}</dd></div>
       <div class="dt-info-row"><dt>Version</dt><dd>${escapeHtml(info.version)}</dd></div>`
    : `<div class="dt-info-row"><dt>Engine</dt><dd>quadton-engine (Rust native)</dd></div>
       <div class="dt-info-row"><dt>Networking</dt><dd>quadton-net + quadton-privacy (Rust)</dd></div>
       <div class="dt-info-row"><dt>Storage</dt><dd>SQLite local store (quadton-store)</dd></div>`;
  return `<section class="dt-section">
      <h3 class="dt-section-title">Theme</h3>
      <div class="dt-theme-grid">
        ${themeCard('light', 'Light', 'Grey + sky blue', settings.theme)}
        ${themeCard('dark', 'Dark', 'Dark grey + banana yellow', settings.theme)}
        ${themeCard('system', 'System', 'Follow the desktop', settings.theme)}
      </div>
    </section>
    <section class="dt-section">
      <h3 class="dt-section-title">Privacy</h3>
      <div class="dt-setting-row">
        <div class="dt-setting-copy">
          <strong>Save browsing history</strong>
          <span>Normal tabs add page titles to your local store. Private tabs never save history or bookmarks.</span>
        </div>
        <button type="button" class="dt-switch" role="switch" aria-checked="${settings.saveHistory ? 'true' : 'false'}" aria-label="Save browsing history" data-action="toggle-save-history"></button>
      </div>
    </section>
    <section class="dt-section">
      <h3 class="dt-section-title">Homepage</h3>
      <form id="dt-home-form" class="dt-home-form" autocomplete="off">
        <input id="dt-home-input" type="text" value="${escapeAttr(settings.homepage)}" placeholder="quadton://newtab" aria-label="Homepage address" spellcheck="false" autocomplete="off" />
        <button type="submit" class="dt-primary-btn">Save</button>
      </form>
      <p class="dt-note">The Home button opens this address. Leave quadton://newtab for the start page.</p>
    </section>
    <section class="dt-section">
      <h3 class="dt-section-title">About</h3>
      <div class="dt-info-card">
        ${infoRows}
        <div class="dt-info-row"><dt>Interface</dt><dd>TypeScript shell · Rust backend</dd></div>
      </div>
    </section>`;
}
