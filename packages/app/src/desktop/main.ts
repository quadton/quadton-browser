// Quadton desktop shell UI. This file owns tabs, chrome, panels, themes and
// input handling only. All rendering, networking and storage run in Rust via
// the typed bridge in bridge.ts.

import './desktop.css';
import { bridge, hasDesktopRuntime } from './bridge';
import { icons } from './icons';
import {
  defaultSettings,
  errorCardHtml,
  panelBodyHtml,
  panelListHtml,
  shellHtml,
  type PanelKind,
  type PanelSnapshot,
} from './templates';
import type {
  AppInfo,
  BookmarkEntry,
  LinkRectInfo,
  PageInfo,
  SettingsPatch,
  ThemeMode,
} from './types';
import { escapeHtml, hostOf, internalPath, isHttpUrl, normalizeInput } from '../lib/url';
import { ExtensionHost, type ExtensionWorkerLike } from '../extensions/extension-host';
import { SAMPLE_EXTENSION_MANIFEST } from '../extensions/sample/manifest';

const NEW_TAB_URL = 'quadton://newtab';

interface Tab {
  id: string;
  title: string;
  url: string;
  privateTab: boolean;
  entries: string[];
  entryIndex: number;
  loading: boolean;
  error: string | null;
  page: PageInfo | null;
  textChain: Promise<void>;
  scrollY: number;
  findOpen: boolean;
  findQuery: string;
  findCount: number;
  findIndex: number | null;
  findToken: number;
  loadToken: number;
  scrollBusy: boolean;
  scrollDirty: boolean;
}

const state = {
  tabs: [] as Tab[],
  activeId: '',
  nextTabId: 1,
  settings: defaultSettings(),
  bookmarksByUrl: new Map<string, BookmarkEntry>(),
  panel: null as PanelSnapshot | null,
  appInfo: null as AppInfo | null,
  runtime: false,
};

const root = document.getElementById('desktop-app');
if (!root) throw new Error('Missing #desktop-app');
root.innerHTML = shellHtml();

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

const tabsEl = byId<HTMLDivElement>('dt-tabs');
const urlForm = byId<HTMLFormElement>('dt-url-form');
const urlInput = byId<HTMLInputElement>('dt-url-input');
const siteIcon = byId<HTMLSpanElement>('dt-site-icon');
const bookmarkBtn = byId<HTMLButtonElement>('dt-bookmark-btn');
const backBtn = byId<HTMLButtonElement>('dt-back');
const forwardBtn = byId<HTMLButtonElement>('dt-forward');
const progressEl = byId<HTMLDivElement>('dt-progress');
const viewportWrapEl = byId<HTMLElement>('dt-viewport-wrap');
const canvas = byId<HTMLCanvasElement>('dt-canvas');
function requireCanvasContext(): CanvasRenderingContext2D {
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Canvas 2D is not available.');
  return context;
}
const ctx: CanvasRenderingContext2D = requireCanvasContext();
const startEl = byId<HTMLDivElement>('dt-start');
const loadingEl = byId<HTMLDivElement>('dt-loading');
const errorEl = byId<HTMLDivElement>('dt-error');
const previewBannerEl = byId<HTMLDivElement>('dt-preview-banner');
const privateBannerEl = byId<HTMLDivElement>('dt-private-banner');
const scriptNoteEl = byId<HTMLDivElement>('dt-script-note');
const extCommandsEl = byId<HTMLDivElement>('dt-ext-commands');
const findBarEl = byId<HTMLDivElement>('dt-findbar');
const findInput = byId<HTMLInputElement>('dt-find-input');
const findCountEl = byId<HTMLSpanElement>('dt-find-count');
const panelEl = byId<HTMLElement>('dt-panel');
const panelTitleEl = byId<HTMLHeadingElement>('dt-panel-title');
const panelEyebrowEl = byId<HTMLParagraphElement>('dt-panel-eyebrow');
const panelBodyEl = byId<HTMLDivElement>('dt-panel-body');
const toastEl = byId<HTMLDivElement>('dt-toast');
const statusLeftEl = byId<HTMLSpanElement>('dt-status-left');
const statusRightEl = byId<HTMLSpanElement>('dt-status-right');

const startForm = startEl.querySelector<HTMLFormElement>('#dt-start-form');
const startInput = startEl.querySelector<HTMLInputElement>('#dt-start-input');
if (!startForm || !startInput) throw new Error('Missing start page form');

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function activeTab(): Tab {
  const tab = state.tabs.find((candidate) => candidate.id === state.activeId);
  if (!tab) throw new Error('No active tab.');
  return tab;
}

function makeTab(privateTab: boolean): Tab {
  return {
    id: `tab-${state.nextTabId++}`,
    title: privateTab ? 'New Private Tab' : 'New Tab',
    url: NEW_TAB_URL,
    privateTab,
    entries: [NEW_TAB_URL],
    entryIndex: 0,
    loading: false,
    error: null,
    page: null,
    textChain: Promise.resolve(),
    scrollY: 0,
    findOpen: false,
    findQuery: '',
    findCount: 0,
    findIndex: null,
    findToken: 0,
    loadToken: 0,
    scrollBusy: false,
    scrollDirty: false,
  };
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return 'The request failed.';
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

function applyTheme(): void {
  const mode = state.settings.theme;
  const dark = mode === 'dark' || (mode === 'system' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#141416' : '#F5F5F7');
}

function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.remove('show');
    toastTimer = 0;
  }, 2300);
}

