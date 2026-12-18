// BrowserApp: tabs, toolbar, omnibox, find bar, command palette, popovers,
// landing screen and wiring between the store, the engine and PageView.

import { Store, resolveTheme, type DownloadEntry, DEFAULT_SETTINGS } from './state/store';
import { PageView, type PageViewHost, type ViewStatus } from './viewer/page-view';
import { renderNewTab } from './ui/newtab';
import { renderBench } from './ui/bench';
import { h, clear, svgIcon, type IconName } from './ui/dom';
import {
  normalizeInput,
  internalUrl,
  prettyUrl,
  originOf,
  hostOf,
  INTERNAL_PAGES,
  REMOTE_BLOCKLIST_URLS,
  MAX_CUSTOM_BLOCKLIST,
} from './lib/url';
import { parseBlocklist, matchBlocklist } from './lib/blocklist';
import { proxyFetch } from './lib/network';
import { makeId, readJson, writeJson } from './lib/storage';
import { ExtensionHost, type ExtensionWorkerLike } from './extensions/extension-host';
import { SAMPLE_EXTENSION_MANIFEST } from './extensions/sample/manifest';
import type { ExtensionPackage } from './extensions/types';

interface Tab {
  id: string;
  isPrivate: boolean;
  entries: { url: string; title: string }[];
  index: number;
  view: PageView;
  pane: HTMLElement;
  viewHost: HTMLElement;
  newtabPane: HTMLElement;
  benchPane: HTMLElement;
  benchRendered: boolean;
}

interface Suggestion {
  label: string;
  sub: string;
  kind: 'open' | 'search' | 'history' | 'internal';
  url: string;
}

interface PaletteItem {
  label: string;
  sub?: string;
  icon?: IconName;
  group: string;
  run: () => void;
}

interface PopoverItem {
  label?: string;
  icon?: IconName;
  hint?: string;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
  run?: () => void;
  sep?: boolean;
}

const INTERNAL_LABELS: Record<string, string> = {
  settings: 'Settings', history: 'History', bookmarks: 'Bookmarks', downloads: 'Downloads', privacy: 'Privacy report',
  gallery: 'Gallery', bench: 'Benchmark', about: 'About Quadton Browser', shortcuts: 'Keyboard shortcuts', sitedata: 'Site data',
};

const SHELL = `
  <header class="chrome">
    <div class="tabstrip">
      <button class="icon-btn tab-switch-btn" id="tabsSwitchBtn" data-cmd="tabs" title="List all tabs" aria-label="List all tabs">${svgIcon('tabs', 16)}</button>
      <div class="tabs" id="tabs" role="tablist" aria-label="Tabs"></div>
      <button class="icon-btn new-tab-btn" data-cmd="new-tab" title="New tab (Ctrl+T)" aria-label="New tab">${svgIcon('plus', 16)}</button>
      <div class="chrome-spacer"></div>
      <span class="private-flag" id="privateFlag" hidden>${svgIcon('private', 14)} Private</span>
    </div>
    <div class="toolbar">
      <div class="nav-btns">
        <button class="icon-btn" id="homeBtn" data-cmd="home" title="Home (new tab)" aria-label="Home">${svgIcon('home')}</button>
        <button class="icon-btn" id="backBtn" data-cmd="back" title="Back (Alt+Left)" aria-label="Back">${svgIcon('back')}</button>
        <button class="icon-btn" id="forwardBtn" data-cmd="forward" title="Forward (Alt+Right)" aria-label="Forward">${svgIcon('forward')}</button>
        <button class="icon-btn" id="reloadBtn" data-cmd="reload" title="Reload (Ctrl+R)" aria-label="Reload">${svgIcon('reload')}</button>
      </div>
      <div class="omnibox-wrap">
        <div class="omnibox" id="omnibox">
          <button class="shield-btn" id="shieldBtn" data-cmd="shield" title="Privacy for this site" aria-label="Privacy for this site">${svgIcon('shield', 17)}<span class="shield-count" id="shieldCount" hidden>0</span></button>
          <span class="omni-icon" id="omniIcon" aria-hidden="true">${svgIcon('globe', 15)}</span>
          <input class="omni-input" id="omniInput" type="text" placeholder="Search with DuckDuckGo or type an address" aria-label="Address and search bar" autocomplete="off" autocapitalize="off" spellcheck="false" />
          <button class="omni-zoom" id="zoomChip" type="button" data-cmd="zoom-reset" hidden title="Zoom level (click to reset)" aria-label="Reset zoom to 100%">100%</button>
          <button class="icon-btn omni-btn" id="readerBtn" data-cmd="reader" title="Reader mode" aria-label="Reader mode" hidden>${svgIcon('reader', 17)}</button>
          <button class="icon-btn omni-btn" id="bookmarkBtn" data-cmd="bookmark" title="Bookmark this page (Ctrl+B)" aria-label="Bookmark this page">${svgIcon('star', 17)}</button>
        </div>
        <div class="suggestions" id="suggestions" role="listbox" aria-label="Address suggestions" hidden></div>
      </div>
      <div class="tool-btns">
        <div class="ext-commands" id="extCommands" role="group" aria-label="Extension commands" hidden></div>
        <button class="icon-btn" data-cmd="palette" title="Command palette (Ctrl+K)" aria-label="Command palette">${svgIcon('command')}</button>
        <button class="icon-btn" data-cmd="downloads" title="Downloads (Ctrl+J)" aria-label="Downloads">${svgIcon('download')}</button>
        <button class="icon-btn" id="menuBtn" data-cmd="menu" title="Menu" aria-label="Menu">${svgIcon('menu')}</button>
      </div>
    </div>
    <div class="findbar" id="findbar" hidden>
      <span class="find-icon" aria-hidden="true">${svgIcon('search', 15)}</span>
      <input id="findInput" type="text" placeholder="Find in page" aria-label="Find in page" autocomplete="off" spellcheck="false" />
      <span class="find-count" id="findCount">0 / 0</span>
      <button class="icon-btn small" data-cmd="find-prev" title="Previous match (Shift+Enter)" aria-label="Previous match">${svgIcon('chevron-up', 16)}</button>
      <button class="icon-btn small" data-cmd="find-next" title="Next match (Enter)" aria-label="Next match">${svgIcon('chevron-down', 16)}</button>
      <button class="icon-btn small" data-cmd="find-close" title="Close find (Esc)" aria-label="Close find">${svgIcon('close', 16)}</button>
    </div>
  </header>
  <main class="content" id="content">
    <div class="views" id="views"></div>
    <div class="popover shield-pop" id="shieldPop" hidden></div>
    <div class="popover menu-pop" id="menuPop" hidden></div>
    <div class="popover menu-pop tabs-pop" id="tabsPop" hidden></div>
    <section class="landing" id="landing" hidden aria-label="Welcome to Quadton Browser"></section>
  </main>
  <div class="palette-backdrop" id="palette" hidden>
    <div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
      <div class="palette-input-wrap">
        <span class="palette-search" aria-hidden="true">${svgIcon('search', 17)}</span>
        <input id="paletteInput" type="text" placeholder="Type a command or an address" aria-label="Command palette" autocomplete="off" spellcheck="false" />
        <kbd>Esc</kbd>
      </div>
      <div class="palette-list" id="paletteList" role="listbox"></div>
      <div class="palette-foot"><span>Up/Down select</span><span>Enter run</span><span>Esc close</span></div>
    </div>
  </div>
  <div class="toast" id="toast" hidden role="status" aria-live="polite"></div>
`;

function extensionIcon(name?: string): IconName {
  const allowed: IconName[] = ['sun', 'moon', 'shield', 'star', 'clock', 'reader', 'search', 'grid', 'info', 'bookmark', 'globe', 'command'];
  return allowed.includes(name as IconName) ? (name as IconName) : 'grid';
}

export class BrowserApp implements PageViewHost {
  store = new Store();
  root: HTMLElement;
  tabs: Tab[] = [];
  activeId = '';
  currentTheme: 'light' | 'dark' = 'light';

  private tabsEl!: HTMLElement;
  private viewsEl!: HTMLElement;
  private omniInput!: HTMLInputElement;
  private omniIcon!: HTMLElement;
  private suggestionsEl!: HTMLElement;
  private backBtn!: HTMLButtonElement;
  private forwardBtn!: HTMLButtonElement;
  private reloadBtn!: HTMLButtonElement;
  private shieldBtn!: HTMLButtonElement;
  private shieldCount!: HTMLElement;
  private zoomChip!: HTMLElement;
  private readerBtn!: HTMLButtonElement;
  private bookmarkBtn!: HTMLButtonElement;
  private privateFlag!: HTMLElement;
  private findbar!: HTMLElement;
  private findInput!: HTMLInputElement;
  private findCount!: HTMLElement;
  private shieldPop!: HTMLElement;
  private menuPop!: HTMLElement;
  private tabsPop!: HTMLElement;
  private landing!: HTMLElement;
  private paletteBackdrop!: HTMLElement;
  private paletteInput!: HTMLInputElement;
  private paletteList!: HTMLElement;
  private toastEl!: HTMLElement;
  private extCommandsEl!: HTMLElement;
  private extensionHost!: ExtensionHost;
  private toastTimer: number | null = null;

