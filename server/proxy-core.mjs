// Quadton fetch proxy core. Shared by the local Node server and the Vercel function.
//
// Security model:
//  - only http/https URLs without credentials
//  - only ports 80 and 443
//  - private, loopback, link-local, multicast and reserved IPs are blocked,
//    both for literal hosts and for DNS answers (the connection is pinned to a
//    validated address through a custom lookup function)
//  - every redirect is re-validated
//  - response size and time are capped
//  - upstream response headers are replaced by a small safe allowlist
//  - outgoing requests never carry cookies or a Referer; DNT and Global Privacy
//    Control (Sec-GPC) are always sent

import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

export const DEFAULT_LIMITS = {
  timeoutMs: 10_000,
  maxBytes: 16 * 1024 * 1024,
  maxHtmlBytes: 12 * 1024 * 1024,
  maxRedirects: 5,
  maxUrlLength: 2048,
  rateWindowMs: 60_000,
  rateMax: 300,
};

export const USER_AGENT = 'QuadtonBrowser/1.0 (alpha; privacy-first; +https://github.com/quadton/quadton-browser)';

const BLOCKED_HOSTNAMES = new Set([
  'localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback', 'metadata', 'metadata.google.internal',
  'metadata.goog', 'instance-data', 'instance-data.ec2.internal', 'kubernetes.default', 'kubernetes.default.svc',
]);

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa', '.lan', '.intranet', '.corp', '.test.invalid'];

/** Error code -> HTTP status returned to the browser. */
export const ERROR_STATUS = {
  bad_url: 400,
  blocked_scheme: 400,
  blocked_port: 400,
  blocked_host: 403,
  blocked_private: 403,
  dns_error: 502,
  timeout: 504,
  too_large: 413,
  too_many_redirects: 508,
  unsupported_type: 415,
  upstream_error: 502,
  bot_challenge: 403,
  method_not_allowed: 405,
  origin_not_allowed: 403,
  missing_url: 400,
  rate_limited: 429,
};

export const ERROR_MESSAGES = {
  bad_url: 'The address is not valid.',
  blocked_scheme: 'Only http and https addresses can be loaded.',
  blocked_port: 'Only the standard web ports 80 and 443 are allowed.',
  blocked_host: 'This host name is blocked by the proxy.',
  blocked_private: 'Local and private network addresses are blocked.',
  dns_error: 'The site name could not be resolved. Check the address or your connection.',
  timeout: 'The site took too long to respond.',
  too_large: 'The page is larger than the proxy download limit.',
  too_many_redirects: 'The site redirected too many times.',
  unsupported_type: 'This file type cannot be loaded in the browser.',
  upstream_error: 'The site could not be reached.',
  bot_challenge: 'This site blocks automated access.',
  method_not_allowed: 'Only GET requests are supported.',
  origin_not_allowed: 'Cross-origin requests to the proxy are not allowed.',
  missing_url: 'No address was given.',
  rate_limited: 'Too many requests from this address. Wait a moment and try again.',
};

function fail(code, extra = {}) {
  return { ok: false, code, message: ERROR_MESSAGES[code] || 'Request failed.', ...extra };
}

// ---------------------------------------------------------------------------
// IP address checks
// ---------------------------------------------------------------------------

function parseIPv4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((p) => p > 255)) return null;
  return parts;
}