function viewportPixels(): { width: number; height: number } {
  const rect = viewportWrapEl.getBoundingClientRect();
  const cssWidth = Math.max(320, Math.floor(rect.width || 900));
  const cssHeight = Math.max(220, Math.floor(rect.height || 560));
  const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
  return {
    width: Math.max(1, Math.round(cssWidth * dpr)),
    height: Math.max(1, Math.round(cssHeight * dpr)),
  };
}

function syncAddressBar(force = false): void {
  const tab = activeTab();
  if (!force && document.activeElement === urlInput) return;
  const value = tab.url === NEW_TAB_URL ? '' : tab.url;
  if (urlInput.value !== value) urlInput.value = value;
  urlInput.placeholder = tab.privateTab ? 'Search privately or enter address' : 'Search or enter address';
}

function renderTabs(): void {
  tabsEl.innerHTML = state.tabs
    .map((tab) => {
      const active = tab.id === state.activeId;
      let icon = icons.globe;
      if (tab.loading) icon = '<span class="dt-tab-spinner"></span>';
      else if (tab.privateTab) icon = icons.mask;
      else if (tab.url === NEW_TAB_URL) icon = icons.shield;
      else if (tab.url.startsWith('https:')) icon = icons.lock;
      return `<div class="dt-tab${active ? ' active' : ''}${tab.privateTab ? ' private' : ''}" role="tab" aria-selected="${active}" tabindex="${active ? '0' : '-1'}" data-tab-id="${tab.id}" title="${escapeAttr(tab.title)}">
        <span class="dt-tab-icon">${icon}</span>
        <span class="dt-tab-title">${escapeHtml(tab.title)}</span>
        <button type="button" class="dt-tab-close" data-close-tab="${tab.id}" aria-label="Close tab" title="Close tab">${icons.close}</button>
      </div>`;
    })
    .join('');
}

function renderToolbar(): void {
  const tab = activeTab();
  backBtn.disabled = tab.entryIndex <= 0;
  forwardBtn.disabled = tab.entryIndex >= tab.entries.length - 1;
  const bookmarked = state.bookmarksByUrl.has(tab.url);
  bookmarkBtn.innerHTML = bookmarked ? icons.starFilled : icons.star;
  bookmarkBtn.classList.toggle('active', bookmarked);
  bookmarkBtn.disabled = tab.privateTab || !tab.page || !isHttpUrl(tab.url);
  bookmarkBtn.title = tab.privateTab
    ? 'Bookmarks are off in private tabs'
    : bookmarked
      ? 'Remove bookmark (Ctrl+D)'
      : 'Bookmark (Ctrl+D)';
  urlForm.classList.toggle('private-mode', tab.privateTab);
  siteIcon.innerHTML = tab.url === NEW_TAB_URL ? icons.shield : tab.url.startsWith('https:') ? icons.lock : icons.globe;
  progressEl.hidden = !tab.loading;
  syncAddressBar();
}

function renderViewport(): void {
  const tab = activeTab();
  const showStart = tab.url === NEW_TAB_URL && !tab.page && !tab.error && !tab.loading;
  const showCanvas = !!tab.page && !tab.loading && !tab.error;
  startEl.hidden = !showStart;
  canvas.hidden = !showCanvas;
  loadingEl.hidden = !tab.loading;
  if (tab.error) {
    errorEl.hidden = false;
    errorEl.innerHTML = errorCardHtml(tab.error, tab.url, isHttpUrl(tab.url));
  } else {
    errorEl.hidden = true;
    errorEl.innerHTML = '';
  }
  previewBannerEl.hidden = state.runtime;
  privateBannerEl.hidden = !tab.privateTab;
}

function renderStatus(): void {
  const tab = activeTab();
  let left = 'New tab';
  if (tab.loading) left = 'Loading page…';
  else if (tab.error) left = 'Page unavailable';
  else if (tab.page) left = tab.privateTab ? `Private · ${tab.title}` : tab.title;
  else if (tab.privateTab) left = 'Private tab';
  statusLeftEl.textContent = left;
  if (tab.page) {
    const page = tab.page;
    statusRightEl.textContent = `${page.width} × ${page.height} px · page ${Math.round(page.contentHeight)} px tall · ${page.commandCount} commands · ${page.elapsedMs.toFixed(1)} ms · Rust native · QuickJS scripts`;
  } else {
    statusRightEl.textContent = state.runtime ? 'Rust engine · privacy layer · SQLite' : 'Tauri desktop preview · backend not connected';
  }
  document.title = tab.page ? `${tab.title} — Quadton Browser` : 'Quadton Browser';
}

function renderScriptNotice(): void {
  const tab = activeTab();
  const page = tab.page;
  let notice = '';
  if (page) {
    const errors = page.scriptErrors ?? [];
    if (page.scriptStopped) notice = `Script stopped: ${page.scriptStopped}`;
    else if (errors.length > 0) notice = `Script notice: ${errors[errors.length - 1]}`;
    else if (page.inputFocused) notice = 'Page input focused. Type on the keyboard to send input events.';
  }
  scriptNoteEl.hidden = notice.length === 0;
  scriptNoteEl.textContent = notice;
}