  private suggestions: Suggestion[] = [];
  private suggestionIndex = -1;
  private paletteItems: PaletteItem[] = [];
  private paletteIndex = 0;
  private findOpen = false;
  private paletteOpen = false;

  constructor(root: HTMLElement) {
    this.root = root;
    root.innerHTML = SHELL;
    this.bindElements();
    this.bindEvents();
    this.applyTheme();
    this.initExtensions();
    this.newTab(internalUrl('newtab'), { isPrivate: false, activate: true });
    if (!this.store.state.onboarded) this.showLanding();
    window.addEventListener('beforeunload', () => this.store.persist(true));
  }

  // -------------------------------------------------------------------------
  // Element and event wiring
  // -------------------------------------------------------------------------

  private bindElements(): void {
    const q = <T extends HTMLElement>(id: string): T => {
      const el = this.root.querySelector<T>(`#${id}`);
      if (!el) throw new Error(`Missing shell element #${id}`);
      return el;
    };
    this.tabsEl = q('tabs');
    this.viewsEl = q('views');
    this.omniInput = q<HTMLInputElement>('omniInput');
    this.omniIcon = q('omniIcon');
    this.suggestionsEl = q('suggestions');
    this.backBtn = q<HTMLButtonElement>('backBtn');
    this.forwardBtn = q<HTMLButtonElement>('forwardBtn');
    this.reloadBtn = q<HTMLButtonElement>('reloadBtn');
    this.shieldBtn = q<HTMLButtonElement>('shieldBtn');
    this.shieldCount = q('shieldCount');
    this.zoomChip = q('zoomChip');
    this.readerBtn = q<HTMLButtonElement>('readerBtn');
    this.bookmarkBtn = q<HTMLButtonElement>('bookmarkBtn');
    this.privateFlag = q('privateFlag');
    this.findbar = q('findbar');
    this.findInput = q<HTMLInputElement>('findInput');
    this.findCount = q('findCount');
    this.shieldPop = q('shieldPop');
    this.menuPop = q('menuPop');
    this.tabsPop = q('tabsPop');
    this.landing = q('landing');
    this.paletteBackdrop = q('palette');
    this.paletteInput = q<HTMLInputElement>('paletteInput');
    this.paletteList = q('paletteList');
    this.toastEl = q('toast');
    this.extCommandsEl = q('extCommands');
  }