function parseIPv6(ip) {
  let s = ip.toLowerCase();
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  if (s.includes('.')) {
    // Embedded IPv4 at the end (e.g. ::ffff:127.0.0.1)
    const lastColon = s.lastIndexOf(':');
    const v4 = parseIPv4(s.slice(lastColon + 1));
    if (!v4) return null;
    s = s.slice(0, lastColon + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (head.length + tail.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  const groups = [...head, ...new Array(Math.max(0, missing)).fill('0'), ...tail];
  if (groups.length !== 8) return null;
  const bytes = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const v = parseInt(g, 16);
    bytes.push((v >> 8) & 0xff, v & 0xff);
  }
  return bytes;
}

function ipv4Private([a, b, c]) {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/**
 * True when `ip` is a private, loopback, link-local, multicast or reserved address.
 * Unparseable input is treated as private (fail closed).
 */
export function isPrivateIp(ip) {
  if (typeof ip !== 'string' || !ip) return true;
  let host = ip.trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const zone = host.indexOf('%');
  if (zone !== -1) host = host.slice(0, zone);
  const v4 = parseIPv4(host);
  if (v4) return ipv4Private(v4);
  if (net.isIPv6(host)) {
    const bytes = parseIPv6(host);
    if (!bytes) return true;
    const allZero = bytes.every((x) => x === 0);
    if (allZero) return true; // ::
    const loopback = bytes.slice(0, 15).every((x) => x === 0) && bytes[15] === 1;
    if (loopback) return true; // ::1
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d)
    if (bytes.slice(0, 10).every((x) => x === 0) && ((bytes[10] === 0xff && bytes[11] === 0xff) || (bytes[10] === 0 && bytes[11] === 0))) {
      if (ipv4Private([bytes[12], bytes[13], bytes[14], bytes[15]])) return true;
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytes.slice(4, 12).every((x) => x === 0)) {
      if (ipv4Private([bytes[12], bytes[13], bytes[14], bytes[15]])) return true;
    }
    if ((bytes[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
    if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
    if (bytes[0] === 0xff) return true; // multicast
    if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytes[2] === 0 && bytes[3] === 0) return true; // discard 100::/64
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true; // 2001:db8::/32 docs
    if (bytes[0] === 0x20 && bytes[1] === 0x02) {
      // 6to4: check embedded IPv4
      if (ipv4Private([bytes[2], bytes[3], bytes[4], bytes[5]])) return true;
    }
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------

/**
 * Validate a target URL without network access.
 * @returns {{ok: true, url: URL, href: string} | {ok: false, code: string, message: string}}
 */
export function validateTargetUrl(raw, limits = DEFAULT_LIMITS) {
  if (typeof raw !== 'string') return fail('missing_url');
  const trimmed = raw.trim();
  if (!trimmed) return fail('missing_url');
  if (trimmed.length > limits.maxUrlLength) return fail('bad_url');
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return fail('bad_url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return fail('blocked_scheme');
  if (url.username || url.password) return fail('bad_url');
  if (url.port && url.port !== '80' && url.port !== '443') return fail('blocked_port');
  // Normalise default ports so http://x:443 is rejected explicitly.
  if ((url.protocol === 'http:' && url.port === '443') || (url.protocol === 'https:' && url.port === '80')) return fail('blocked_port');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return fail('bad_url');
  if (host.includes('%') || /\s/.test(host)) return fail('bad_url');
  // Literal IP address?
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (net.isIP(bare) !== 0) {
    if (isPrivateIp(bare)) return fail('blocked_private');
    return { ok: true, url, href: url.href };
  }
  if (BLOCKED_HOSTNAMES.has(host) || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return fail('blocked_host');
  // A single-label host (e.g. "intranet") is never a public web site.
  if (!host.includes('.')) return fail('blocked_host');
  return { ok: true, url, href: url.href };
}

/**
 * Resolve a host name and make sure none of its addresses are private.
 * `lookup` can be injected for tests.
 */
export async function checkHostAddresses(hostname, lookup = dns.promises.lookup) {
  let addresses;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    return { ok: false, code: 'dns_error' };
  }
  if (!Array.isArray(addresses) || addresses.length === 0) return { ok: false, code: 'dns_error' };
  for (const entry of addresses) {
    const address = typeof entry === 'string' ? entry : entry.address;
    if (isPrivateIp(address)) return { ok: false, code: 'blocked_private' };
  }
  return { ok: true, addresses: addresses.map((a) => (typeof a === 'string' ? a : a.address)) };
}

// ---------------------------------------------------------------------------
// Headers and content types
// ---------------------------------------------------------------------------

/** Headers sent upstream. No cookies, no referer, always DNT + GPC. */
export function buildRequestHeaders() {
  return {
    'user-agent': USER_AGENT,
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/css,*/*;q=0.5',
    'accept-language': 'en;q=0.9',
    'accept-encoding': 'identity',
    dnt: '1',
    'sec-gpc': '1',
    pragma: 'no-cache',
    'cache-control': 'no-cache',
  };
}

const ALLOWED_CONTENT_TYPES = new Map([
  ['text/html', 'text/html; charset=utf-8'],
  ['application/xhtml+xml', 'text/html; charset=utf-8'],
  ['text/css', 'text/css; charset=utf-8'],
  ['text/plain', 'text/plain; charset=utf-8'],
  ['text/xml', 'application/xml; charset=utf-8'],
  ['application/xml', 'application/xml; charset=utf-8'],
  ['application/json', 'application/json; charset=utf-8'],
  ['image/png', 'image/png'],
  ['image/jpeg', 'image/jpeg'],
  ['image/gif', 'image/gif'],
  ['image/webp', 'image/webp'],
  ['image/avif', 'image/avif'],
  ['image/bmp', 'image/bmp'],
  ['image/svg+xml', 'image/svg+xml'],
  ['image/x-icon', 'image/x-icon'],
  ['image/vnd.microsoft.icon', 'image/vnd.microsoft.icon'],
  ['font/woff', 'font/woff'],
  ['font/woff2', 'font/woff2'],
  ['font/ttf', 'font/ttf'],
  ['application/pdf', 'application/pdf'],
  ['application/zip', 'application/zip'],
  ['application/octet-stream', 'application/octet-stream'],
]);

/** True when the upstream content type may pass through the proxy. */
export function isAllowedContentType(contentType) {
  if (!contentType) return false;
  const base = String(contentType).split(';')[0].trim().toLowerCase();
  return ALLOWED_CONTENT_TYPES.has(base);
}

export function normalizeContentType(contentType) {
  const base = String(contentType || '').split(';')[0].trim().toLowerCase();
  return ALLOWED_CONTENT_TYPES.get(base) || 'application/octet-stream';
}

/** Response headers sent to the browser. Everything from upstream is dropped. */
export function sanitizeResponseHeaders(upstreamContentType, byteLength) {
  return {
    'content-type': normalizeContentType(upstreamContentType),
    'content-length': String(byteLength),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'cross-origin-resource-policy': 'same-origin',
    'x-quadton-proxy': '1',
  };
}

export function isTextualContentType(contentType) {
  const base = String(contentType || '').split(';')[0].trim().toLowerCase();
  return base === 'text/html' || base === 'application/xhtml+xml' || base === 'text/css' || base === 'text/plain' || base === 'application/json' || base.endsWith('xml');
}

// ---------------------------------------------------------------------------
// Upstream fetch (Node http/https with pinned, validated DNS answers)
// ---------------------------------------------------------------------------

function rawGet(targetUrl, { timeoutMs, maxBytes }) {
  return new Promise((resolve) => {
    const mod = targetUrl.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = mod.request(
      targetUrl,
      {
        method: 'GET',
        headers: buildRequestHeaders(),
        lookup(hostname, options, callback) {
          const opts = typeof options === 'object' && options !== null ? options : { family: options };
          dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
            if (err) return callback(err);
            if (!addresses || !addresses.length) {
              return callback(Object.assign(new Error('No addresses'), { code: 'ENOTFOUND' }));
            }
            const bad = addresses.find((a) => isPrivateIp(a.address));
            if (bad) return callback(Object.assign(new Error('Blocked private address'), { code: 'EBLOCKED' }));
            // Pin the connection to the first validated address.
            const chosen = addresses[0];
            if (opts.all) return callback(null, addresses);
            callback(null, chosen.address, chosen.family);
          });
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        const headers = res.headers;
        if (status >= 300 && status < 400 && headers.location) {
          res.resume();
          finish({ ok: true, redirect: true, status, headers, body: Buffer.alloc(0) });
          return;
        }
        const declared = Number(headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          req.destroy();
          finish(fail('too_large'));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy();
            finish(fail('too_large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish({ ok: true, redirect: false, status, headers, body: Buffer.concat(chunks) }));
        res.on('error', (err) => finish(fail('upstream_error', { detail: err.message })));
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(fail('timeout'));
    });
    req.on('error', (err) => {
      if (err && err.code === 'EBLOCKED') finish(fail('blocked_private'));
      else if (err && (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN' || err.code === 'EAI_NONAME')) finish(fail('dns_error'));
      else if (err && err.code === 'ETIMEDOUT') finish(fail('timeout'));
      else finish(fail('upstream_error', { detail: err ? err.message : 'unknown' }));
    });
    req.end();
  });
}

/** True when an upstream response is a bot challenge or CAPTCHA page. */
export function isBotChallengeResponse(status, headers, body) {
  if (status !== 403 && status !== 429 && status !== 503) return false;
  const mitigated = String((headers && (headers['cf-mitigated'] || headers['CF-Mitigated'])) || '').toLowerCase();
  if (mitigated.includes('challenge')) return true;
  const text = Buffer.isBuffer(body) ? body.subarray(0, 16384).toString('utf8').toLowerCase() : String(body || '').slice(0, 16384).toLowerCase();
  if (!text) return false;
  if (text.includes('just a moment') && (text.includes('cloudflare') || text.includes('challenge') || text.includes('cf-chl'))) return true;
  return /cf-chl|challenge-platform|checking your browser|verify you are human|attention required|captcha/.test(text);
}

/**
 * Fetch a validated URL, following and re-validating redirects.
 * Returns { ok: true, status, contentType, body, finalUrl, headers } or { ok: false, code, message }.
 */
export async function fetchUpstream(rawUrl, options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...options };
  let current = rawUrl;
  for (let hop = 0; hop <= limits.maxRedirects; hop++) {
    const check = validateTargetUrl(current, limits);
    if (!check.ok) return check;
    const res = await rawGet(check.url, limits);
    if (!res.ok) return res;
    if (res.redirect) {
      if (hop === limits.maxRedirects) return fail('too_many_redirects');
      let next;
      try {
        next = new URL(res.headers.location, check.url).href;
      } catch {
        return fail('bad_url');
      }
      current = next;
      continue;
    }
    if (isBotChallengeResponse(res.status, res.headers, res.body)) return fail('bot_challenge');
    const contentType = String(res.headers['content-type'] || '');
    if (!isAllowedContentType(contentType)) return fail('unsupported_type');
    const base = contentType.split(';')[0].trim().toLowerCase();
    if (isTextualContentType(contentType) && res.body.length > limits.maxHtmlBytes) return fail('too_large');
    return {
      ok: true,
      status: res.status,
      contentType,
      body: res.body,
      finalUrl: check.href,
      headers: { 'content-type': contentType },
    };
  }
  return fail('too_many_redirects');
}

// ---------------------------------------------------------------------------
// Request handler (works as a Node http handler and as a Vercel function)
// ---------------------------------------------------------------------------

function headerValue(headers, name) {
  if (!headers) return '';
  const v = headers[name] ?? headers[name.toLowerCase()] ?? '';
  return Array.isArray(v) ? v.join(',') : String(v);
}

/**
 * Create a proxy request handler.
 * Options: limits, fetchUpstream (injectable for tests), allowedOrigins (extra browser origins).
 */
export function createProxyHandler(options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) };
  const doFetch = options.fetchUpstream || fetchUpstream;
  const extraOrigins = new Set((options.allowedOrigins || []).map((o) => String(o).toLowerCase()));
  // Per-IP sliding window. Best effort on serverless (each instance keeps its own window).
  const windows = new Map();
  const clientIp = (req) => {
    const fwd = headerValue(req.headers, 'x-forwarded-for').split(',')[0].trim();
    if (fwd) return fwd;
    const real = headerValue(req.headers, 'x-real-ip').trim();
    if (real) return real;
    const sock = req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : '';
    return sock || 'unknown';
  };
  const takeToken = (ip) => {
    const now = Date.now();
    let entry = windows.get(ip);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + limits.rateWindowMs };
      windows.set(ip, entry);
    }
    if (windows.size > 5000) {
      for (const [key, val] of windows) if (now >= val.resetAt) windows.delete(key);
      if (windows.size > 5000) windows.clear();
    }
    entry.count++;
    return { allowed: entry.count <= limits.rateMax, retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  };

  const originAllowed = (req) => {
    const origin = headerValue(req.headers, 'origin');
    if (!origin) return true; // non-browser clients and same-origin navigations
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const host = headerValue(req.headers, 'host').toLowerCase();
      if (host && originHost === host) return true;
      if (extraOrigins.has(origin.toLowerCase()) || extraOrigins.has(originHost)) return true;
      if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(originHost) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return true;
      return false;
    } catch {
      return false;
    }
  };

  return async function proxyHandler(req, res) {
    const sendJson = (status, payload, extraHeaders = {}) => {
      const body = Buffer.from(JSON.stringify(payload));
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(body.length),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        ...extraHeaders,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };

    if ((req.method || 'GET').toUpperCase() !== 'GET') {
      sendJson(405, { error: 'method_not_allowed', message: ERROR_MESSAGES.method_not_allowed }, { allow: 'GET' });
      return;
    }
    if (!originAllowed(req)) {
      sendJson(403, { error: 'origin_not_allowed', message: ERROR_MESSAGES.origin_not_allowed });
      return;
    }
    if (limits.rateMax > 0) {
      const gate = takeToken(clientIp(req));
      if (!gate.allowed) {
        sendJson(429, { error: 'rate_limited', message: ERROR_MESSAGES.rate_limited }, { 'x-quadton-error': 'rate_limited', 'retry-after': String(gate.retryAfter) });
        return;
      }
    }
    let target = '';
    try {
      const parsed = new URL(req.url || '/', 'http://proxy.local');
      target = parsed.searchParams.get('url') || '';
    } catch {
      sendJson(400, { error: 'bad_url', message: ERROR_MESSAGES.bad_url });
      return;
    }
    const check = validateTargetUrl(target, limits);
    if (!check.ok) {
      sendJson(ERROR_STATUS[check.code] || 400, { error: check.code, message: check.message }, { 'x-quadton-error': check.code });
      return;
    }
    const result = await doFetch(check.href, limits);
    if (!result.ok) {
      sendJson(ERROR_STATUS[result.code] || 502, { error: result.code, message: result.message }, { 'x-quadton-error': result.code });
      return;
    }
    const headers = sanitizeResponseHeaders(result.contentType, result.body.length);
    headers['x-quadton-upstream-status'] = String(result.status);
    headers['x-quadton-final-url'] = encodeURIComponent(result.finalUrl || check.href);
    res.writeHead(result.status >= 200 && result.status < 600 ? result.status : 502, headers);
    res.end(req.method === 'HEAD' ? undefined : result.body);
  };
}