function renderFindBar(): void {
  const tab = activeTab();
  if (!tab.findOpen) {
    findBarEl.hidden = true;
    return;
  }
  findBarEl.hidden = false;
  if (document.activeElement !== findInput && findInput.value !== tab.findQuery) {
    findInput.value = tab.findQuery;
  }
  if (!tab.findQuery.trim()) findCountEl.textContent = '';
  else if (!tab.page) findCountEl.textContent = 'No page';
  else if (tab.findCount === 0) findCountEl.textContent = 'No matches';
  else findCountEl.textContent = `${(tab.findIndex ?? 0) + 1} of ${tab.findCount}`;
}

function renderChrome(): void {
  renderTabs();
  renderToolbar();
  renderExtensionCommands();
  renderViewport();
  renderFindBar();
  renderStatus();
  renderScriptNotice();
}

let extensionHost: ExtensionHost | null = null;
let lastExtensionCss: string | null = null;
const extensionStorage = new Map<string, unknown>();

function renderExtensionCommands(): void {
  extCommandsEl.innerHTML = '';
  if (!extensionHost) {
    extCommandsEl.hidden = true;
    return;
  }
  const entries = extensionHost.commands();
  for (const entry of entries) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `dt-icon-btn dt-ext-command-btn${entry.active ? ' on' : ''}`;
    btn.dataset.extensionId = entry.extensionId;
    btn.dataset.commandId = entry.commandId;
    btn.setAttribute('aria-pressed', entry.active ? 'true' : 'false');
    btn.setAttribute('aria-label', `${entry.title} (${entry.extensionName})`);
    btn.title = `${entry.title} · ${entry.extensionName}`;
    btn.disabled = !entry.ready;
    btn.innerHTML = icons.sun;
    btn.addEventListener('click', () => extensionHost?.runCommand(entry.extensionId, entry.commandId));
    extCommandsEl.appendChild(btn);
  }
  extCommandsEl.hidden = entries.length === 0;
}

function applyExtensionState(): void {
  renderExtensionCommands();
  if (!extensionHost) return;
  const css = extensionHost.injectedCss();
  if (css === lastExtensionCss) return;
  lastExtensionCss = css;
  if (!state.runtime) return;
  const tab = activeTab();
  const pageRef = tab.page;
  const token = tab.loadToken;
  void bridge
    .setExtensionCss(css)
    .then((infos) => {
      if (state.activeId !== tab.id || tab.page !== pageRef || tab.loadToken !== token) return;
      const info = infos.find((candidate) => candidate.tabId === tab.id);
      if (info && info.renderCount !== pageRef?.renderCount) {
        tab.page = info;
        renderStatus();
        void paintTabFrame(tab);
      }
    })
    .catch((err) => showToast(errorMessage(err)));
}

function initExtensions(): void {
  extensionHost = new ExtensionHost({
    createWorker: () =>
      new Worker(new URL('../extensions/extension-worker.ts', import.meta.url), { type: 'module' }) as unknown as ExtensionWorkerLike,
    storage: {
      read: (extensionId, key) => extensionStorage.get(`${extensionId}:${key}`),
      write: (extensionId, key, value) => {
        extensionStorage.set(`${extensionId}:${key}`, value);
        return true;
      },
    },
    fetchPublic: async (url) => {
      const result = await bridge.extensionFetch(url);
      return {
        status: result.status,
        headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? result.contentType : null) },
        text: async () => result.body,
      } as unknown as Response;
    },
    getActiveTab: () => {
      const tab = activeTab();
      if (!tab.page) return null;
      return { url: tab.page.url, title: tab.page.title, isPrivate: tab.privateTab };
    },
    onChanged: () => applyExtensionState(),
    onNotice: (message) => showToast(message),
  });
  void extensionHost.loadAll([{ manifest: SAMPLE_EXTENSION_MANIFEST, moduleKey: 'sample.reading-tint' }]);
}

function renderPanel(): void {
  const panel = state.panel;
  if (!panel) {
    panelEl.hidden = true;
    panelBodyEl.innerHTML = '';
    return;
  }
  panelEl.hidden = false;
  panelTitleEl.textContent = panel.kind === 'history' ? 'History' : panel.kind === 'bookmarks' ? 'Bookmarks' : 'Settings';
  panelEyebrowEl.textContent = panel.kind === 'settings' ? 'Quadton · preferences' : 'Quadton · local SQLite';
  panelBodyEl.innerHTML = panelBodyHtml(panel);
}

function refreshPanelList(): void {
  const panel = state.panel;
  if (!panel || panel.kind === 'settings') return;
  const list = document.getElementById('dt-panel-list');
  if (list) list.innerHTML = panelListHtml(panel);
}

let toastTimer = 0;
let pumpTimer = 0;
let pumpBusy = false;
let findDebounce = 0;
let scrollRaf = 0;
let scrollTarget: Tab | null = null;
let resizeTimer = 0;

async function paintTabFrame(tab: Tab): Promise<void> {
  if (!state.runtime) return;
  const page = tab.page;
  if (!page) return;
  try {
    const bytes = await bridge.getFrame(tab.id);
    if (state.activeId !== tab.id || tab.page !== page) return;
    if (bytes.length !== page.width * page.height * 4) return;
    if (canvas.width !== page.width) canvas.width = page.width;
    if (canvas.height !== page.height) canvas.height = page.height;
    const image = ctx.createImageData(page.width, page.height);
    image.data.set(bytes);
    ctx.putImageData(image, 0, 0);
  } catch (err) {
    if (state.activeId === tab.id) showToast(errorMessage(err));
  }
}

