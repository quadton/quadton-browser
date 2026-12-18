// Privacy and size policy checks for extension requests, storage and injected CSS.
// Pure functions: the host calls them before anything leaves the extension sandbox.

import { EXTENSION_LIMITS, type ExtensionCommandState } from './types';

const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];
const KEY_PATTERN = /^[A-Za-z0-9._-]+$/;
const CSS_FORBIDDEN = /@import\b|javascript\s*:|expression\s*\(/i;

function parseIpv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    bytes.push(n);
  }
  return bytes;
}

function isPrivateIpv4(parts: number[]): boolean {
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateHostname(hostname: string): boolean {
  let host = hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host || !host.includes('.') || host === 'localhost') return true;
  if (PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const v4 = parseIpv4(host);
  if (v4) return isPrivateIpv4(v4);
  if (host.includes(':')) {
    if (host === '::1' || host === '::') return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true;
    if (host.startsWith('::ffff:')) {
      const mapped = parseIpv4(host.slice('::ffff:'.length));
      if (!mapped || isPrivateIpv4(mapped)) return true;
    }
  }
  return false;
}

export type UrlCheck = { ok: true; url: string } | { ok: false; message: string };

/**
 * Validate an extension fetch before it reaches the proxy. The proxy repeats
 * the same checks on its side, so both layers block private hosts and ports.
 */
export function validateExtensionNetworkUrl(raw: unknown): UrlCheck {
  if (typeof raw !== 'string') return { ok: false, message: 'The URL must be a string.' };
  const text = raw.trim();
  if (!text || text.length > EXTENSION_LIMITS.maxFetchUrlLength) {
    return { ok: false, message: 'The URL is empty or too long.' };
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, message: 'The URL is not valid.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: 'Only http and https URLs are allowed.' };
  }
  if (url.port !== '') {
    return { ok: false, message: 'Only the standard web ports 80 and 443 are allowed.' };
  }
  if (url.username || url.password) {
    return { ok: false, message: 'URLs with credentials are not allowed.' };
  }
  if (isPrivateHostname(url.hostname)) {
    return { ok: false, message: 'Private and local network addresses are blocked.' };
  }
  return { ok: true, url: url.href };
}

export type CssCheck = { ok: true; css: string } | { ok: false; message: string };

export function sanitizeExtensionCss(raw: unknown): CssCheck {
  if (typeof raw !== 'string') return { ok: false, message: 'Injected CSS must be text.' };
  if (new TextEncoder().encode(raw).length > EXTENSION_LIMITS.maxCssBytes) {
    return { ok: false, message: 'Injected CSS is too large.' };
  }
  if (CSS_FORBIDDEN.test(raw)) {
    return { ok: false, message: 'Injected CSS cannot use @import, expressions or scripts.' };
  }
  return { ok: true, css: raw };
}

export function normalizeStorageKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (!raw || raw.length > EXTENSION_LIMITS.maxStorageKeyLength || !KEY_PATTERN.test(raw)) return null;
  return raw;
}

export type ValueCheck = { ok: true; value: unknown } | { ok: false; message: string };

export function sanitizeStorageValue(raw: unknown): ValueCheck {
  let json: string | undefined;
  try {
    json = JSON.stringify(raw);
  } catch {
    return { ok: false, message: 'Stored values must be plain JSON data.' };
  }
  if (json === undefined) return { ok: false, message: 'Stored values must be plain JSON data.' };
  if (new TextEncoder().encode(json).length > EXTENSION_LIMITS.maxStorageValueBytes) {
    return { ok: false, message: 'Stored value is too large.' };
  }
  try {
    return { ok: true, value: JSON.parse(json) as unknown };
  } catch {
    return { ok: false, message: 'Stored values must be plain JSON data.' };
  }
}

export function clampCommandState(raw: unknown): ExtensionCommandState {
  if (!raw || typeof raw !== 'object') return {};
  const item = raw as Record<string, unknown>;
  const state: ExtensionCommandState = {};
  if (typeof item.active === 'boolean') state.active = item.active;
  if (typeof item.title === 'string') {
    const title = item.title.trim();
    if (title) state.title = title.slice(0, 80);
  }
  return state;
}

export function errorMessage(err: unknown, fallback = 'The extension request failed.'): string {
  if (err instanceof Error && err.message) return err.message.slice(0, 240);
  if (typeof err === 'string' && err.trim()) return err.trim().slice(0, 240);
  return fallback;
}
