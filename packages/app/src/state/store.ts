// Persistent browser state: settings, bookmarks, history, downloads, privacy counters.
// Private tabs never write to this store.

import { makeId, readJson, writeJson } from '../lib/storage';
import { compileBlocklist, type CompiledBlocklist } from '../lib/blocklist';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface Settings {
  theme: ThemeMode;
  blockAds: boolean;
  httpsFirst: boolean;
  privateByDefault: boolean;
  lazyImages: boolean;
  searchEngine: 'duckduckgo';
}

export interface QuickLink {
  title: string;
  url: string;
}

export interface HistoryEntry {
  id: string;
  url: string;
  title: string;
  time: number;
  visits: number;
}

export interface Bookmark {
  id: string;
  url: string;
  title: string;
  time: number;
}

export interface DownloadEntry {
  id: string;
  url: string;
  filename: string;
  size: number;
  type: string;
  time: number;
  status: 'done' | 'failed';
}

export interface SiteCounters {
  requests: number;
  blocked: number;
  /** Blocked host names (unique, insertion order). */
  blockedHosts: string[];
}

export interface Counters {
  blocked: number;
  requests: number;
  perSite: Record<string, SiteCounters>;
}

export interface SitePermissions {
  images?: 'allow' | 'block';
}

export interface PersistedState {
  version: 1;
  onboarded: boolean;
  settings: Settings;
  quickLinks: QuickLink[];
  bookmarks: Bookmark[];
  history: HistoryEntry[];
  downloads: DownloadEntry[];
  counters: Counters;
  zoom: Record<string, number>;
  permissions: Record<string, SitePermissions>;
  blocklistExtra: string[];
  blocklistUpdatedAt: number | null;
  blocklistSource: string | null;
}

export const STORAGE_KEY = 'quadton.browser.v1';
export const HISTORY_LIMIT = 600;
export const DOWNLOAD_LIMIT = 100;

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  blockAds: true,
  httpsFirst: true,
  privateByDefault: false,
  lazyImages: true,
  searchEngine: 'duckduckgo',
};

export const DEFAULT_QUICK_LINKS: QuickLink[] = [
  { title: 'Gallery', url: 'quadton://gallery' },
  { title: 'Privacy', url: 'quadton://privacy' },
  { title: 'Benchmarks', url: 'quadton://bench' },
  { title: 'Settings', url: 'quadton://settings' },
  { title: 'History', url: 'quadton://history' },
  { title: 'Bookmarks', url: 'quadton://bookmarks' },
];

export function defaultState(): PersistedState {
  return {
    version: 1,
    onboarded: false,
    settings: { ...DEFAULT_SETTINGS },
    quickLinks: DEFAULT_QUICK_LINKS.map((q) => ({ ...q })),
    bookmarks: [],
    history: [],
    downloads: [],
    counters: { blocked: 0, requests: 0, perSite: {} },
    zoom: {},
    permissions: {},
    blocklistExtra: [],
    blocklistUpdatedAt: null,
    blocklistSource: null,
  };
}

type Listener = () => void;

export class Store {
  state: PersistedState;
  private listeners = new Set<Listener>();
  private saveTimer: number | null = null;

  constructor() {
    this.state = this.load();
  }