function applyPageUpdate(tab: Tab, info: PageInfo, previous: PageInfo | null): void {
  tab.page = info;
  tab.title = info.title || tab.title;
  if (state.activeId === tab.id) {
    renderStatus();
    renderScriptNotice();
    if (!previous || info.renderCount !== previous.renderCount) void paintTabFrame(tab);
  }
}

async function renderScroll(tab: Tab): Promise<void> {
  if (!state.runtime || !tab.page) return;
  if (tab.scrollBusy) {
    tab.scrollDirty = true;
    return;
  }
  tab.scrollBusy = true;
  const pageRef = tab.page;
  const token = tab.loadToken;
  try {
    const { width, height } = viewportPixels();
    const info = await bridge.scrollPage({ tabId: tab.id, width, height, scrollY: tab.scrollY });
    if (token !== tab.loadToken || tab.page !== pageRef) return;
    tab.page = info;
    tab.scrollY = info.scrollY;
    if (state.activeId === tab.id) {
      await paintTabFrame(tab);
      renderStatus();
    }
  } catch (err) {
    if (state.activeId === tab.id) showToast(errorMessage(err));
  } finally {
    tab.scrollBusy = false;
    if (tab.scrollDirty && tab.page) {
      tab.scrollDirty = false;
      void renderScroll(tab);
    }
  }
}

function scheduleScroll(tab: Tab): void {
  scrollTarget = tab;
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const target = scrollTarget;
    scrollTarget = null;
    if (target && state.activeId === target.id) void renderScroll(target);
  });
}

function applyScrollDelta(tab: Tab, deltaCssPx: number): void {
  if (!tab.page) return;
  const cssWidth = viewportWrapEl.clientWidth || 1;
  const scale = tab.page.width / cssWidth;
  const max = Math.max(0, tab.page.contentHeight - tab.page.height);
  const next = Math.max(0, Math.min(max, tab.scrollY + deltaCssPx * scale));
  if (next === tab.scrollY) return;
  tab.scrollY = next;
  scheduleScroll(tab);
}

function linkAtClientPoint(tab: Tab, clientX: number, clientY: number): LinkRectInfo | null {
  const page = tab.page;
  if (!page) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x = (clientX - rect.left) * (page.width / rect.width);
  const y = (clientY - rect.top) * (page.height / rect.height) + tab.scrollY;
  for (let i = page.links.length - 1; i >= 0; i -= 1) {
    const link = page.links[i];
    if (x >= link.x && x <= link.x + link.width && y >= link.y && y <= link.y + link.height) {
      return link;
    }
  }
  return null;
}

async function activateUrl(tab: Tab, url: string, push: boolean): Promise<void> {
  if (push && tab.entries[tab.entryIndex] !== url) {
    tab.entries = tab.entries.slice(0, tab.entryIndex + 1);
    tab.entries.push(url);
    tab.entryIndex = tab.entries.length - 1;
  }
  const token = ++tab.loadToken;
  const isActive = (): boolean => state.activeId === tab.id;
  if (url === NEW_TAB_URL) {
    tab.url = NEW_TAB_URL;
    tab.title = tab.privateTab ? 'New Private Tab' : 'New Tab';
    tab.page = null;
    tab.error = null;
    tab.loading = false;
    tab.scrollY = 0;
    tab.scrollDirty = false;
    tab.findOpen = false;
    tab.findQuery = '';
    tab.findCount = 0;
    tab.findIndex = null;
    tab.findToken += 1;
    if (isActive()) {
      renderChrome();
      syncAddressBar(true);
    } else {
      renderTabs();
    }
    return;
  }
  if (url.startsWith('quadton://')) {
    const path = internalPath(url);
    if (path === 'settings' || path === 'history' || path === 'bookmarks') void openPanel(path);
    if (isActive()) syncAddressBar(true);
    return;
  }
  tab.url = url;
  tab.title = hostOf(url) || 'Loading…';
  tab.loading = true;
  tab.error = null;
  tab.page = null;
  tab.scrollY = 0;
  tab.scrollDirty = false;
  tab.findOpen = false;
  tab.findQuery = '';
  tab.findCount = 0;
  tab.findIndex = null;
  tab.findToken += 1;
  if (isActive()) {
    renderChrome();
    syncAddressBar(true);
  } else {
    renderTabs();
  }
  if (!state.runtime) {
    if (token === tab.loadToken) {
      tab.loading = false;
      tab.error = 'The desktop backend is not connected. Start the app with the Quadton Tauri shell.';
      tab.title = 'Desktop backend not connected';
      if (isActive()) renderChrome();
    }
    return;
  }
  try {
    const { width, height } = viewportPixels();
    const info = await bridge.loadPage({
      tabId: tab.id,
      url,
      width,
      height,
      privateTab: tab.privateTab,
    });
    if (token !== tab.loadToken) return;
    tab.page = info;
    tab.url = info.url;
    tab.title = info.title || hostOf(info.url) || 'Page';
    tab.scrollY = info.scrollY;
    tab.loading = false;
    tab.error = null;
    if (tab.entryIndex >= 0 && tab.entryIndex < tab.entries.length) {
      tab.entries[tab.entryIndex] = info.url;
    }
    if (isActive()) {
      renderChrome();
      syncAddressBar(true);
      await paintTabFrame(tab);
      renderStatus();
    } else {
      renderTabs();
    }
  } catch (err) {
    if (token !== tab.loadToken) return;
    tab.loading = false;
    tab.error = errorMessage(err);
    tab.page = null;
    tab.title = 'Could not load page';
    if (isActive()) {
      renderChrome();
      syncAddressBar(true);
    } else {
      renderTabs();
    }
  }
}

