// URL helpers: omnibox parsing, internal pages, search fallback.

export const SEARCH_ENGINE_NAME = 'DuckDuckGo';
export const SEARCH_URL = 'https://html.duckduckgo.com/html/?q=';

export const INTERNAL_PAGES = [
  'newtab', 'settings', 'history', 'bookmarks', 'downloads', 'privacy', 'gallery',
  'bench', 'about', 'shortcuts',
] as const;

/** Remote hosts-format lists tried in order by "Update blocklist" in Settings. */
export const REMOTE_BLOCKLIST_URLS = [
  'https://adaway.org/hosts.txt',
  'https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/fakenews-only/hosts',
];
export const MAX_CUSTOM_BLOCKLIST = 25000;

export function isInternalUrl(url: string): boolean {
  return url.toLowerCase().startsWith('quadton://');
}

/** "quadton://settings" -> "settings"; "quadton://demo/shop" -> "demo/shop". */
export function internalPath(url: string): string {
  const rest = url.replace(/^quadton:\/\//i, '');
  const path = rest.split(/[?#]/)[0].replace(/^\/+/, '').replace(/\/+$/, '');
  return path.toLowerCase() || 'newtab';
}

export function internalUrl(page: string): string {
  return `quadton://${page}`;
}

export function searchUrl(query: string): string {
  return SEARCH_URL + encodeURIComponent(query);
}

export function resolveUrl(href: string, base: string): string {
  const raw = href.trim();
  if (!raw) return base;
  if (/^(quadton|data|blob):/i.test(raw)) return raw;
  try {
    return new URL(raw, base).href;
  } catch {
    return raw;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** Stable key used for per-site permissions, zoom and counters. */
export function originOf(url: string): string {
  if (isInternalUrl(url)) return 'quadton';
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return `${u.protocol}//${u.host}`;
    return u.protocol;
  } catch {
    return '';
  }
}

export function prettyUrl(url: string): string {
  if (isInternalUrl(url)) return url;
  try {
    const u = new URL(url);
    const path = u.pathname === '/' ? '' : u.pathname;
    return `${u.host}${path}${u.search}${u.hash}`;
  } catch {
    return url;
  }
}

export function isLocalHostname(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/** HTTPS-first: upgrade plain http URLs for public hosts. */
export function httpsUpgrade(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' && !isLocalHostname(u.hostname)) {
      u.protocol = 'https:';
      if (u.port === '80') u.port = '';
      return u.href;
    }
    return url;
  } catch {
    return url;
  }
}

export interface OmniboxResult {
  url: string;
  kind: 'url' | 'search' | 'internal';
}

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/;
const DOMAIN_LIKE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d+)?([/?#].*)?$/i;
const HOST_PORT = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/i;

/** Turn what the user typed into a URL or a search query. */
export function normalizeInput(input: string, httpsFirst = true): OmniboxResult {
  const text = input.trim();
  if (!text) return { url: internalUrl('newtab'), kind: 'internal' };
  const lower = text.toLowerCase();
  if (lower.startsWith('quadton://')) return { url: internalUrl(internalPath(text)), kind: 'internal' };
  if (lower === 'quadton' || lower === 'about:quadton') return { url: internalUrl('newtab'), kind: 'internal' };
  if (/^https?:\/\//i.test(text)) {
    let url = text;
    if (httpsFirst) url = httpsUpgrade(url);
    return { url, kind: 'url' };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !HOST_PORT.test(text) && !IPV4.test(text)) {
    // Other schemes (javascript:, file:, ftp:, ...) are rejected by the proxy and error page.
    return { url: text, kind: 'url' };
  }
  const hasSpace = /\s/.test(text);
  if (!hasSpace && HOST_PORT.test(text)) {
    return { url: `${httpsFirst ? 'https' : 'http'}://${text}`, kind: 'url' };
  }
  if (!hasSpace && (IPV4.test(text) || DOMAIN_LIKE.test(text))) {
    const scheme = httpsFirst ? 'https' : 'http';
    return { url: `${scheme}://${text}`, kind: 'url' };
  }
  return { url: searchUrl(text), kind: 'search' };
}

/** True for hosts that are probably a direct navigation rather than a search. */
export function looksLikeUrl(text: string): boolean {
  const t = text.trim();
  return /^https?:\/\//i.test(t) || /^quadton:\/\//i.test(t) || (!/\s/.test(t) && (DOMAIN_LIKE.test(t) || IPV4.test(t) || HOST_PORT.test(t) || /^[a-z][a-z0-9+.-]*:/i.test(t)));
}

export function fileNameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last) : u.hostname.replace(/[^a-z0-9.-]/gi, '_') || 'download';
  } catch {
    return 'download';
  }
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatDay(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(today) - startOf(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
