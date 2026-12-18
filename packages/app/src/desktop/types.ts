// Shared types for the desktop shell bridge and UI state.

export type ThemeMode = 'system' | 'light' | 'dark';

export interface LinkRectInfo {
  x: number;
  y: number;
  width: number;
  height: number;
  href: string;
}

export interface PageInfo {
  tabId: string;
  url: string;
  title: string;
  width: number;
  height: number;
  contentHeight: number;
  commandCount: number;
  elapsedMs: number;
  links: LinkRectInfo[];
  findCount: number;
  findIndex: number | null;
  scrollY: number;
  privateTab: boolean;
  scriptErrors: string[];
  scriptStopped: string | null;
  renderCount: number;
  inputFocused: boolean;
}

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
  visitedAt: number;
}

export interface BookmarkEntry {
  id: number;
  url: string;
  title: string;
  createdAt: number;
}

export interface AppSettings {
  theme: ThemeMode;
  saveHistory: boolean;
  homepage: string;
}

export interface SettingsPatch {
  theme?: ThemeMode;
  saveHistory?: boolean;
  homepage?: string;
}

export interface AppInfo {
  name: string;
  version: string;
  engine: string;
  networking: string;
  storage: string;
}

export interface LoadPageArgs {
  tabId: string;
  url: string;
  width: number;
  height: number;
  privateTab: boolean;
}

export interface ScrollPageArgs {
  tabId: string;
  width: number;
  height: number;
  scrollY: number;
}

export interface FindArgs {
  tabId: string;
  query: string;
  direction: number;
  width: number;
  height: number;
}

export interface ExtensionFetchResult {
  status: number;
  contentType: string;
  body: string;
}
