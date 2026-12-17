import { describe, expect, it } from 'vitest';
import {
  buildRequestHeaders,
  checkHostAddresses,
  createProxyHandler,
  isAllowedContentType,
  isPrivateIp,
  isTextualContentType,
  normalizeContentType,
  sanitizeResponseHeaders,
  validateTargetUrl,
  type FetchResult,
  type ProxyRequest,
  type ProxyResponse,
} from '../../../server/proxy-core.mjs';

describe('proxy URL validation', () => {
  it('accepts public http and https URLs', () => {
    expect(validateTargetUrl('https://example.com/')).toMatchObject({ ok: true, href: 'https://example.com/' });
    expect(validateTargetUrl('http://example.com/path?q=1#x').ok).toBe(true);
    expect(validateTargetUrl('https://EXAMPLE.COM:443/').ok).toBe(true);
    expect(validateTargetUrl('http://example.com:80/').ok).toBe(true);
  });

  it('rejects other schemes and malformed input', () => {
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com/', 'data:text/html,hi', 'gopher://x', 'chrome://settings', 'view-source:https://x.com']) {
      expect(validateTargetUrl(bad), bad).toMatchObject({ ok: false, code: 'blocked_scheme' });
    }
    for (const bad of ['', '   ', 'not a url', 'https://', 'http://exa mple.com/', 'https://user:pass@example.com/', 'https://example.com/' + 'a'.repeat(3000)]) {
      expect(validateTargetUrl(bad).ok, bad).toBe(false);
    }
    expect(validateTargetUrl(undefined)).toMatchObject({ ok: false, code: 'missing_url' });
    expect(validateTargetUrl('http://example.com:8080/')).toMatchObject({ ok: false, code: 'blocked_port' });
    expect(validateTargetUrl('https://example.com:22/')).toMatchObject({ ok: false, code: 'blocked_port' });
    expect(validateTargetUrl('http://example.com:443/')).toMatchObject({ ok: false, code: 'blocked_port' });
    expect(validateTargetUrl('https://example.com:80/')).toMatchObject({ ok: false, code: 'blocked_port' });
  });

  it('blocks local and private hosts by name and by literal IP', () => {
    const blocked = [
      'http://localhost/', 'http://LOCALHOST./', 'http://foo.localhost/', 'http://printer.local/', 'http://db.internal/',
      'http://metadata.google.internal/', 'http://intranet/', 'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/',
      'http://0x7f000001/', 'http://0.0.0.0/', 'http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.255.255/',
      'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/', 'http://100.64.0.1/', 'http://[::1]/',
      'http://[::]/', 'http://[fe80::1]/', 'http://[fd00::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:10.0.0.1]/',
    ];
    for (const url of blocked) {
      const result = validateTargetUrl(url);
      expect(result.ok, url).toBe(false);
      if (!result.ok) expect(['blocked_host', 'blocked_private', 'bad_url']).toContain(result.code);
    }
    // Public IPs and IPv6 literals are allowed.
    expect(validateTargetUrl('http://93.184.216.34/').ok).toBe(true);
    expect(validateTargetUrl('http://[2606:2800:220:1:248:1893:25c8:1946]/').ok).toBe(true);
  });
});