  private bindEvents(): void {
    this.root.addEventListener('click', (e) => {
      const target = e.target as Element | null;
      const cmdEl = target?.closest?.('[data-cmd]');
      if (cmdEl) {
        e.preventDefault();
        this.command(cmdEl.getAttribute('data-cmd') || '');
        return;
      }
      // Click outside popovers closes them.
      if (this.shieldPop.hidden === false && !this.shieldPop.contains(target as Node) && !this.shieldBtn.contains(target as Node)) {
        this.shieldPop.hidden = true;
      }
      if (this.menuPop.hidden === false && !this.menuPop.contains(target as Node) && !this.menuBtn.contains(target as Node)) {
        this.menuPop.hidden = true;
      }
      const tabsSwitchBtn = this.root.querySelector('#tabsSwitchBtn');
      if (this.tabsPop.hidden === false && !this.tabsPop.contains(target as Node) && !(tabsSwitchBtn && tabsSwitchBtn.contains(target as Node))) {
        this.tabsPop.hidden = true;
      }
      if (this.suggestionsEl.hidden === false && !this.suggestionsEl.contains(target as Node) && !this.omniInput.contains(target as Node)) {
        this.hideSuggestions();
      }
    });

    this.paletteBackdrop.addEventListener('mousedown', (e) => {
      if (e.target === this.paletteBackdrop) this.closePalette();
    });

    // Omnibox
    this.omniInput.addEventListener('focus', () => {
      this.omniInput.select();
    });
    this.omniInput.addEventListener('input', () => this.updateSuggestions());
    this.omniInput.addEventListener('keydown', (e) => this.onOmniKey(e));
    this.omniInput.addEventListener('blur', () => {
      window.setTimeout(() => {
        if (document.activeElement !== this.omniInput) this.hideSuggestions();
      }, 120);
    });

    // Find bar
    this.findInput.addEventListener('input', () => {
      const v = this.activeView();
      const count = v.startFind(this.findInput.value);
      if (!v.hasFindQuery()) this.findCount.textContent = '0 / 0';
      else this.findCount.textContent = count ? `${v.findPosition()} / ${count}` : 'No matches';
    });
    this.findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const v = this.activeView();
        v.findStep(e.shiftKey ? -1 : 1);
        this.updateFindCount();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    });

    // Palette
    this.paletteInput.addEventListener('input', () => this.renderPalette());
    this.paletteInput.addEventListener('keydown', (e) => this.onPaletteKey(e));

    // Global keyboard
    window.addEventListener('keydown', (e) => this.onKeyDown(e));

    // System theme changes
    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', () => {
        if (this.store.state.settings.theme === 'system') this.applyTheme();
      });
    } catch {
      // ignore
    }

    // Tab drag and drop is bound when tabs render.
    this.tabsEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      const dragging = this.draggingId;
      if (!dragging) return;
      const over = (e.target as Element | null)?.closest?.('.tab') as HTMLElement | null;
      if (!over) return;
      const overId = over.dataset.tabId;
      if (!overId || overId === dragging) return;
      const from = this.tabs.findIndex((t) => t.id === dragging);
      const to = this.tabs.findIndex((t) => t.id === overId);
      if (from === -1 || to === -1) return;
      const [moved] = this.tabs.splice(from, 1);
      this.tabs.splice(to, 0, moved);
      this.renderTabs();
    });
    this.tabsEl.addEventListener('drop', (e) => e.preventDefault());
  }

  private get menuBtn(): HTMLElement {
    return this.root.querySelector('#menuBtn') as HTMLElement;
  }

  private draggingId: string | null = null;

  // -------------------------------------------------------------------------
  // Host interface for PageView
  // -------------------------------------------------------------------------

  theme(): 'light' | 'dark' {
    return this.currentTheme;
  }

  extensionCss(): string[] {
    const css = this.extensionHost?.injectedCss() ?? '';
    return css ? [css] : [];
  }

  isPrivate(view?: PageView): boolean {
    if (view) return this.tabs.find((t) => t.view === view)?.isPrivate ?? false;
    return this.activeTab()?.isPrivate ?? false;
  }

  onStatus(view: PageView): void {
    const tab = this.tabs.find((t) => t.view === view);
    if (!tab) return;
    const s = view.status;
    if (s.title) tab.entries[tab.index].title = s.title;
    if (s.url) tab.entries[tab.index].url = s.url;
    tab.pane.dataset.mode = s.kind === 'newtab' ? 'newtab' : s.kind === 'bench' ? 'bench' : 'page';
    if (s.kind === 'newtab') {
      renderNewTab(tab.newtabPane, this.newTabHost(tab), { private: tab.isPrivate });
    } else if (s.kind === 'bench') {
      tab.benchRendered = false;
      renderBench(tab.benchPane, {
        getLastTimings: () => this.lastRealTimings,
        getLastPageInfo: () => this.lastRealPage,
      });
      tab.benchRendered = true;
    }
    if (tab.id === this.activeId) this.updateChrome();
    this.renderTabs();
  }

  onAction(action: string): void {
    void this.handleAction(action);
  }

  onNavigate(url: string): void {
    this.navigate(url);
  }

  onNewTab(url: string): void {
    this.newTab(url, { isPrivate: this.isPrivate(), activate: true });
  }

  onDownload(entry: DownloadEntry, blob: Blob): void {
    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = entry.filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      // ignore
    }
    this.toast(`Saved ${entry.filename}`);
  }

  onLoaded(view: PageView): void {
    const tab = this.tabs.find((t) => t.view === view);
    if (!tab) return;
    const s = view.status;
    tab.entries[tab.index] = { url: s.kind === 'newtab' ? internalUrl('newtab') : s.url, title: s.title || s.url };
    if (!tab.isPrivate && (s.kind === 'web' || s.kind === 'text' || s.kind === 'image')) {
      this.store.recordVisit(s.url, s.title || s.url);
    }
    if (s.kind === 'web') {
      this.lastRealTimings = view.getTimings();
      this.lastRealPage = { title: s.title, nodes: 0 };
    }
    if (tab.id === this.activeId) this.updateChrome();
    this.renderTabs();
  }

  private lastRealTimings: import('@quadton/engine').RenderTimings | null = null;
  private lastRealPage: { title: string; nodes: number } | null = null;

  // -------------------------------------------------------------------------
  // Extensions
  // -------------------------------------------------------------------------

  private initExtensions(): void {
    const packages: ExtensionPackage[] = [{ manifest: SAMPLE_EXTENSION_MANIFEST, moduleKey: 'sample.reading-tint' }];
    this.extensionHost = new ExtensionHost({
      createWorker: () =>
        new Worker(new URL('./extensions/extension-worker.ts', import.meta.url), { type: 'module' }) as unknown as ExtensionWorkerLike,
      storage: {
        read: (extensionId, key) => {
          const all = readJson<Record<string, unknown>>(`quadton.extension.${extensionId}`, {});
          return all[key];
        },
        write: (extensionId, key, value) => {
          const storageKey = `quadton.extension.${extensionId}`;
          const all = readJson<Record<string, unknown>>(storageKey, {});
          all[key] = value;
          return writeJson(storageKey, all);
        },
      },
      fetchPublic: (url) => proxyFetch(url),
      getActiveTab: () => {
        const tab = this.activeTab();
        if (!tab) return null;
        const s = tab.view.status;
        return { url: s.url || tab.entries[tab.index].url, title: s.title || '', isPrivate: tab.isPrivate };
      },
      onChanged: () => this.applyExtensionState(),
      onNotice: (message) => this.toast(message),
    });
    void this.extensionHost.loadAll(packages);
  }

  private applyExtensionState(): void {
    const css = this.extensionHost.injectedCss();
    const extra = css ? [css] : [];
    for (const tab of this.tabs) tab.view.setExtensionCss(extra);
    this.renderExtensionCommands();
  }

  private renderExtensionCommands(): void {
    if (!this.extCommandsEl) return;
    clear(this.extCommandsEl);
    const entries = this.extensionHost.commands();
    for (const entry of entries) {
      const icon = extensionIcon(entry.icon);
      const btn = h('button', {
        class: `icon-btn ext-command-btn${entry.active ? ' on' : ''}`,
        type: 'button',
        'aria-pressed': entry.active ? 'true' : 'false',
        'aria-label': `${entry.title} (${entry.extensionName})`,
        title: `${entry.title} \u00b7 ${entry.extensionName}`,
        disabled: entry.ready ? undefined : true,
        dataset: { extensionId: entry.extensionId, commandId: entry.commandId },
        html: svgIcon(icon, 17),
        onClick: () => this.extensionHost.runCommand(entry.extensionId, entry.commandId),
      });
      this.extCommandsEl.appendChild(btn);
    }
    this.extCommandsEl.hidden = entries.length === 0;
  }

  private newTabHost(tab: Tab): { store: Store; theme(): 'light' | 'dark'; search(text: string): void; navigate(url: string): void } {
    return {
      store: this.store,
      theme: () => this.currentTheme,
      search: (text: string) => {
        const res = normalizeInput(text, this.store.state.settings.httpsFirst);
        this.navigate(res.url);
      },
      navigate: (url: string) => {
        if (this.activeId !== tab.id) this.setActive(tab.id);
        this.navigate(url);
      },
    };
  }

  // -------------------------------------------------------------------------
  // Tabs
  // -------------------------------------------------------------------------

  activeTab(): Tab | null {
    return this.tabs.find((t) => t.id === this.activeId) ?? null;
  }

  activeView(): PageView {
    const tab = this.activeTab();
    if (!tab) throw new Error('No active tab');
    return tab.view;
  }

  newTab(url: string = internalUrl('newtab'), opts: { isPrivate?: boolean; activate?: boolean } = {}): Tab {
    const state = this.store.state;
    const isPrivate = opts.isPrivate ?? (url === internalUrl('newtab') && state.settings.privateByDefault);
    const id = makeId();
    const pane = h('div', { class: 'tab-pane', dataset: { mode: 'page' } });
    const viewHost = h('div', { class: 'view-host' });
    const newtabPane = h('div', { class: 'newtab-pane' });
    const benchPane = h('div', { class: 'bench-pane' });
    pane.append(viewHost, newtabPane, benchPane);
    this.viewsEl.appendChild(pane);
    const tab: Tab = {
      id, isPrivate, entries: [{ url, title: '' }], index: 0,
      view: null as unknown as PageView, pane, viewHost, newtabPane, benchPane, benchRendered: false,
    };
    tab.view = new PageView(this, viewHost);
    this.tabs.push(tab);
    if (opts.activate !== false || !this.activeId) this.setActive(id);
    else this.renderTabs();
    void tab.view.load(url);
    if (this.tabs.length > 1) this.toast(isPrivate ? 'New private tab' : 'New tab');
    return tab;
  }

  setActive(id: string): void {
    if (!this.tabs.some((t) => t.id === id)) return;
    this.activeId = id;
    this.closePopovers();
    for (const t of this.tabs) {
      t.pane.classList.toggle('active', t.id === id);
    }
    this.renderTabs();
    this.updateChrome();
    if (this.findOpen) this.closeFind();
  }

  closeTab(id: string): void {
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const tab = this.tabs[idx];
    tab.view.destroy();
    tab.pane.remove();
    this.tabs.splice(idx, 1);
    if (this.tabs.length === 0) {
      this.activeId = '';
      this.newTab(internalUrl('newtab'), { activate: true });
      return;
    }
    if (this.activeId === id) {
      const next = this.tabs[Math.min(idx, this.tabs.length - 1)];
      this.setActive(next.id);
    } else {
      this.renderTabs();
    }
  }

  cycleTab(dir: 1 | -1): void {
    if (this.tabs.length < 2) return;
    const idx = this.tabs.findIndex((t) => t.id === this.activeId);
    const next = this.tabs[(idx + dir + this.tabs.length) % this.tabs.length];
    this.setActive(next.id);
  }

  private renderTabs(): void {
    clear(this.tabsEl);
    for (const tab of this.tabs) {
      const active = tab.id === this.activeId;
      const s = tab.view.status;
      const title = s.title || tab.entries[tab.index].title || (tab.isPrivate ? 'Private tab' : 'New tab');
      const loading = s.loading;
      const iconHtml = tab.isPrivate ? svgIcon('private', 14) : loading ? '<span class="tab-spinner"></span>' : svgIcon(this.faviconFor(s), 14);
      const el = h('div', {
        class: `tab${active ? ' active' : ''}${tab.isPrivate ? ' private' : ''}${loading ? ' loading' : ''}`,
        role: 'tab',
        'aria-selected': active ? 'true' : 'false',
        title: `${title}${tab.isPrivate ? ' (private)' : ''}`,
        draggable: 'true',
        dataset: { tabId: tab.id },
        onMousedown: (e: MouseEvent) => {
          if (e.button === 1) {
            e.preventDefault();
            this.closeTab(tab.id);
          }
        },
        onClick: (e: MouseEvent) => {
          const t = e.target as Element;
          if (t.closest('.tab-close')) {
            e.stopPropagation();
            this.closeTab(tab.id);
            return;
          }
          this.setActive(tab.id);
        },
        onDragstart: (e: DragEvent) => {
          this.draggingId = tab.id;
          el.classList.add('dragging');
          try {
            e.dataTransfer?.setData('text/plain', tab.id);
          } catch {
            // ignore
          }
        },
        onDragend: () => {
          this.draggingId = null;
          el.classList.remove('dragging');
          this.renderTabs();
        },
      },
        h('span', { class: 'tab-fav', html: iconHtml }),
        h('span', { class: 'tab-title', text: title }),
        h('button', { class: 'tab-close', type: 'button', 'aria-label': `Close ${title}`, title: 'Close tab (Ctrl+W)', html: svgIcon('close', 13) }),
      );
      this.tabsEl.appendChild(el);
    }
  }

  private faviconFor(s: ViewStatus): IconName {
    if (s.kind === 'newtab') return 'plus';
    if (s.kind === 'error') return 'info';
    if (s.kind === 'download') return 'download';
    if (s.kind === 'image') return 'image';
    if (s.kind === 'bench') return 'grid';
    if (s.kind === 'internal') {
      const p = s.url.replace('quadton://', '');
      if (p === 'settings') return 'gear';
      if (p === 'history') return 'clock';
      if (p === 'bookmarks') return 'bookmark';
      if (p === 'downloads') return 'download';
      if (p === 'privacy') return 'shield';
      if (p === 'gallery') return 'grid';
      if (p === 'shortcuts') return 'keyboard';
      if (p === 'about') return 'info';
      if (p.startsWith('demo/')) return 'grid';
      return 'globe';
    }
    return 'globe';
  }

  // -------------------------------------------------------------------------
  // Navigation
  // -------------------------------------------------------------------------

  navigate(url: string): void {
    const tab = this.activeTab();
    if (!tab) {
      this.newTab(url, { activate: true });
      return;
    }
    const clean = url.trim();
    if (!clean) return;
    if (tab.index < tab.entries.length - 1) tab.entries = tab.entries.slice(0, tab.index + 1);
    tab.entries.push({ url: clean, title: '' });
    tab.index = tab.entries.length - 1;
    this.hideSuggestions();
    this.closePopovers();
    if (tab.index > 0) tab.entries[tab.index - 1] = { ...tab.entries[tab.index - 1] };
    this.updateChrome();
    void tab.view.load(clean);
  }

  back(): void {
    const tab = this.activeTab();
    if (!tab || tab.index <= 0) return;
    tab.index--;
    this.closePopovers();
    this.updateChrome();
    void tab.view.load(tab.entries[tab.index].url);
  }

  forward(): void {
    const tab = this.activeTab();
    if (!tab || tab.index >= tab.entries.length - 1) return;
    tab.index++;
    this.closePopovers();
    this.updateChrome();
    void tab.view.load(tab.entries[tab.index].url);
  }

  reload(): void {
    const tab = this.activeTab();
    if (!tab) return;
    const v = tab.view;
    if (v.status.loading) {
      v.stop();
      return;
    }
    const url = v.status.kind === 'error' ? tab.entries[tab.index].url : v.status.url || tab.entries[tab.index].url;
    void v.load(url);
  }

  private currentUrlForBar(): string {
    const tab = this.activeTab();
    if (!tab) return '';
    const s = tab.view.status;
    if (s.kind === 'newtab') return '';
    return s.url || tab.entries[tab.index].url;
  }

  private updateChrome(): void {
    const tab = this.activeTab();
    if (!tab) return;
    const v = tab.view;
    const s = v.status;
    const url = this.currentUrlForBar();

    if (document.activeElement !== this.omniInput) {
      this.omniInput.value = url;
    }
    const docTitle = s.kind === 'newtab' ? 'New tab' : s.title || (url ? prettyUrl(url) : 'New tab');
    document.title = s.kind === 'newtab' ? 'Quadton Browser' : `${docTitle} \u2014 Quadton Browser`;

    this.backBtn.disabled = tab.index <= 0;
    this.forwardBtn.disabled = tab.index >= tab.entries.length - 1;

    this.reloadBtn.innerHTML = s.loading ? svgIcon('stop') : svgIcon('reload');
    this.reloadBtn.title = s.loading ? 'Stop loading (Esc)' : 'Reload (Ctrl+R)';
    this.reloadBtn.setAttribute('aria-label', s.loading ? 'Stop loading' : 'Reload');
    this.reloadBtn.dataset.cmd = s.loading ? 'stop' : 'reload';

    this.privateFlag.hidden = !tab.isPrivate;

    // Shield badge
    const origin = originOf(s.url);
    const site = this.store.state.counters.perSite[origin];
    const blocked = s.kind === 'newtab' ? this.store.state.counters.blocked : (site?.blocked ?? 0) + (s.blocked > (site?.blocked ?? 0) && tab.isPrivate ? s.blocked : 0);
    const blockedOnPage = tab.isPrivate ? s.blocked : site?.blocked ?? s.blocked;
    const badge = Math.max(blocked, blockedOnPage);
    this.shieldCount.hidden = !(badge > 0);
    this.shieldCount.textContent = badge > 99 ? '99+' : String(badge);
    this.shieldBtn.classList.toggle('active', badge > 0);
    this.shieldBtn.title = badge > 0 ? `${badge} request(s) blocked on this site` : 'Privacy for this site';

    // Address bar icon
    if (s.kind === 'error') {
      this.omniIcon.innerHTML = svgIcon('info', 15);
      this.omniInput.classList.add('error');
    } else {
      this.omniIcon.innerHTML = url.startsWith('https://') ? svgIcon('lock', 15) : url.startsWith('quadton://') ? svgIcon('shield', 15) : svgIcon('globe', 15);
      this.omniInput.classList.remove('error');
    }

    // Zoom chip
    const zoom = v.getZoom();
    this.zoomChip.hidden = Math.abs(zoom - 1) < 0.001;
    this.zoomChip.textContent = `${Math.round(zoom * 100)}%`;

    // Reader
    this.readerBtn.hidden = !s.canReader;
    this.readerBtn.classList.toggle('on', s.reader);
    this.readerBtn.title = s.reader ? 'Leave reader mode' : 'Reader mode';

    // Bookmark star
    const bookmarked = !!url && this.store.isBookmarked(url) && s.kind !== 'newtab';
    this.bookmarkBtn.innerHTML = svgIcon(bookmarked ? 'star-filled' : 'star', 17);
    this.bookmarkBtn.classList.toggle('on', bookmarked);
    this.bookmarkBtn.disabled = s.kind === 'newtab';
  }

  // -------------------------------------------------------------------------
  // Theme
  // -------------------------------------------------------------------------

  applyTheme(): void {
    const theme = resolveTheme(this.store.state.settings.theme);
    this.currentTheme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#141416' : '#F5F5F7');
    for (const tab of this.tabs) {
      tab.view.refreshTheme();
      if (tab.view.status.kind === 'newtab') renderNewTab(tab.newtabPane, this.newTabHost(tab), { private: tab.isPrivate });
    }
    if (!this.shieldPop.hidden) this.openShield();
    if (!this.menuPop.hidden) this.openMenu();
    if (!this.tabsPop.hidden) this.openTabSwitcher();
  }

  // -------------------------------------------------------------------------
  // Omnibox suggestions
  // -------------------------------------------------------------------------

  private updateSuggestions(): void {
    const value = this.omniInput.value.trim();
    if (!value) {
      this.hideSuggestions();
      return;
    }
    const httpsFirst = this.store.state.settings.httpsFirst;
    const res = normalizeInput(value, httpsFirst);
    const out: Suggestion[] = [];
    if (res.kind === 'search') {
      out.push({ label: `Search DuckDuckGo for \u201c${value}\u201d`, sub: 'DuckDuckGo', kind: 'search', url: res.url });
    } else if (res.kind === 'internal') {
      const p = res.url.replace('quadton://', '');
      out.push({ label: INTERNAL_LABELS[p] || `Open ${res.url}`, sub: res.url, kind: 'internal', url: res.url });
    } else {
      out.push({ label: `Open ${value}`, sub: res.url, kind: 'open', url: res.url });
    }
    const ql = value.toLowerCase();
    const seen = new Set(out.map((o) => o.url));
    for (const hm of this.store.state.history) {
      if (out.length >= 7) break;
      if (hm.url === out[0].url || seen.has(hm.url)) continue;
      if (hm.url.toLowerCase().includes(ql) || hm.title.toLowerCase().includes(ql)) {
        out.push({ label: hm.title || hm.url, sub: prettyUrl(hm.url), kind: 'history', url: hm.url });
        seen.add(hm.url);
      }
    }
    for (const page of INTERNAL_PAGES) {
      if (out.length >= 8) break;
      const url = internalUrl(page);
      if (seen.has(url) || !page.includes(ql)) continue;
      out.push({ label: INTERNAL_LABELS[page] || page, sub: url, kind: 'internal', url });
      seen.add(url);
    }
    this.suggestions = out;
    this.suggestionIndex = 0;
    this.renderSuggestions();
  }

  private renderSuggestions(): void {
    if (!this.suggestions.length) {
      this.hideSuggestions();
      return;
    }
    clear(this.suggestionsEl);
    this.suggestions.forEach((s, i) => {
      const icon: IconName = s.kind === 'search' ? 'search' : s.kind === 'history' ? 'clock' : s.kind === 'internal' ? 'shield' : 'globe';
      const row = h('div', {
        class: `suggestion${i === this.suggestionIndex ? ' active' : ''}`,
        role: 'option',
        'aria-selected': i === this.suggestionIndex ? 'true' : 'false',
        onMousedown: (e: MouseEvent) => {
          e.preventDefault();
          this.chooseSuggestion(i);
        },
      },
        h('span', { class: 'suggestion-icon', html: svgIcon(icon, 15) }),
        h('span', { class: 'suggestion-text' },
          h('span', { class: 'suggestion-label', text: s.label }),
          h('span', { class: 'suggestion-sub', text: s.sub }),
        ),
      );
      this.suggestionsEl.appendChild(row);
    });
    this.suggestionsEl.hidden = false;
  }

  private hideSuggestions(): void {
    this.suggestions = [];
    this.suggestionIndex = -1;
    this.suggestionsEl.hidden = true;
    clear(this.suggestionsEl);
  }

  private chooseSuggestion(i: number): void {
    const s = this.suggestions[i];
    if (!s) return;
    const url = s.url;
    this.hideSuggestions();
    this.omniInput.blur();
    this.navigate(url);
  }

  private onOmniKey(e: KeyboardEvent): void {
    const open = !this.suggestionsEl.hidden && this.suggestions.length > 0;
    if (e.key === 'ArrowDown' && open) {
      e.preventDefault();
      this.suggestionIndex = (this.suggestionIndex + 1) % this.suggestions.length;
      this.renderSuggestions();
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault();
      this.suggestionIndex = (this.suggestionIndex - 1 + this.suggestions.length) % this.suggestions.length;
      this.renderSuggestions();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && this.suggestionIndex >= 0) {
        this.chooseSuggestion(this.suggestionIndex);
      } else {
        const value = this.omniInput.value.trim();
        if (!value) return;
        const res = normalizeInput(value, this.store.state.settings.httpsFirst);
        this.hideSuggestions();
        this.omniInput.blur();
        this.navigate(res.url);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.hideSuggestions();
      this.omniInput.blur();
    }
  }

  private focusOmnibox(): void {
    this.omniInput.focus();
    this.omniInput.select();
  }

  // -------------------------------------------------------------------------
  // Find bar
  // -------------------------------------------------------------------------

  openFind(): void {
    const v = this.activeView();
    if (v.status.kind === 'newtab' || v.status.kind === 'bench') return;
    this.findOpen = true;
    this.findbar.hidden = false;
    this.findInput.focus();
    this.findInput.select();
    if (this.findInput.value) {
      const count = v.startFind(this.findInput.value);
      this.findCount.textContent = count ? `${v.findPosition()} / ${count}` : 'No matches';
    }
  }

  closeFind(): void {
    this.findOpen = false;
    this.findbar.hidden = true;
    this.activeView().clearFind();
    this.findCount.textContent = '0 / 0';
  }

  private updateFindCount(): void {
    const v = this.activeView();
    const count = v.findCount();
    this.findCount.textContent = count ? `${v.findPosition()} / ${count}` : this.findInput.value ? 'No matches' : '0 / 0';
  }

  // -------------------------------------------------------------------------
  // Popovers
  // -------------------------------------------------------------------------

  private closePopovers(): void {
    this.shieldPop.hidden = true;
    this.menuPop.hidden = true;
    this.tabsPop.hidden = true;
  }

  private renderPopover(el: HTMLElement, items: PopoverItem[]): void {
    clear(el);
    for (const item of items) {
      if (item.sep) {
        el.appendChild(h('div', { class: 'pop-sep' }));
        continue;
      }
      const btn = h('button', {
        class: `pop-item${item.disabled ? ' disabled' : ''}${item.danger ? ' danger' : ''}`,
        type: 'button',
        disabled: item.disabled ? true : undefined,
        onClick: () => {
          this.closePopovers();
          item.run?.();
        },
      },
        item.icon ? h('span', { class: 'pop-icon', html: svgIcon(item.icon, 16) }) : h('span', { class: 'pop-icon' }),
        h('span', { class: 'pop-label', text: item.label }),
        item.hint ? h('span', { class: 'pop-hint', text: item.hint }) : item.checked ? h('span', { class: 'pop-check', html: svgIcon('check', 15) }) : null,
      );
      el.appendChild(btn);
    }
  }

  private shieldPopoverItems(url: string): PopoverItem[] {
    const blocked = matchBlocklist(hostOf(url) || '', this.store.compiledBlocklist());
    return [
      { label: 'Block ads and trackers', checked: this.store.state.settings.blockAds, run: () => this.handleAction(`toggle:blockAds`) },
      { label: 'HTTPS-first', checked: this.store.state.settings.httpsFirst, run: () => this.handleAction('toggle:httpsFirst') },
      { label: 'Reload this page', icon: 'reload', run: () => this.reload() },
      { label: 'Privacy report', icon: 'shield', run: () => this.navigate('quadton://privacy') },
      { label: 'Site data', icon: 'trash', run: () => this.navigate('quadton://sitedata') },
      { label: 'Settings', icon: 'gear', run: () => this.navigate('quadton://settings') },
      { sep: true },
      { label: blocked ? `This domain is on the blocklist (${blocked.category})` : 'This domain is not on the blocklist', icon: blocked ? 'shield' : 'info', disabled: true },
    ];
  }

  openShield(): void {
    this.closePopovers();
    const v = this.activeView();
    const s = v.status;
    const origin = originOf(s.url);
    const site = s.kind === 'newtab' ? undefined : this.store.state.counters.perSite[origin];
    const hosts = site?.blockedHosts ?? [];
    const blocked = s.kind === 'newtab' ? this.store.state.counters.blocked : site?.blocked ?? 0;
    const requests = s.kind === 'newtab' ? this.store.state.counters.requests : site?.requests ?? 0;
    clear(this.shieldPop);
    const host = s.kind === 'newtab' ? 'Quadton start page' : hostOf(s.url) || prettyUrl(s.url) || 'This page';
    const headerText = s.kind === 'newtab'
      ? `${blocked.toLocaleString()} request(s) blocked in total so far.`
      : site
        ? `${blocked.toLocaleString()} request(s) blocked, ${requests.toLocaleString()} seen on this site.`
        : 'No network requests recorded for this site yet. Internal pages and demo pages are fully offline.';
    this.shieldPop.appendChild(h('div', { class: 'pop-head' },
      h('span', { class: 'pop-head-icon', html: svgIcon('shield', 18) }),
      h('div', {},
        h('div', { class: 'pop-title', text: host }),
        h('div', { class: 'pop-sub', text: headerText }),
      ),
    ));
    if (hosts.length) {
      this.shieldPop.appendChild(h('div', { class: 'pop-chips' },
        h('div', { class: 'pop-chips-title', text: 'Blocked hosts on this site' }),
        ...hosts.slice(0, 12).map((hh) => h('span', { class: 'pop-chip', text: hh })),
      ));
    }
    if (s.kind !== 'newtab' && origin && origin !== 'quadton') {
      const perms = this.store.getPermissions(origin);
      const current = perms.images ?? 'default';
      const segBtn = (value: 'default' | 'allow' | 'block', label: string): HTMLElement =>
        h('button', {
          class: `seg-btn${current === value ? ' on' : ''}`,
          type: 'button',
          onClick: () => {
            this.store.setPermission(origin, 'images', value === 'default' ? undefined : value);
            this.toast(`Images on ${hostOf(s.url) || origin}: ${label.toLowerCase()}`);
            this.openShield();
            if (value === 'allow' || value === 'default') this.reload();
          },
        }, label);
      this.shieldPop.appendChild(h('div', { class: 'pop-row' },
        h('span', { class: 'pop-row-label', text: 'Images on this site' }),
        h('span', { class: 'seg' }, segBtn('default', 'Allow'), segBtn('block', 'Block')),
      ));
    }
    const list = h('div', { class: 'pop-list' });
    this.shieldPop.appendChild(list);
    this.renderPopoverInto(list, this.shieldPopoverItems(s.url));
    this.shieldPop.hidden = false;
  }

  private renderPopoverInto(el: HTMLElement, items: PopoverItem[]): void {
    const tmp = h('div');
    this.renderPopover(tmp, items);
    while (tmp.firstChild) el.appendChild(tmp.firstChild);
  }

  openMenu(): void {
    this.closePopovers();
    const tab = this.activeTab();
    const v = tab?.view;
    const s = v?.status;
    const theme = this.store.state.settings.theme;
    const items: PopoverItem[] = [
      { label: 'New tab', icon: 'plus', hint: 'Ctrl+T', run: () => this.newTab(internalUrl('newtab'), { isPrivate: false, activate: true }) },
      { label: 'New private tab', icon: 'private', hint: 'Ctrl+Shift+P', run: () => this.newTab(internalUrl('newtab'), { isPrivate: true, activate: true }) },
      { sep: true },
      { label: 'History', icon: 'clock', hint: 'Ctrl+H', run: () => this.navigate('quadton://history') },
      { label: 'Bookmarks', icon: 'bookmark', hint: 'Ctrl+B adds', run: () => this.navigate('quadton://bookmarks') },
      { label: 'Downloads', icon: 'download', hint: 'Ctrl+J', run: () => this.navigate('quadton://downloads') },
      { sep: true },
      { label: s?.reader ? 'Leave reader mode' : 'Reader mode', icon: 'reader', hint: s?.canReader ? undefined : 'Not available here', disabled: !s?.canReader, checked: s?.reader, run: () => this.command('reader') },
      { label: 'Find in page', icon: 'search', hint: 'Ctrl+F', disabled: s?.kind === 'newtab' || s?.kind === 'bench', run: () => this.openFind() },
      { label: 'Zoom in', icon: 'plus', hint: 'Ctrl++', disabled: !v || s?.kind === 'bench', run: () => this.command('zoom-in') },
      { label: 'Zoom out', icon: 'minimize', hint: 'Ctrl+-', disabled: !v || s?.kind === 'bench', run: () => this.command('zoom-out') },
      { label: 'Reset zoom', icon: 'reload', hint: 'Ctrl+0', disabled: !v || s?.kind === 'bench', run: () => this.command('zoom-reset') },
      { sep: true },
      { label: 'Theme: Light', icon: 'sun', checked: theme === 'light', run: () => this.handleAction('theme:light') },
      { label: 'Theme: Dark', icon: 'moon', checked: theme === 'dark', run: () => this.handleAction('theme:dark') },
      { label: 'Theme: System', icon: 'monitor', checked: theme === 'system', run: () => this.handleAction('theme:system') },
      { sep: true },
      ...this.extensionHost.commands().map((entry) => ({
        label: entry.title,
        icon: extensionIcon(entry.icon),
        checked: entry.active,
        hint: entry.extensionName,
        disabled: !entry.ready,
        run: () => this.extensionHost.runCommand(entry.extensionId, entry.commandId),
      })),
      ...(this.extensionHost.commands().length > 0 ? [{ sep: true } as PopoverItem] : []),
      { label: 'Privacy report', icon: 'shield', run: () => this.navigate('quadton://privacy') },
      { label: 'Gallery', icon: 'grid', run: () => this.navigate('quadton://gallery') },
      { label: 'Settings', icon: 'gear', run: () => this.navigate('quadton://settings') },
      { label: 'Keyboard shortcuts', icon: 'keyboard', hint: '?', run: () => this.navigate('quadton://shortcuts') },
      { label: 'About Quadton Browser', icon: 'info', run: () => this.navigate('quadton://about') },
    ];
    this.renderPopover(this.menuPop, items);
    this.menuPop.hidden = false;
  }

  openTabSwitcher(): void {
    this.closePopovers();
    if (!this.tabs.length) return;
    const items: PopoverItem[] = this.tabs.map((t) => {
      const s = t.view.status;
      const title = s.title || t.entries[t.index].title || (t.isPrivate ? 'Private tab' : 'New tab');
      return {
        label: title.length > 42 ? title.slice(0, 41) + '\u2026' : title,
        icon: t.isPrivate ? 'private' : 'globe',
        hint: t.id === this.activeId ? 'Active' : prettyUrl(this.currentUrlForTab(t)),
        checked: t.id === this.activeId,
        run: () => this.setActive(t.id),
      };
    });
    items.push({ sep: true }, { label: 'New tab', icon: 'plus', hint: 'Ctrl+T', run: () => this.newTab(internalUrl('newtab'), { isPrivate: false, activate: true }) }, { label: 'New private tab', icon: 'private', hint: 'Ctrl+Shift+P', run: () => this.newTab(internalUrl('newtab'), { isPrivate: true, activate: true }) });
    this.renderPopover(this.tabsPop, items);
    const tabsSwitchBtn = this.root.querySelector('#tabsSwitchBtn');
    if (tabsSwitchBtn) {
      const rect = tabsSwitchBtn.getBoundingClientRect();
      this.tabsPop.style.left = `${Math.max(8, rect.left)}px`;
    }
    this.tabsPop.hidden = false;
  }

  private currentUrlForTab(t: Tab): string {
    const s = t.view.status;
    return s.url || t.entries[t.index].url;
  }

  // -------------------------------------------------------------------------
  // Command palette
  // -------------------------------------------------------------------------

  private baseCommands(): PaletteItem[] {
    const cmd = (label: string, icon: IconName, run: () => void, sub?: string): PaletteItem => ({ label, icon, run, sub, group: 'Commands' });
    const items: PaletteItem[] = [
      cmd('New tab', 'plus', () => this.newTab(internalUrl('newtab'), { isPrivate: false, activate: true }), 'Ctrl+T'),
      cmd('New private tab', 'private', () => this.newTab(internalUrl('newtab'), { isPrivate: true, activate: true }), 'Ctrl+Shift+P'),
      cmd('Close tab', 'close', () => this.closeTab(this.activeId), 'Ctrl+W'),
      cmd('Reload page', 'reload', () => this.reload(), 'Ctrl+R'),
      cmd('Back', 'back', () => this.back(), 'Alt+Left'),
      cmd('Forward', 'forward', () => this.forward(), 'Alt+Right'),
      cmd('Find in page', 'search', () => this.openFind(), 'Ctrl+F'),
      cmd('Toggle reader mode', 'reader', () => this.command('reader'), ''),
      cmd('Bookmark this page', 'bookmark', () => this.toggleBookmark(), 'Ctrl+B'),
      cmd('Zoom in', 'plus', () => this.command('zoom-in'), 'Ctrl++'),
      cmd('Zoom out', 'minimize', () => this.command('zoom-out'), 'Ctrl+-'),
      cmd('Reset zoom', 'reload', () => this.command('zoom-reset'), 'Ctrl+0'),
      cmd('Theme: light', 'sun', () => this.handleAction('theme:light'), ''),
      cmd('Theme: dark', 'moon', () => this.handleAction('theme:dark'), ''),
      cmd('Theme: follow system', 'monitor', () => this.handleAction('theme:system'), ''),
      cmd('Open history', 'clock', () => this.navigate('quadton://history'), ''),
      cmd('Open bookmarks', 'bookmark', () => this.navigate('quadton://bookmarks'), ''),
      cmd('Open downloads', 'download', () => this.navigate('quadton://downloads'), ''),
      cmd('Open privacy report', 'shield', () => this.navigate('quadton://privacy'), ''),
      cmd('Open site data', 'trash', () => this.navigate('quadton://sitedata'), ''),
      cmd('Open settings', 'gear', () => this.navigate('quadton://settings'), ''),
      cmd('Open gallery', 'grid', () => this.navigate('quadton://gallery'), ''),
      cmd('Open benchmark', 'grid', () => this.navigate('quadton://bench'), ''),
      cmd('Update blocklist', 'shield', () => void this.handleAction('blocklist:update'), ''),
      cmd('Clear all site data', 'trash', () => void this.handleAction('sites:clear-all'), ''),
      cmd('Reset privacy statistics', 'trash', () => void this.handleAction('privacy:reset'), ''),
      cmd('Open keyboard shortcuts', 'keyboard', () => this.navigate('quadton://shortcuts'), '?'),
      cmd('Open about page', 'info', () => this.navigate('quadton://about'), ''),
    ];
    return items;
  }

  private buildPalette(query: string): PaletteItem[] {
    const q = query.trim();
    const ql = q.toLowerCase();
    const items: PaletteItem[] = [];
    if (q) {
      const res = normalizeInput(q, this.store.state.settings.httpsFirst);
      items.push({
        label: res.kind === 'search' ? `Search DuckDuckGo for \u201c${q}\u201d` : `Open ${res.url}`,
        sub: res.kind === 'search' ? 'DuckDuckGo' : res.kind === 'internal' ? 'Quadton page' : 'Address',
        icon: res.kind === 'search' ? 'search' : res.kind === 'internal' ? 'shield' : 'globe',
        group: 'Go',
        run: () => this.navigate(res.url),
      });
    }
    for (const t of this.tabs) {
      if (items.length >= 14) break;
      const title = t.view.status.title || t.entries[t.index].title || 'New tab';
      if (ql && !title.toLowerCase().includes(ql) && !t.view.status.url.toLowerCase().includes(ql)) continue;
      items.push({
        label: title,
        sub: t.isPrivate ? 'Private tab' : 'Switch to tab',
        icon: t.isPrivate ? 'private' : 'globe',
        group: 'Tabs',
        run: () => this.setActive(t.id),
      });
    }
    const seen = new Set(items.map((i) => i.sub));
    for (const hm of this.store.state.history) {
      if (items.length >= 20) break;
      if (!ql) break;
      if (seen.has(prettyUrl(hm.url))) continue;
      if (hm.title.toLowerCase().includes(ql) || hm.url.toLowerCase().includes(ql)) {
        items.push({ label: hm.title || hm.url, sub: prettyUrl(hm.url), icon: 'clock', group: 'History', run: () => this.navigate(hm.url) });
        seen.add(prettyUrl(hm.url));
      }
    }
    for (const c of this.baseCommands()) {
      if (items.length >= 28) break;
      if (!ql || c.label.toLowerCase().includes(ql)) items.push(c);
    }
    for (const entry of this.extensionHost.commands()) {
      if (items.length >= 32) break;
      if (!ql || entry.title.toLowerCase().includes(ql) || entry.extensionName.toLowerCase().includes(ql)) {
        items.push({
          label: entry.title,
          sub: `${entry.extensionName} extension`,
          icon: extensionIcon(entry.icon),
          group: 'Extensions',
          run: () => this.extensionHost.runCommand(entry.extensionId, entry.commandId),
        });
      }
    }
    return items.slice(0, 28);
  }

  private paletteReturnFocus: HTMLElement | null = null;

  openPalette(): void {
    this.closePopovers();
    this.paletteReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.paletteOpen = true;
    this.paletteBackdrop.hidden = false;
    this.paletteInput.value = '';
    this.paletteIndex = 0;
    this.renderPalette();
    this.paletteInput.focus();
  }

  closePalette(): void {
    this.paletteOpen = false;
    this.paletteBackdrop.hidden = true;
    this.paletteInput.blur();
    const back = this.paletteReturnFocus;
    this.paletteReturnFocus = null;
    if (back && document.contains(back)) {
      try {
        back.focus({ preventScroll: true });
      } catch {
        // ignore
      }
    }
  }

  private renderPalette(): void {
    const items = this.buildPalette(this.paletteInput.value);
    this.paletteItems = items;
    if (this.paletteIndex >= items.length) this.paletteIndex = 0;
    if (this.paletteIndex < 0) this.paletteIndex = 0;
    clear(this.paletteList);
    if (!items.length) {
      this.paletteList.appendChild(h('div', { class: 'palette-empty', text: 'No matching commands. Type an address or a search.' }));
      return;
    }
    let lastGroup = '';
    items.forEach((item, i) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        this.paletteList.appendChild(h('div', { class: 'palette-group', text: item.group }));
      }
      const row = h('div', {
        class: `palette-item${i === this.paletteIndex ? ' active' : ''}`,
        role: 'option',
        'aria-selected': i === this.paletteIndex ? 'true' : 'false',
        onMousedown: (e: MouseEvent) => {
          e.preventDefault();
          this.runPaletteItem(i);
        },
        onMousemove: () => {
          if (this.paletteIndex !== i) {
            this.paletteIndex = i;
            this.highlightPalette();
          }
        },
      },
        h('span', { class: 'palette-icon', html: svgIcon(item.icon ?? 'chevron-down', 16) }),
        h('span', { class: 'palette-text' },
          h('span', { class: 'palette-label', text: item.label }),
          item.sub ? h('span', { class: 'palette-sub', text: item.sub }) : null,
        ),
        i === this.paletteIndex ? h('kbd', { text: 'Enter' }) : null,
      );
      this.paletteList.appendChild(row);
    });
  }

  private highlightPalette(): void {
    const rows = this.paletteList.querySelectorAll('.palette-item');
    rows.forEach((row, i) => {
      row.classList.toggle('active', i === this.paletteIndex);
      row.setAttribute('aria-selected', i === this.paletteIndex ? 'true' : 'false');
    });
    const active = this.paletteList.querySelector('.palette-item.active');
    if (active && typeof active.scrollIntoView === 'function') {
      try {
        active.scrollIntoView({ block: 'nearest' });
      } catch {
        // ignore
      }
    }
  }

  private runPaletteItem(i: number): void {
    const item = this.paletteItems[i];
    if (!item) return;
    this.closePalette();
    item.run();
  }

  private onPaletteKey(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!this.paletteItems.length) return;
      this.paletteIndex = (this.paletteIndex + 1) % this.paletteItems.length;
      this.highlightPalette();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!this.paletteItems.length) return;
      this.paletteIndex = (this.paletteIndex - 1 + this.paletteItems.length) % this.paletteItems.length;
      this.highlightPalette();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.runPaletteItem(this.paletteIndex);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.closePalette();
    } else if (e.key === 'Tab') {
      // Keep keyboard focus inside the modal palette.
      e.preventDefault();
      this.paletteInput.focus();
    }
  }

  // -------------------------------------------------------------------------
  // Actions from engine-rendered pages
  // -------------------------------------------------------------------------

  private refreshInternalActive(): void {
    const v = this.activeView();
    if (v.status.kind === 'internal' || v.status.kind === 'error') v.refreshTheme();
  }

  async handleAction(action: string): Promise<void> {
    const parts = action.split(':');
    const kind = parts[0];
    const arg = parts.slice(1).join(':');
    switch (kind) {
      case 'toggle': {
        const key = arg as 'blockAds' | 'httpsFirst' | 'privateByDefault' | 'lazyImages';
        if (['blockAds', 'httpsFirst', 'privateByDefault', 'lazyImages'].includes(key)) {
          this.store.toggleSetting(key);
          this.refreshInternalActive();
          this.updateChrome();
        }
        break;
      }
      case 'theme': {
        const mode = arg as 'light' | 'dark' | 'system';
        if (mode === 'light' || mode === 'dark' || mode === 'system') {
          this.store.setTheme(mode);
          this.applyTheme();
          if (!this.menuPop.hidden) this.openMenu();
          else if (!this.shieldPop.hidden) this.openShield();
        }
        break;
      }
      case 'nav':
        if (arg) this.navigate(arg);
        break;
      case 'reload':
        this.reload();
        break;
      case 'home':
        this.newTab(internalUrl('newtab'), { isPrivate: this.isPrivate(), activate: true });
        break;
      case 'history':
        if (arg === 'clear') {
          this.store.clearHistory();
          this.toast('History cleared');
          this.refreshInternalActive();
        } else if (arg.startsWith('remove:')) {
          this.store.removeHistory(arg.slice(7));
          this.refreshInternalActive();
        }
        break;
      case 'bookmarks':
        if (arg === 'clear') {
          this.store.state.bookmarks = [];
          this.store.commit(true);
          this.toast('Bookmarks removed');
          this.refreshInternalActive();
        } else if (arg.startsWith('remove:')) {
          this.store.removeBookmark(arg.slice(7));
          this.refreshInternalActive();
        }
        this.updateChrome();
        break;
      case 'downloads':
        if (arg === 'clear') {
          this.store.clearDownloads();
          this.toast('Downloads list cleared');
          this.refreshInternalActive();
        } else if (arg.startsWith('remove:')) {
          this.store.removeDownload(arg.slice(7));
          this.refreshInternalActive();
        }
        break;
      case 'privacy':
        if (arg === 'reset') {
          this.store.resetCounters();
          this.toast('Privacy statistics reset');
          this.refreshInternalActive();
          this.updateChrome();
        }
        break;
      case 'settings':
        if (arg === 'reset') {
          this.store.state.settings = { ...DEFAULT_SETTINGS };
          this.store.commit(true);
          this.applyTheme();
          this.refreshInternalActive();
          this.toast('Settings restored to defaults');
        }
        break;
      case 'site': {
        if (arg) {
          const origin = decodeURIComponent(arg);
          const removed = this.store.clearSiteData(origin);
          this.toast(`Cleared data for ${origin.replace(/^https?:\/\//, '')} (${removed} item${removed === 1 ? '' : 's'})`);
          this.refreshInternalActive();
          this.updateChrome();
        }
        break;
      }
      case 'sites':
        if (arg === 'clear-all') {
          this.store.clearAllSiteData();
          this.toast('All site data cleared');
          this.refreshInternalActive();
          this.updateChrome();
        }
        break;
      case 'blocklist':
        if (arg === 'update') await this.updateBlocklist();
        else if (arg === 'reset') {
          this.store.resetBlocklist();
          this.toast('Blocklist reset to the bundled list');
          this.refreshInternalActive();
        }
        break;
      default:
        break;
    }
    if (this.findOpen) this.updateFindCount();
  }

  private async updateBlocklist(): Promise<void> {
    this.toast('Updating the blocklist...');
    for (const source of REMOTE_BLOCKLIST_URLS) {
      try {
        const res = await proxyFetch(source);
        const text = await res.text();
        const domains = parseBlocklist(text);
        if (domains.length < 50) continue;
        this.store.setBlocklistExtra(domains.slice(0, MAX_CUSTOM_BLOCKLIST), source);
        this.toast(`Blocklist updated: ${this.store.compiledBlocklist().size.toLocaleString()} domains blocked`);
        this.refreshInternalActive();
        this.updateChrome();
        return;
      } catch {
        // try the next source
      }
    }
    this.toast('Could not update the blocklist. Check your connection and try again.');
  }

  // -------------------------------------------------------------------------
  // Commands and keys
  // -------------------------------------------------------------------------

  private command(cmd: string): void {
    switch (cmd) {
      case 'new-tab':
        this.newTab(internalUrl('newtab'), { isPrivate: false, activate: true });
        break;
      case 'new-private-tab':
        this.newTab(internalUrl('newtab'), { isPrivate: true, activate: true });
        break;
      case 'back':
        this.back();
        break;
      case 'forward':
        this.forward();
        break;
      case 'reload':
        this.reload();
        break;
      case 'stop':
        this.activeView().stop();
        break;
      case 'home':
        this.newTab(internalUrl('newtab'), { isPrivate: this.isPrivate(), activate: true });
        break;
      case 'palette':
        this.openPalette();
        break;
      case 'tabs':
        if (this.tabsPop.hidden) this.openTabSwitcher();
        else this.tabsPop.hidden = true;
        break;
      case 'shield':
        if (this.shieldPop.hidden) this.openShield();
        else this.shieldPop.hidden = true;
        break;
      case 'menu':
        if (this.menuPop.hidden) this.openMenu();
        else this.menuPop.hidden = true;
        break;
      case 'reader':
        this.toggleReader();
        break;
      case 'bookmark':
        this.toggleBookmark();
        break;
      case 'downloads':
        this.navigate('quadton://downloads');
        break;
      case 'find-next':
        this.activeView().findStep(1);
        this.updateFindCount();
        break;
      case 'find-prev':
        this.activeView().findStep(-1);
        this.updateFindCount();
        break;
      case 'find-close':
        this.closeFind();
        break;
      case 'zoom-in':
        this.activeView().zoomIn();
        this.updateChrome();
        break;
      case 'zoom-out':
        this.activeView().zoomOut();
        this.updateChrome();
        break;
      case 'zoom-reset':
        this.activeView().zoomReset();
        this.updateChrome();
        break;
      default:
        break;
    }
  }

  private toggleBookmark(): void {
    const v = this.activeView();
    const s = v.status;
    if (s.kind === 'newtab' || !s.url) return;
    if (this.store.isBookmarked(s.url)) {
      this.store.removeBookmarkByUrl(s.url);
      this.toast('Bookmark removed');
    } else {
      this.store.addBookmark(s.url, s.title || s.url);
      this.toast('Bookmark added');
    }
    this.updateChrome();
    this.refreshInternalActive();
  }

  private toggleReader(): void {
    const v = this.activeView();
    if (!v.status.canReader) {
      this.toast('Reader mode is not available on this page');
      return;
    }
    const ok = v.setReader(!v.status.reader);
    if (ok) {
      this.toast(v.status.reader ? 'Reader mode on' : 'Reader mode off');
      this.updateChrome();
    } else {
      this.toast('Reader mode could not find an article on this page');
    }
  }

  private showLanding(): void {
    clear(this.landing);
    const start = (): void => {
      this.store.markOnboarded();
      this.landing.hidden = true;
      const nt = this.activeTab()?.newtabPane.querySelector('input');
      if (nt instanceof HTMLInputElement) nt.focus();
    };
    const landingContent = h('div', { class: 'landing-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Welcome to Quadton Browser' },
      h('div', { class: 'landing-banner-wrap' },
        h('img', { class: 'landing-icon', src: '/brand/icon.svg', alt: '', width: 40, height: 40 }),
        h('img', { class: 'landing-banner', src: this.currentTheme === 'dark' ? '/brand/banner-dark.svg' : '/brand/banner-light.svg', alt: 'Quadton Browser' }),
      ),
      h('h1', { class: 'landing-title', text: 'A calm browser with its own engine' }),
      h('p', { class: 'landing-text', text: 'Quadton Browser renders pages with the Quadton engine on a canvas. No iframes, no scripts from strangers, no telemetry, and no cookies stored on your device.' }),
      h('div', { class: 'landing-points' },
        h('div', { class: 'landing-point' }, h('span', { class: 'landing-point-icon', html: svgIcon('shield', 18) }), h('div', {}, h('b', { text: 'Blocked before it leaves' }), h('span', { text: 'Ads, trackers and analytics domains are stopped locally. The fetch proxy strips cookies and sends DNT and GPC.' }))),
        h('div', { class: 'landing-point' }, h('span', { class: 'landing-point-icon', html: svgIcon('grid', 18) }), h('div', {}, h('b', { text: 'Our own rendering engine' }), h('span', { text: 'HTML, CSS, layout and paint are handled by TypeScript code you can read. JavaScript in pages is off in v1 alpha.' }))),
        h('div', { class: 'landing-point' }, h('span', { class: 'landing-point-icon', html: svgIcon('private', 18) }), h('div', {}, h('b', { text: 'Private tabs store nothing' }), h('span', { text: 'Nothing from a private tab is saved to history, counters or site data.' }))),
      ),
      h('div', { class: 'landing-actions' },
        h('button', { class: 'btn primary', type: 'button', onClick: start }, 'Start browsing'),
        h('button', { class: 'btn', type: 'button', onClick: () => { start(); this.navigate('quadton://gallery'); } }, 'Open the gallery'),
        h('button', { class: 'btn', type: 'button', onClick: () => { start(); this.navigate('quadton://settings'); } }, 'Settings'),
      ),
      h('p', { class: 'landing-foot', text: `Quadton Browser alpha \u00b7 Open source under the MIT licence \u00b7 ${prettyUrl('https://github.com/quadton/quadton-browser')}` }),
    );
    this.landing.appendChild(landingContent);
    this.landing.hidden = false;
  }

  private toast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.hidden = false;
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.hidden = true;
      this.toastTimer = null;
    }, 2600);
  }

  private onKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;

    if (key === 'Escape') {
      if (this.paletteOpen) {
        e.preventDefault();
        this.closePalette();
        return;
      }
      if (!this.suggestionsEl.hidden) {
        e.preventDefault();
        this.hideSuggestions();
        this.omniInput.blur();
        return;
      }
      if (!this.shieldPop.hidden || !this.menuPop.hidden || !this.tabsPop.hidden) {
        e.preventDefault();
        this.closePopovers();
        return;
      }
      if (!this.landing.hidden) {
        e.preventDefault();
        this.store.markOnboarded();
        this.landing.hidden = true;
        return;
      }
      if (this.findOpen) {
        e.preventDefault();
        this.closeFind();
        return;
      }
      if (!typing && this.activeTab()?.view.status.loading) {
        e.preventDefault();
        this.activeView().stop();
        return;
      }
      if (typing && target === this.findInput) {
        this.closeFind();
      }
      return;
    }

    if (mod && !e.altKey && key.toLowerCase() === 'k') {
      e.preventDefault();
      if (this.paletteOpen) this.closePalette();
      else this.openPalette();
      return;
    }
    if (mod && key.toLowerCase() === 'l') {
      e.preventDefault();
      this.focusOmnibox();
      return;
    }
    if (mod && key.toLowerCase() === 't') {
      e.preventDefault();
      if (e.shiftKey) this.newTab(internalUrl('newtab'), { isPrivate: true, activate: true });
      else this.newTab(internalUrl('newtab'), { isPrivate: false, activate: true });
      return;
    }
    if (mod && key.toLowerCase() === 'w') {
      e.preventDefault();
      this.closeTab(this.activeId);
      return;
    }
    if (mod && key.toLowerCase() === 'r') {
      e.preventDefault();
      this.reload();
      return;
    }
    if (key === 'F5') {
      e.preventDefault();
      this.reload();
      return;
    }
    if (mod && key.toLowerCase() === 'f') {
      e.preventDefault();
      this.openFind();
      return;
    }
    if (mod && key.toLowerCase() === 'b') {
      e.preventDefault();
      this.toggleBookmark();
      return;
    }
    if (mod && key.toLowerCase() === 'h' && !e.shiftKey) {
      e.preventDefault();
      this.navigate('quadton://history');
      return;
    }
    if (mod && key.toLowerCase() === 'j') {
      e.preventDefault();
      this.navigate('quadton://downloads');
      return;
    }
    if (mod && (key === '=' || key === '+')) {
      e.preventDefault();
      this.command('zoom-in');
      return;
    }
    if (mod && key === '-') {
      e.preventDefault();
      this.command('zoom-out');
      return;
    }
    if (mod && key === '0') {
      e.preventDefault();
      this.command('zoom-reset');
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && /^[1-9]$/.test(key)) {
      const idx = Number(key) - 1;
      if (this.tabs[idx]) {
        e.preventDefault();
        this.setActive(this.tabs[idx].id);
      }
      return;
    }
    if (e.ctrlKey && key === 'Tab') {
      e.preventDefault();
      this.cycleTab(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.altKey && key === 'ArrowLeft') {
      e.preventDefault();
      this.back();
      return;
    }
    if (e.altKey && key === 'ArrowRight') {
      e.preventDefault();
      this.forward();
      return;
    }
    if (typing) return;

    const v = this.activeView();
    const scrolling = v.status.kind !== 'newtab' && v.status.kind !== 'bench';
    if (key === '?' && !mod) {
      e.preventDefault();
      this.navigate('quadton://shortcuts');
    } else if (key === 'PageDown' && scrolling) {
      e.preventDefault();
      v.pageDown();
    } else if (key === 'PageUp' && scrolling) {
      e.preventDefault();
      v.pageUp();
    } else if (key === ' ' && scrolling) {
      e.preventDefault();
      if (e.shiftKey) v.pageUp();
      else v.pageDown();
    } else if (key === 'Home' && scrolling) {
      e.preventDefault();
      v.scrollTop();
    } else if (key === 'End' && scrolling) {
      e.preventDefault();
      v.scrollBottom();
    } else if (key === 'ArrowDown' && scrolling) {
      e.preventDefault();
      v.scrollBy(48);
    } else if (key === 'ArrowUp' && scrolling) {
      e.preventDefault();
      v.scrollBy(-48);
    }
  }
}

