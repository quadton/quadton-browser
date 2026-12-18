// Typed bridge to the Tauri Rust backend. The frontend is UI only: every page
// load, render, network request and SQLite operation goes through these commands.

import { invoke } from '@tauri-apps/api/core';
import type {
  AppInfo,
  AppSettings,
  BookmarkEntry,
  ExtensionFetchResult,
  FindArgs,
  HistoryEntry,
  LoadPageArgs,
  PageInfo,
  ScrollPageArgs,
  SettingsPatch,
} from './types';

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: unknown;
}

export function hasDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && typeof (window as TauriWindow).__TAURI_INTERNALS__ === 'object';
}

function errorText(err: unknown): string {
  if (typeof err === 'string' && err.trim()) return err;
  if (err instanceof Error && err.message) return err.message;
  return 'The desktop backend returned an error.';
}

const NOT_CONNECTED = 'The desktop backend is not connected. Start the app with the Quadton Tauri shell.';

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!hasDesktopRuntime()) throw new Error(NOT_CONNECTED);
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw new Error(errorText(err));
  }
}

async function getFrame(tabId: string): Promise<Uint8Array> {
  if (!hasDesktopRuntime()) throw new Error(NOT_CONNECTED);
  try {
    const result = await invoke<ArrayBuffer | Uint8Array | number[]>('desktop_frame', { tabId });
    if (result instanceof ArrayBuffer) return new Uint8Array(result);
    if (result instanceof Uint8Array) return result;
    if (Array.isArray(result)) return Uint8Array.from(result);
    throw new Error('The desktop backend returned an invalid frame.');
  } catch (err) {
    throw new Error(errorText(err));
  }
}

export const bridge = {
  hasDesktopRuntime,

  loadPage(args: LoadPageArgs): Promise<PageInfo> {
    return call<PageInfo>('desktop_load_page', { ...args });
  },

  scrollPage(args: ScrollPageArgs): Promise<PageInfo> {
    return call<PageInfo>('desktop_scroll_page', { ...args });
  },

  findInPage(args: FindArgs): Promise<PageInfo> {
    return call<PageInfo>('desktop_find', { ...args });
  },

  pumpPage(tabId: string): Promise<PageInfo> {
    return call<PageInfo>('desktop_pump_page', { tabId });
  },

  clickPage(tabId: string, x: number, y: number): Promise<PageInfo> {
    return call<PageInfo>('desktop_click_page', { tabId, x, y });
  },

  insertText(tabId: string, text: string): Promise<PageInfo> {
    return call<PageInfo>('desktop_input_text', { tabId, text });
  },

  setExtensionCss(css: string): Promise<PageInfo[]> {
    return call<PageInfo[]>('desktop_set_extension_css', { css });
  },

  extensionFetch(url: string): Promise<ExtensionFetchResult> {
    return call<ExtensionFetchResult>('desktop_extension_fetch', { url });
  },

  getFrame,

  closeTab(tabId: string): Promise<void> {
    return call<void>('desktop_close_tab', { tabId });
  },

  historyList(query: string, limit: number): Promise<HistoryEntry[]> {
    return call<HistoryEntry[]>('desktop_history_list', { query, limit });
  },

  historyDelete(id: number): Promise<boolean> {
    return call<boolean>('desktop_history_delete', { id });
  },

  historyClear(): Promise<number> {
    return call<number>('desktop_history_clear');
  },

  bookmarksList(query: string): Promise<BookmarkEntry[]> {
    return call<BookmarkEntry[]>('desktop_bookmarks_list', { query });
  },

  bookmarkAdd(url: string, title: string): Promise<BookmarkEntry> {
    return call<BookmarkEntry>('desktop_bookmark_add', { url, title });
  },

  bookmarkRemove(id: number): Promise<boolean> {
    return call<boolean>('desktop_bookmark_remove', { id });
  },

  settings(): Promise<AppSettings> {
    return call<AppSettings>('desktop_settings');
  },

  updateSettings(patch: SettingsPatch): Promise<AppSettings> {
    return call<AppSettings>('desktop_update_settings', { patch });
  },

  appInfo(): Promise<AppInfo> {
    return call<AppInfo>('desktop_app_info');
  },
};