function submitInput(raw: string): void {
  const result = normalizeInput(raw, true);
  if (result.kind === 'internal') {
    const path = internalPath(result.url);
    if (path === 'settings' || path === 'history' || path === 'bookmarks') {
      void openPanel(path);
      syncAddressBar(true);
      return;
    }
    void activateUrl(activeTab(), NEW_TAB_URL, true);
    return;
  }
  void activateUrl(activeTab(), result.url, true);
}

function goHome(): void {
  const homepage = state.settings.homepage.trim();
  if (!homepage || homepage === NEW_TAB_URL) {
    void activateUrl(activeTab(), NEW_TAB_URL, true);
    return;
  }
  submitInput(homepage);
}

function goBack(): void {
  const tab = activeTab();
  if (tab.entryIndex <= 0) return;
  tab.entryIndex -= 1;
  const url = tab.entries[tab.entryIndex] || NEW_TAB_URL;
  void activateUrl(tab, url, false);
}

function goForward(): void {
  const tab = activeTab();
  if (tab.entryIndex >= tab.entries.length - 1) return;
  tab.entryIndex += 1;
  const url = tab.entries[tab.entryIndex] || NEW_TAB_URL;
  void activateUrl(tab, url, false);
}

function reloadActive(): void {
  const tab = activeTab();
  if (tab.url === NEW_TAB_URL) {
    renderChrome();
    return;
  }
  void activateUrl(tab, tab.url, false);
}

function selectTab(tabId: string): void {
  if (!state.tabs.some((tab) => tab.id === tabId)) return;
  state.activeId = tabId;
  renderChrome();
  syncAddressBar(true);
  const tab = activeTab();
  if (tab.page && state.runtime) {
    const size = viewportPixels();
    if (tab.page.width !== size.width || tab.page.height !== size.height) void renderScroll(tab);
    else void paintTabFrame(tab);
  }
}

function createTab(privateTab: boolean): void {
  const tab = makeTab(privateTab);
  state.tabs.push(tab);
  state.activeId = tab.id;
  renderChrome();
  syncAddressBar(true);
  if (state.runtime) {
    window.setTimeout(() => {
      if (state.activeId === tab.id) urlInput.focus();
    }, 0);
  }
}

function closeTab(tabId: string): void {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return;
  const [removed] = state.tabs.splice(index, 1);
  if (state.runtime) void bridge.closeTab(removed.id).catch(() => undefined);
  if (state.tabs.length === 0) {
    const fresh = makeTab(false);
    state.tabs.push(fresh);
    state.activeId = fresh.id;
  } else if (state.activeId === tabId) {
    state.activeId = state.tabs[Math.min(index, state.tabs.length - 1)].id;
  }
  renderChrome();
  syncAddressBar(true);
  const tab = activeTab();
  if (tab.page && state.runtime) {
    const size = viewportPixels();
    if (tab.page.width !== size.width || tab.page.height !== size.height) void renderScroll(tab);
    else void paintTabFrame(tab);
  }
}

function openFind(): void {
  const tab = activeTab();
  tab.findOpen = true;
  renderFindBar();
  findInput.focus();
  findInput.select();
}

function closeFind(tab: Tab): void {
  const hadQuery = tab.findQuery.trim().length > 0;
  tab.findOpen = false;
  tab.findQuery = '';
  tab.findCount = 0;
  tab.findIndex = null;
  tab.findToken += 1;
  if (findDebounce) {
    window.clearTimeout(findDebounce);
    findDebounce = 0;
  }
  renderFindBar();
  if (hadQuery && tab.page && state.runtime) void runFind(tab, '', 0);
}

async function runFind(tab: Tab, query: string, direction: number): Promise<void> {
  if (!tab.page || !state.runtime) {
    tab.findCount = 0;
    tab.findIndex = null;
    renderFindBar();
    return;
  }
  const token = ++tab.findToken;
  const pageRef = tab.page;
  try {
    const { width, height } = viewportPixels();
    const info = await bridge.findInPage({ tabId: tab.id, query, direction, width, height });
    if (token !== tab.findToken || tab.page !== pageRef || state.activeId !== tab.id) return;
    tab.page = info;
    tab.scrollY = info.scrollY;
    tab.findQuery = query;
    tab.findCount = query.trim() ? info.findCount : 0;
    tab.findIndex = query.trim() ? info.findIndex : null;
    await paintTabFrame(tab);
    renderFindBar();
    renderStatus();
  } catch (err) {
    if (token === tab.findToken && state.activeId === tab.id) showToast(errorMessage(err));
  }
}