describe('private IP detection', () => {
  it('classifies IPv4 ranges', () => {
    for (const ip of ['0.0.0.0', '10.0.0.1', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.255.255.254', '169.254.1.1', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.2.5', '192.168.0.1', '198.18.0.1', '198.51.100.2', '203.0.113.9', '224.0.0.1', '240.0.0.1', '255.255.255.255']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.15.255.255', '172.32.0.0', '100.63.255.255', '100.128.0.0', '192.169.0.1', '11.0.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('classifies IPv6 ranges and embedded IPv4', () => {
    for (const ip of ['::', '::1', 'fe80::1', 'febf::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:192.168.1.1', '64:ff9b::10.0.0.1', '2001:db8::1', '100::1']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '64:ff9b::8.8.8.8']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('fails closed for garbage input', () => {
    expect(isPrivateIp('')).toBe(true);
    expect(isPrivateIp('not-an-ip')).toBe(true);
    expect(isPrivateIp('999.1.1.1')).toBe(true);
    expect(isPrivateIp(null as unknown as string)).toBe(true);
  });
});

describe('DNS checks', () => {
  it('accepts public answers', async () => {
    const res = await checkHostAddresses('example.com', async () => [{ address: '93.184.216.34', family: 4 }]);
    expect(res.ok).toBe(true);
    expect(res.addresses).toEqual(['93.184.216.34']);
  });

  it('blocks host names that resolve to private addresses', async () => {
    const res = await checkHostAddresses('evil.test', async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    expect(res).toMatchObject({ ok: false, code: 'blocked_private' });
    const v6 = await checkHostAddresses('evil.test', async () => [{ address: '::1', family: 6 }]);
    expect(v6).toMatchObject({ ok: false, code: 'blocked_private' });
  });

  it('reports DNS failures', async () => {
    const res = await checkHostAddresses('nope.invalid', async () => {
      throw new Error('ENOTFOUND');
    });
    expect(res).toMatchObject({ ok: false, code: 'dns_error' });
    const empty = await checkHostAddresses('nope.invalid', async () => []);
    expect(empty).toMatchObject({ ok: false, code: 'dns_error' });
  });
});

describe('proxy headers and content types', () => {
  it('sends privacy headers and no cookies or referer', () => {
    const h = buildRequestHeaders();
    expect(h.dnt).toBe('1');
    expect(h['sec-gpc']).toBe('1');
    expect(h['user-agent']).toContain('QuadtonBrowser');
    expect(h.cookie).toBeUndefined();
    expect(h.referer).toBeUndefined();
    expect(h.origin).toBeUndefined();
    expect(h['accept-encoding']).toBe('identity');
  });

  it('filters content types', () => {
    expect(isAllowedContentType('text/html; charset=ISO-8859-1')).toBe(true);
    expect(isAllowedContentType('text/css')).toBe(true);
    expect(isAllowedContentType('image/png')).toBe(true);
    expect(isAllowedContentType('image/svg+xml')).toBe(true);
    expect(isAllowedContentType('application/pdf')).toBe(true);
    expect(isAllowedContentType('application/x-shockwave-flash')).toBe(false);
    expect(isAllowedContentType('text/javascript')).toBe(false);
    expect(isAllowedContentType('')).toBe(false);
    expect(isAllowedContentType(undefined)).toBe(false);
    expect(normalizeContentType('TEXT/HTML; charset=utf-8')).toBe('text/html; charset=utf-8');
    expect(normalizeContentType('image/webp')).toBe('image/webp');
    expect(isTextualContentType('text/html')).toBe(true);
    expect(isTextualContentType('image/png')).toBe(false);
  });

  it('strips dangerous upstream headers', () => {
    const h = sanitizeResponseHeaders('text/html; charset=utf-8', 1234);
    expect(h['content-type']).toBe('text/html; charset=utf-8');
    expect(h['content-length']).toBe('1234');
    expect(h['cache-control']).toBe('no-store');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['referrer-policy']).toBe('no-referrer');
    expect(h['content-security-policy']).toContain("default-src 'none'");
    expect(h['set-cookie']).toBeUndefined();
    expect(h['location']).toBeUndefined();
    expect(h['server']).toBeUndefined();
    expect(h['x-powered-by']).toBeUndefined();
    expect(h['strict-transport-security']).toBeUndefined();
    expect(Object.keys(h).sort()).toEqual([
      'cache-control', 'content-length', 'content-security-policy', 'content-type',
      'cross-origin-resource-policy', 'referrer-policy', 'x-content-type-options', 'x-quadton-proxy',
    ]);
  });
});

describe('proxy request handler', () => {
  function makeRes() {
    const state: { status: number; headers: Record<string, string>; body: string; ended: boolean } = { status: 0, headers: {}, body: '', ended: false };
    const res: ProxyResponse = {
      writeHead(status, headers) {
        state.status = status;
        state.headers = headers;
        return res;
      },
      end(body) {
        state.body = body ? Buffer.from(body).toString('utf8') : '';
        state.ended = true;
        return res;
      },
    };
    return { res, state };
  }

  it('returns proxy errors for blocked and invalid targets', async () => {
    const handler = createProxyHandler({ fetchUpstream: async () => { throw new Error('should not be called'); } });
    for (const [url, status, code] of [
      ['/api/proxy?url=http://127.0.0.1/', 403, 'blocked_private'],
      ['/api/proxy?url=javascript:alert(1)', 400, 'blocked_scheme'],
      ['/api/proxy?url=http://localhost/', 403, 'blocked_host'],
      ['/api/proxy?url=ftp://example.com/', 400, 'blocked_scheme'],
      ['/api/proxy', 400, 'missing_url'],
      ['/api/proxy?url=not-a-url', 400, 'bad_url'],
    ] as const) {
      const { res, state } = makeRes();
      await handler({ method: 'GET', url, headers: { host: 'localhost:3000' } }, res);
      expect(state.status, url).toBe(status);
      expect(JSON.parse(state.body).error, url).toBe(code);
      expect(state.headers['x-quadton-error']).toBe(code);
      expect(state.headers['cache-control']).toBe('no-store');
    }
  });

  it('rejects non-GET methods and cross-origin browser requests', async () => {
    const handler = createProxyHandler({ fetchUpstream: async () => { throw new Error('should not be called'); } });
    const post = makeRes();
    await handler({ method: 'POST', url: '/api/proxy?url=https://example.com/', headers: {} }, post.res);
    expect(post.state.status).toBe(405);
    const cross = makeRes();
    await handler({ method: 'GET', url: '/api/proxy?url=https://example.com/', headers: { host: 'app.example', origin: 'https://evil.example' } }, cross.res);
    expect(cross.state.status).toBe(403);
    expect(JSON.parse(cross.state.body).error).toBe('origin_not_allowed');
  });

  it('allows same-origin, configured origins and non-browser requests', async () => {
    const calls: string[] = [];
    const fakeFetch = async (url: string): Promise<FetchResult> => {
      calls.push(url);
      return { ok: true, status: 200, contentType: 'text/html; charset=utf-8', body: Buffer.from('<h1>Hello</h1>'), finalUrl: url, headers: {} };
    };
    const handler = createProxyHandler({ fetchUpstream: fakeFetch, allowedOrigins: ['https://quadton.app'] });
    for (const headers of [{ host: 'localhost:3000', origin: 'http://localhost:3000' }, { host: 'x.test', origin: 'https://quadton.app' }, { host: 'x.test' }]) {
      const { res, state } = makeRes();
      await handler({ method: 'GET', url: '/api/proxy?url=https%3A%2F%2Fexample.com%2F', headers }, res);
      expect(state.status).toBe(200);
      expect(state.body).toBe('<h1>Hello</h1>');
    }
    expect(calls).toEqual(['https://example.com/', 'https://example.com/', 'https://example.com/']);
    const { state } = makeRes();
    const r2 = makeRes();
    await handler({ method: 'GET', url: '/api/proxy?url=https://example.com/', headers: { host: 'x.test' } }, r2.res);
    expect(r2.state.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(r2.state.headers['x-quadton-upstream-status']).toBe('200');
    expect(r2.state.headers['x-quadton-final-url']).toBe(encodeURIComponent('https://example.com/'));
    expect(r2.state.headers['set-cookie']).toBeUndefined();
    void state;
  });

  it('maps upstream failures to proxy errors', async () => {
    const cases: [string, number][] = [['dns_error', 502], ['timeout', 504], ['too_large', 413], ['unsupported_type', 415], ['blocked_private', 403], ['too_many_redirects', 508], ['upstream_error', 502]];
    for (const [code, status] of cases) {
      const handler = createProxyHandler({ fetchUpstream: async () => ({ ok: false, code: code as never, message: 'x' }) });
      const { res, state } = makeRes();
      await handler({ method: 'GET', url: '/api/proxy?url=https://example.com/', headers: {} }, res);
      expect(state.status, code).toBe(status);
      expect(JSON.parse(state.body).error).toBe(code);
    }
  });
});

describe('proxy rate limit', () => {
  it('limits requests per client IP and reports retry-after', async () => {
    const fakeFetch = async (url: string): Promise<FetchResult> => ({ ok: true, status: 200, contentType: 'text/html; charset=utf-8', body: Buffer.from('<p>ok</p>'), finalUrl: url, headers: {} });
    const handler = createProxyHandler({ fetchUpstream: fakeFetch, limits: { rateMax: 2, rateWindowMs: 60_000 } });
    const run = async (ip: string) => {
      const state = { status: 0, headers: {} as Record<string, string>, body: '' };
      const res: ProxyResponse = {
        writeHead(status, headers) { state.status = status; state.headers = headers; return res; },
        end(body) { state.body = body ? Buffer.from(body).toString('utf8') : ''; return res; },
      };
      await handler({ method: 'GET', url: '/api/proxy?url=https%3A%2F%2Fexample.com%2F', headers: { host: 'x.test', 'x-forwarded-for': ip } }, res);
      return state;
    };
    expect((await run('203.0.113.5')).status).toBe(200);
    expect((await run('203.0.113.5')).status).toBe(200);
    const limited = await run('203.0.113.5');
    expect(limited.status).toBe(429);
    expect(JSON.parse(limited.body).error).toBe('rate_limited');
    expect(limited.headers['x-quadton-error']).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // A different client address still has its own window.
    expect((await run('203.0.113.6')).status).toBe(200);
  });
});