  private load(): PersistedState {
    const base = defaultState();
    const raw = readJson<Partial<PersistedState> | null>(STORAGE_KEY, null);
    if (!raw || typeof raw !== 'object') return base;
    return {
      ...base,
      ...raw,
      settings: { ...base.settings, ...(raw.settings ?? {}) },
      quickLinks: Array.isArray(raw.quickLinks) && raw.quickLinks.length ? raw.quickLinks : base.quickLinks,
      bookmarks: Array.isArray(raw.bookmarks) ? raw.bookmarks : [],
      history: Array.isArray(raw.history) ? raw.history : [],
      downloads: Array.isArray(raw.downloads) ? raw.downloads : [],
      counters: {
        blocked: Number(raw.counters?.blocked) || 0,
        requests: Number(raw.counters?.requests) || 0,
        perSite: raw.counters?.perSite && typeof raw.counters.perSite === 'object' ? raw.counters.perSite : {},
      },
      zoom: raw.zoom && typeof raw.zoom === 'object' ? raw.zoom : {},
      permissions: raw.permissions && typeof raw.permissions === 'object' ? raw.permissions : {},
      blocklistExtra: Array.isArray(raw.blocklistExtra) ? raw.blocklistExtra.filter((d) => typeof d === 'string') : [],
      blocklistUpdatedAt: typeof raw.blocklistUpdatedAt === 'number' ? raw.blocklistUpdatedAt : null,
      blocklistSource: typeof raw.blocklistSource === 'string' ? raw.blocklistSource : null,
      version: 1,
    };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Save now (or debounce when `immediate` is false). */
  persist(immediate = false): void {
    if (immediate) {
      if (this.saveTimer !== null) {
        window.clearTimeout(this.saveTimer);
        this.saveTimer = null;
      }
      writeJson(STORAGE_KEY, this.state);
      return;
    }
    if (this.saveTimer !== null) return;
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      writeJson(STORAGE_KEY, this.state);
    }, 250);
  }

  emit(): void {
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch (err) {
        console.error('Store listener failed', err);
      }
    }
  }

  commit(immediate = false): void {
    this.persist(immediate);
    this.emit();
  }

  // ---- Settings -----------------------------------------------------------

  setSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
    this.state.settings[key] = value;
    this.commit(true);
  }

  toggleSetting(key: 'blockAds' | 'httpsFirst' | 'privateByDefault' | 'lazyImages'): void {
    this.setSetting(key, !this.state.settings[key]);
  }

  setTheme(theme: ThemeMode): void {
    this.setSetting('theme', theme);
  }

  // ---- History ------------------------------------------------------------

  recordVisit(url: string, title: string): void {
    if (url.startsWith('quadton://') || url.startsWith('data:') || url.startsWith('blob:')) return;
    const existing = this.state.history.find((h) => h.url === url);
    if (existing) {
      existing.title = title || existing.title;
      existing.time = Date.now();
      existing.visits += 1;
      this.state.history = [existing, ...this.state.history.filter((h) => h !== existing)];
    } else {
      this.state.history.unshift({ id: makeId(), url, title: title || url, time: Date.now(), visits: 1 });
    }
    if (this.state.history.length > HISTORY_LIMIT) this.state.history.length = HISTORY_LIMIT;
    this.commit();
  }

  updateHistoryTitle(url: string, title: string): void {
    const existing = this.state.history.find((h) => h.url === url);
    if (existing && title && existing.title !== title) {
      existing.title = title;
      this.commit();
    }
  }

  removeHistory(id: string): void {
    this.state.history = this.state.history.filter((h) => h.id !== id);
    this.commit(true);
  }

  clearHistory(): void {
    this.state.history = [];
    this.commit(true);
  }

  // ---- Bookmarks ----------------------------------------------------------

  isBookmarked(url: string): boolean {
    return this.state.bookmarks.some((b) => b.url === url);
  }

  addBookmark(url: string, title: string): Bookmark {
    const existing = this.state.bookmarks.find((b) => b.url === url);
    if (existing) return existing;
    const bm: Bookmark = { id: makeId(), url, title: title || url, time: Date.now() };
    this.state.bookmarks.unshift(bm);
    this.commit(true);
    return bm;
  }

  removeBookmarkByUrl(url: string): boolean {
    const before = this.state.bookmarks.length;
    this.state.bookmarks = this.state.bookmarks.filter((b) => b.url !== url);
    if (this.state.bookmarks.length !== before) {
      this.commit(true);
      return true;
    }
    return false;
  }

  removeBookmark(id: string): void {
    this.state.bookmarks = this.state.bookmarks.filter((b) => b.id !== id);
    this.commit(true);
  }

  // ---- Downloads ----------------------------------------------------------

  addDownload(entry: Omit<DownloadEntry, 'id'>): DownloadEntry {
    const full: DownloadEntry = { ...entry, id: makeId() };
    this.state.downloads.unshift(full);
    if (this.state.downloads.length > DOWNLOAD_LIMIT) this.state.downloads.length = DOWNLOAD_LIMIT;
    this.commit(true);
    return full;
  }

  removeDownload(id: string): void {
    this.state.downloads = this.state.downloads.filter((d) => d.id !== id);
    this.commit(true);
  }

  clearDownloads(): void {
    this.state.downloads = [];
    this.commit(true);
  }

  // ---- Privacy counters ---------------------------------------------------

  countRequest(origin: string): void {
    this.state.counters.requests += 1;
    const site = (this.state.counters.perSite[origin] ??= { requests: 0, blocked: 0, blockedHosts: [] });
    site.requests += 1;
    this.commit();
  }

  countBlocked(origin: string, blockedHost: string): void {
    this.state.counters.blocked += 1;
    const site = (this.state.counters.perSite[origin] ??= { requests: 0, blocked: 0, blockedHosts: [] });
    site.blocked += 1;
    if (!site.blockedHosts.includes(blockedHost) && site.blockedHosts.length < 100) site.blockedHosts.push(blockedHost);
    this.commit();
  }

  resetCounters(): void {
    this.state.counters = { blocked: 0, requests: 0, perSite: {} };
    this.commit(true);
  }

  // ---- Site data ----------------------------------------------------------

  getZoom(origin: string): number {
    const z = this.state.zoom[origin];
    return typeof z === 'number' && z >= 0.5 && z <= 2.5 ? z : 1;
  }

  setZoom(origin: string, zoom: number): void {
    if (zoom === 1) delete this.state.zoom[origin];
    else this.state.zoom[origin] = Math.round(zoom * 100) / 100;
    this.commit();
  }

  getPermissions(origin: string): SitePermissions {
    return this.state.permissions[origin] ?? {};
  }

  setPermission(origin: string, key: keyof SitePermissions, value: SitePermissions[keyof SitePermissions] | undefined): void {
    const perms = (this.state.permissions[origin] ??= {});
    if (value === undefined) delete perms[key];
    else (perms as Record<string, string | undefined>)[key] = value;
    if (Object.keys(perms).length === 0) delete this.state.permissions[origin];
    this.commit(true);
  }

  /** Origins that currently have any local data. */
  siteDataOrigins(): string[] {
    return siteDataOriginsOf(this.state);
  }

  /** Remove every local trace of one origin. Returns the number of items removed. */
  clearSiteData(origin: string): number {
    let removed = 0;
    const before = this.state.history.length;
    this.state.history = this.state.history.filter((h) => {
      try {
        const u = new URL(h.url);
        return `${u.protocol}//${u.host}` !== origin;
      } catch {
        return true;
      }
    });
    removed += before - this.state.history.length;
    if (this.state.permissions[origin]) {
      delete this.state.permissions[origin];
      removed++;
    }
    if (this.state.zoom[origin] !== undefined) {
      delete this.state.zoom[origin];
      removed++;
    }
    if (this.state.counters.perSite[origin]) {
      delete this.state.counters.perSite[origin];
      removed++;
    }
    this.commit(true);
    return removed;
  }

  clearAllSiteData(): void {
    this.state.permissions = {};
    this.state.zoom = {};
    this.state.counters.perSite = {};
    this.state.history = [];
    this.commit(true);
  }

  // ---- Blocklist ----------------------------------------------------------

  compiledBlocklist(): CompiledBlocklist {
    return compileBlocklist(this.state.blocklistExtra);
  }

  compileBlocklist(): CompiledBlocklist {
    return compileBlocklist(this.state.blocklistExtra);
  }

  setBlocklistExtra(domains: string[], source: string | null): void {
    this.state.blocklistExtra = domains.slice(0, 25000);
    this.state.blocklistUpdatedAt = Date.now();
    this.state.blocklistSource = source;
    this.commit(true);
  }

  resetBlocklist(): void {
    this.state.blocklistExtra = [];
    this.state.blocklistUpdatedAt = null;
    this.state.blocklistSource = null;
    this.commit(true);
  }

  // ---- Misc ---------------------------------------------------------------

  markOnboarded(): void {
    this.state.onboarded = true;
    this.commit(true);
  }

  updateQuickLinks(links: QuickLink[]): void {
    this.state.quickLinks = links.slice(0, 12);
    this.commit(true);
  }
}

/** Origins that currently have any local data (permissions, zoom, counters, history). */
export function siteDataOriginsOf(state: PersistedState): string[] {
  const origins = new Set<string>();
  for (const o of Object.keys(state.permissions)) origins.add(o);
  for (const o of Object.keys(state.zoom)) origins.add(o);
  for (const o of Object.keys(state.counters.perSite)) origins.add(o);
  for (const h of state.history) {
    try {
      const u = new URL(h.url);
      origins.add(`${u.protocol}//${u.host}`);
    } catch {
      // ignore
    }
  }
  return [...origins].sort();
}

/** Resolve the theme mode to the concrete theme currently in effect. */
export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}