function stepFind(direction: number): void {
  const tab = activeTab();
  if (!tab.findOpen) return;
  const query = findInput.value;
  if (!query.trim()) return;
  if (findDebounce) {
    window.clearTimeout(findDebounce);
    findDebounce = 0;
  }
  tab.findQuery = query;
  void runFind(tab, query, direction);
}

async function toggleBookmark(): Promise<void> {
  const tab = activeTab();
  if (tab.privateTab) {
    showToast('Bookmarks are off in private tabs.');
    return;
  }
  if (!tab.page || !isHttpUrl(tab.url)) {
    showToast('Open a web page to bookmark it.');
    return;
  }
  if (!state.runtime) {
    showToast('The desktop backend is not connected.');
    return;
  }
  try {
    const existing = state.bookmarksByUrl.get(tab.url);
    if (existing) {
      await bridge.bookmarkRemove(existing.id);
      state.bookmarksByUrl.delete(tab.url);
      showToast('Bookmark removed');
    } else {
      const entry = await bridge.bookmarkAdd(tab.url, tab.title);
      state.bookmarksByUrl.set(entry.url, entry);
      showToast('Bookmark added');
    }
    renderToolbar();
    if (state.panel?.kind === 'bookmarks') {
      state.panel.bookmarks = await bridge.bookmarksList('');
      refreshPanelList();
    }
  } catch (err) {
    showToast(errorMessage(err));
  }
}

async function removeBookmarkFromCache(id: number): Promise<void> {
  for (const [url, entry] of state.bookmarksByUrl) {
    if (entry.id === id) {
      state.bookmarksByUrl.delete(url);
      break;
    }
  }
  renderToolbar();
}

async function openHistory(id: number): Promise<void> {
  const panel = state.panel;
  const entry = panel?.history.find((item) => item.id === id);
  if (!entry) return;
  closePanel();
  void activateUrl(activeTab(), entry.url, true);
}

async function deleteHistory(id: number): Promise<void> {
  if (!state.runtime) {
    showToast('The desktop backend is not connected.');
    return;
  }
  try {
    await bridge.historyDelete(id);
    if (state.panel?.kind === 'history') {
      state.panel.history = state.panel.history.filter((item) => item.id !== id);
      refreshPanelList();
    }
  } catch (err) {
    showToast(errorMessage(err));
  }
}

async function clearHistory(): Promise<void> {
  if (!state.runtime) {
    showToast('The desktop backend is not connected.');
    return;
  }
  try {
    await bridge.historyClear();
    if (state.panel?.kind === 'history') {
      state.panel.history = [];
      state.panel.query = '';
      renderPanel();
    }
    showToast('History cleared');
  } catch (err) {
    showToast(errorMessage(err));
  }
}

function openBookmark(id: number): void {
  const panel = state.panel;
  const entry = panel?.bookmarks.find((item) => item.id === id);
  if (!entry) return;
  closePanel();
  void activateUrl(activeTab(), entry.url, true);
}

async function deleteBookmark(id: number): Promise<void> {
  if (!state.runtime) {
    showToast('The desktop backend is not connected.');
    return;
  }
  try {
    await bridge.bookmarkRemove(id);
    if (state.panel?.kind === 'bookmarks') {
      state.panel.bookmarks = state.panel.bookmarks.filter((item) => item.id !== id);
      refreshPanelList();
    }
    await removeBookmarkFromCache(id);
    showToast('Bookmark removed');
  } catch (err) {
    showToast(errorMessage(err));
  }
}

async function saveSettings(patch: SettingsPatch): Promise<void> {
  if (!state.runtime) {
    showToast('The desktop backend is not connected.');
    return;
  }
  try {
    const updated = await bridge.updateSettings(patch);
    state.settings = updated;
    if (state.panel?.kind === 'settings') {
      state.panel.settings = updated;
      renderPanel();
    }
    applyTheme();
    renderToolbar();
    renderStatus();
    showToast('Settings saved');
  } catch (err) {
    showToast(errorMessage(err));
  }
}

function closePanel(): void {
  state.panel = null;
  renderPanel();
}

async function openPanel(kind: PanelKind): Promise<void> {
  const panel: PanelSnapshot = {
    kind,
    query: '',
    history: [],
    bookmarks: [],
    settings: state.settings,
    info: state.appInfo,
    error: null,
  };
  state.panel = panel;
  renderPanel();
  if (!state.runtime) {
    panel.error = 'The desktop backend is not connected. Start the app with the Quadton Tauri shell.';
    renderPanel();
    return;
  }
  try {
    if (kind === 'history') {
      panel.history = await bridge.historyList('', 200);
    } else if (kind === 'bookmarks') {
      panel.bookmarks = await bridge.bookmarksList('');
    } else {
      const [settings, info] = await Promise.all([bridge.settings(), bridge.appInfo()]);
      panel.settings = settings;
      panel.info = info;
      state.settings = settings;
      state.appInfo = info;
      applyTheme();
    }
  } catch (err) {
    panel.error = errorMessage(err);
  }
  if (state.panel !== panel) return;
  renderPanel();
  if (panel.kind === 'history' || panel.kind === 'bookmarks') {
    const search = document.getElementById('dt-panel-search');
    if (search instanceof HTMLInputElement) search.focus();
  } else {
    renderToolbar();
    renderStatus();
  }
}

function handleAction(action: string, element: HTMLElement): void {
  switch (action) {
    case 'open-panel': {
      const kind = element.dataset.panel;
      if (kind === 'history' || kind === 'bookmarks' || kind === 'settings') void openPanel(kind);
      break;
    }
    case 'close-panel':
      closePanel();
      break;
    case 'new-tab':
      createTab(false);
      break;
    case 'new-private':
      createTab(true);
      break;
    case 'back':
      goBack();
      break;
    case 'forward':
      goForward();
      break;
    case 'reload':
    case 'retry':
      reloadActive();
      break;
    case 'go-home':
      goHome();
      break;
    case 'toggle-bookmark':
      void toggleBookmark();
      break;
    case 'open-find':
      openFind();
      break;
    case 'find-prev':
      stepFind(-1);
      break;
    case 'find-next':
      stepFind(1);
      break;
    case 'find-close':
      closeFind(activeTab());
      break;
    case 'history-open': {
      const id = Number(element.dataset.id);
      if (Number.isFinite(id)) void openHistory(id);
      break;
    }
    case 'history-delete': {
      const id = Number(element.dataset.id);
      if (Number.isFinite(id)) void deleteHistory(id);
      break;
    }
    case 'history-clear':
      void clearHistory();
      break;
    case 'bookmark-open': {
      const id = Number(element.dataset.id);
      if (Number.isFinite(id)) openBookmark(id);
      break;
    }
    case 'bookmark-delete': {
      const id = Number(element.dataset.id);
      if (Number.isFinite(id)) void deleteBookmark(id);
      break;
    }
    case 'set-theme': {
      const theme = element.dataset.theme as ThemeMode | undefined;
      if (theme === 'light' || theme === 'dark' || theme === 'system') void saveSettings({ theme });
      break;
    }
    case 'toggle-save-history':
      void saveSettings({ saveHistory: !state.settings.saveHistory });
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Events

tabsEl.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  const close = target.closest<HTMLElement>('[data-close-tab]');
  if (close?.dataset.closeTab) {
    event.stopPropagation();
    closeTab(close.dataset.closeTab);
    return;
  }
  const tabEl = target.closest<HTMLElement>('[data-tab-id]');
  if (tabEl?.dataset.tabId) selectTab(tabEl.dataset.tabId);
});

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  const actionEl = target.closest<HTMLElement>('[data-action]');
  if (!actionEl?.dataset.action) return;
  handleAction(actionEl.dataset.action, actionEl);
});

urlForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const value = urlInput.value;
  urlInput.blur();
  submitInput(value);
});

startForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const value = startInput.value;
  startInput.value = '';
  submitInput(value);
});

canvas.addEventListener('click', (event) => {
  const tab = activeTab();
  if (!tab.page) return;
  const link = linkAtClientPoint(tab, event.clientX, event.clientY);
  if (link) {
    void activateUrl(tab, link.href, true);
    return;
  }
  if (!state.runtime) return;
  const page = tab.page;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const x = (event.clientX - rect.left) * (page.width / rect.width);
  const y = (event.clientY - rect.top) * (page.height / rect.height) + tab.scrollY;
  const pageRef = page;
  void bridge
    .clickPage(tab.id, x, y)
    .then((info) => {
      if (tab.page !== pageRef || state.activeId !== tab.id) return;
      applyPageUpdate(tab, info, pageRef);
    })
    .catch(() => undefined);
});

canvas.addEventListener('mousemove', (event) => {
  const tab = activeTab();
  canvas.style.cursor = tab.page && linkAtClientPoint(tab, event.clientX, event.clientY) ? 'pointer' : 'default';
});

viewportWrapEl.addEventListener(
  'wheel',
  (event) => {
    const tab = activeTab();
    if (!tab.page) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.dt-findbar, .dt-panel, .dt-start')) return;
    if (event.ctrlKey) return;
    event.preventDefault();
    let dy = event.deltaY;
    if (event.deltaMode === 1) dy *= 18;
    else if (event.deltaMode === 2) dy *= viewportWrapEl.clientHeight;
    applyScrollDelta(tab, dy);
  },
  { passive: false },
);

findInput.addEventListener('input', () => {
  const tab = activeTab();
  tab.findQuery = findInput.value;
  renderFindBar();
  if (findDebounce) window.clearTimeout(findDebounce);
  const query = findInput.value;
  findDebounce = window.setTimeout(() => {
    findDebounce = 0;
    if (state.activeId === tab.id && tab.findOpen) void runFind(tab, query, 0);
  }, 170);
});

findInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    stepFind(event.shiftKey ? -1 : 1);
  }
});

panelBodyEl.addEventListener('input', (event) => {
  const target = event.target as HTMLElement | null;
  if (target?.id !== 'dt-panel-search' || !state.panel || state.panel.kind === 'settings') return;
  state.panel.query = (target as HTMLInputElement).value;
  refreshPanelList();
});

panelBodyEl.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement | null;
  if (!form || form.id !== 'dt-home-form') return;
  event.preventDefault();
  const input = document.getElementById('dt-home-input');
  const value = input instanceof HTMLInputElement ? input.value.trim() : '';
  void saveSettings({ homepage: value || NEW_TAB_URL });
});

document.addEventListener('keydown', (event) => {
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  const target = event.target as HTMLElement | null;
  const typing =
    !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

  if (mod && key === 'l') {
    event.preventDefault();
    if (state.panel) closePanel();
    urlInput.focus();
    urlInput.select();
    return;
  }
  if (mod && !event.shiftKey && key === 't') {
    event.preventDefault();
    createTab(false);
    return;
  }
  if (mod && event.shiftKey && key === 'p') {
    event.preventDefault();
    createTab(true);
    return;
  }
  if (mod && !event.shiftKey && key === 'w') {
    event.preventDefault();
    closeTab(activeTab().id);
    return;
  }
  if (mod && key === 'f') {
    event.preventDefault();
    if (state.panel) closePanel();
    openFind();
    return;
  }
  if (mod && key === 'd') {
    event.preventDefault();
    void toggleBookmark();
    return;
  }
  if (mod && key === 'h') {
    event.preventDefault();
    closePanel();
    void openPanel('history');
    return;
  }
  if (mod && event.shiftKey && key === 'o') {
    event.preventDefault();
    closePanel();
    void openPanel('bookmarks');
    return;
  }
  if (mod && key === ',') {
    event.preventDefault();
    closePanel();
    void openPanel('settings');
    return;
  }
  if ((mod && key === 'r') || event.key === 'F5') {
    event.preventDefault();
    reloadActive();
    return;
  }
  if (event.altKey && event.key === 'ArrowLeft') {
    event.preventDefault();
    goBack();
    return;
  }
  if (event.altKey && event.key === 'ArrowRight') {
    event.preventDefault();
    goForward();
    return;
  }
  if (event.key === 'Escape') {
    if (state.panel) {
      event.preventDefault();
      closePanel();
      return;
    }
    const tab = activeTab();
    if (tab.findOpen) {
      event.preventDefault();
      closeFind(tab);
    }
    return;
  }
  if (typing || state.panel) return;
  const tab = activeTab();
  if (!tab.page) return;
  if (tab.page.inputFocused && !mod && !event.altKey && event.key.length === 1) {
    event.preventDefault();
    const key = event.key;
    const token = tab.loadToken;
    tab.textChain = tab.textChain.then(async () => {
      if (token !== tab.loadToken || !state.runtime) return;
      try {
        const info = await bridge.insertText(tab.id, key);
        if (token !== tab.loadToken) return;
        const previous = tab.page;
        applyPageUpdate(tab, info, previous);
      } catch (err) {
        if (state.activeId === tab.id) showToast(errorMessage(err));
      }
    });
    return;
  }
  const pageHeight = viewportWrapEl.clientHeight || 560;
  let dy = 0;
  if (event.key === 'ArrowDown') dy = 52;
  else if (event.key === 'ArrowUp') dy = -52;
  else if (event.key === 'PageDown' || event.key === ' ') dy = pageHeight * 0.88;
  else if (event.key === 'PageUp') dy = -pageHeight * 0.88;
  else if (event.key === 'Home') dy = -tab.page.contentHeight;
  else if (event.key === 'End') dy = tab.page.contentHeight;
  if (!dy) return;
  event.preventDefault();
  applyScrollDelta(tab, dy);
});

const resizeObserver = new ResizeObserver(() => {
  if (resizeTimer) window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    resizeTimer = 0;
    const tab = activeTab();
    if (tab.page && state.runtime) void renderScroll(tab);
  }, 120);
});
resizeObserver.observe(viewportWrapEl);

darkQuery.addEventListener('change', () => {
  if (state.settings.theme === 'system') applyTheme();
});

window.addEventListener('beforeunload', () => {
  extensionHost?.shutdown();
  if (findDebounce) window.clearTimeout(findDebounce);
  if (resizeTimer) window.clearTimeout(resizeTimer);
  if (pumpTimer) window.clearInterval(pumpTimer);
  if (scrollRaf) cancelAnimationFrame(scrollRaf);
});

// ---------------------------------------------------------------------------
// Start

function pumpActiveTab(): void {
  const tab = activeTab();
  if (!state.runtime || !tab.page || tab.loading || pumpBusy) return;
  const pageRef = tab.page;
  const token = tab.loadToken;
  pumpBusy = true;
  void bridge
    .pumpPage(tab.id)
    .then((info) => {
      if (token !== tab.loadToken || tab.page !== pageRef || state.activeId !== tab.id) return;
      applyPageUpdate(tab, info, pageRef);
    })
    .catch(() => undefined)
    .finally(() => {
      pumpBusy = false;
    });
}

pumpTimer = window.setInterval(pumpActiveTab, 300);

function start(): void {
  state.runtime = hasDesktopRuntime();
  applyTheme();
  const first = makeTab(false);
  state.tabs.push(first);
  state.activeId = first.id;
  initExtensions();
  renderChrome();
  syncAddressBar(true);
  if (!state.runtime) return;
  void (async () => {
    try {
      const [settings, bookmarks, info] = await Promise.all([
        bridge.settings(),
        bridge.bookmarksList(''),
        bridge.appInfo(),
      ]);
      state.settings = settings;
      state.bookmarksByUrl = new Map(bookmarks.map((entry) => [entry.url, entry]));
      state.appInfo = info;
      applyTheme();
      renderChrome();
    } catch (err) {
      showToast(errorMessage(err));
    }
  })();
}

start();
