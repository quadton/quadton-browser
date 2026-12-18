// Network access. Every external request goes through our own /api/proxy endpoint.

export class QuadError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = 'QuadError';
    this.code = code;
    this.status = status;
  }
}

export function proxyUrlFor(url: string): string {
  return `/api/proxy?url=${encodeURIComponent(url)}`;
}

const PROXY_MESSAGES: Record<string, string> = {
  blocked_private: 'This address is on a private or local network. Quadton blocks it to protect your network and cloud metadata.',
  blocked_host: 'This host name is blocked by the fetch proxy.',
  blocked_scheme: 'Only http and https addresses can be loaded.',
  blocked_port: 'Only the standard web ports 80 and 443 are allowed.',
  dns_error: 'The site name could not be resolved. Check the address and your connection.',
  timeout: 'The site took too long to respond.',
  too_large: 'The page is larger than the download limit of the proxy.',
  too_many_redirects: 'The site redirected too many times.',
  unsupported_type: 'This file type cannot be displayed by the browser engine.',
  upstream_error: 'The site could not be reached.',
  bot_challenge: 'This site blocks automated access.',
  bad_url: 'The address is not valid.',
  rate_limited: 'Too many requests from this address. Wait a moment and try again.',
};

export function describeProxyError(code: string, fallback?: string): string {
  return PROXY_MESSAGES[code] ?? fallback ?? 'The request failed.';
}

async function errorFromResponse(res: Response, url: string): Promise<QuadError> {
  const headerCode = res.headers.get('x-quadton-error') || '';
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      const code = data.error || headerCode || 'upstream_error';
      return new QuadError(code, describeProxyError(code, data.message), res.status);
    } catch {
      // fall through
    }
  }
  if (headerCode) return new QuadError(headerCode, describeProxyError(headerCode), res.status);
  if (res.status === 403 || res.status === 429 || res.status === 503) {
    try {
      const text = await res.clone().text();
      if (/just a moment|cf-chl|challenge-platform|checking your browser|verify you are human|attention required|captcha/i.test(text)) {
        return new QuadError('bot_challenge', describeProxyError('bot_challenge'), res.status);
      }
    } catch {
      // ignore body read failures
    }
  }
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    return new QuadError('proxy_unavailable', 'The fetch proxy is not available at /api/proxy. Run "npm run proxy" locally or deploy with Vercel.', res.status);
  }
  return new QuadError('upstream_error', `The proxy returned an error (${res.status}) for ${url}.`, res.status);
}

export interface ProxyFetchOptions {
  credentials?: RequestCredentials;
}

/** Fetch through the proxy. Throws QuadError on any failure. */
export async function proxyFetch(url: string, signal?: AbortSignal, options: ProxyFetchOptions = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(proxyUrlFor(url), {
      method: 'GET',
      signal,
      credentials: options.credentials ?? 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { accept: '*/*' },
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new QuadError('network_error', 'The fetch proxy could not be reached. Check your connection, or run the local server with "npm run proxy".');
  }
  if (!res.ok) throw await errorFromResponse(res, url);
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json') && res.headers.get('x-quadton-proxy') !== '1') {
    // A JSON error body from the proxy that still used a 200 status (should not happen, but be safe).
    let body: { error?: string; message?: string } = {};
    try {
      body = (await res.json()) as { error?: string; message?: string };
    } catch {
      // ignore
    }
    if (body.error) {
      const code = body.error;
      throw new QuadError(code, describeProxyError(code, body.message), res.status);
    }
  }
  return res;
}

/** Fetch a text resource (CSS) through the proxy. Returns '' on failure. */
export async function fetchTextResource(url: string, signal?: AbortSignal, options: ProxyFetchOptions = {}): Promise<string> {
  try {
    const res = await proxyFetch(url, signal, options);
    const type = (res.headers.get('content-type') || '').toLowerCase();
    // Stylesheets are often served with unusual text types; accept any text-ish response.
    if (type && !/text\/|css|javascript|ecmascript|json|xml|octet-stream/.test(type)) return '';
    return await res.text();
  } catch {
    return '';
  }
}

export interface StreamPageResult {
  finalUrl: string;
  contentType: string;
  status: number;
}

/**
 * Stream an HTML (or text) page through the proxy. Calls onChunk for each decoded
 * text chunk so the engine can render progressively.
 */
export async function fetchPageStream(
  url: string,
  handlers: { signal?: AbortSignal; onHeaders?: (contentType: string, finalUrl: string) => void; onChunk: (text: string) => void },
): Promise<StreamPageResult> {
  const res = await proxyFetch(url, handlers.signal);
  const contentType = res.headers.get('content-type') || 'text/html; charset=utf-8';
  const finalHeader = res.headers.get('x-quadton-final-url');
  let finalUrl = url;
  if (finalHeader) {
    try {
      finalUrl = decodeURIComponent(finalHeader);
    } catch {
      finalUrl = url;
    }
  }
  const status = Number(res.headers.get('x-quadton-upstream-status') || res.status) || 200;
  handlers.onHeaders?.(contentType, finalUrl);
  const base = contentType.split(';')[0].trim().toLowerCase();
  const textual = base === 'text/html' || base === 'application/xhtml+xml' || base === 'text/plain' || base === 'application/json' || base.endsWith('xml');
  if (!textual) {
    // Binary content: read fully so the caller can download it.
    const text = await res.text();
    handlers.onChunk(text);
    return { finalUrl, contentType, status };
  }
  if (!res.body) {
    handlers.onChunk(await res.text());
    return { finalUrl, contentType, status };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        const text = decoder.decode(value, { stream: true });
        if (text) handlers.onChunk(text);
      }
    }
    const tail = decoder.decode();
    if (tail) handlers.onChunk(tail);
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new QuadError('network_error', 'The connection was interrupted while loading the page.');
  }
  return { finalUrl, contentType, status };
}

/** Download a binary resource (image, file) through the proxy. */
export async function fetchBinary(url: string, opts: { signal?: AbortSignal; maxBytes?: number } = {}): Promise<{ blob: Blob; contentType: string; finalUrl: string }> {
  const maxBytes = opts.maxBytes ?? 12 * 1024 * 1024;
  const res = await proxyFetch(url, opts.signal);
  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  const declared = Number(res.headers.get('content-length') || '0');
  if (declared > maxBytes) throw new QuadError('too_large', 'The file is larger than the browser download limit.');
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength > maxBytes) throw new QuadError('too_large', 'The file is larger than the browser download limit.');
  const finalHeader = res.headers.get('x-quadton-final-url');
  let finalUrl = url;
  if (finalHeader) {
    try {
      finalUrl = decodeURIComponent(finalHeader);
    } catch {
      // keep URL
    }
  }
  return { blob: new Blob([buffer], { type: contentType.split(';')[0].trim() }), contentType, finalUrl };
}

export interface LoadedImage {
  width: number;
  height: number;
  data: ImageBitmap | HTMLImageElement;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image could not be decoded'));
    img.src = src;
  });
}

export async function decodeImageBlob(blob: Blob): Promise<LoadedImage> {
  return decodeBlob(blob);
}

async function decodeBlob(blob: Blob): Promise<LoadedImage> {
  if (typeof createImageBitmap === 'function' && !blob.type.includes('svg')) {
    try {
      const bitmap = await createImageBitmap(blob);
      return { width: bitmap.width, height: bitmap.height, data: bitmap };
    } catch {
      // fall back to <img>
    }
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await loadImageElement(objectUrl);
    const width = img.naturalWidth || img.width || 1;
    const height = img.naturalHeight || img.height || 1;
    return { width, height, data: img };
  } finally {
    // The decoded image keeps its data after the URL is revoked in modern browsers.
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
  }
}

/** Load an image through the proxy. Data URLs (demo artwork) bypass the proxy. */
export async function fetchImage(url: string, opts: { signal?: AbortSignal; maxBytes?: number } = {}): Promise<LoadedImage> {
  if (url.startsWith('data:')) {
    try {
      const comma = url.indexOf(',');
      if (comma < 0) throw new Error('bad data url');
      const meta = url.slice(5, comma);
      const payload = url.slice(comma + 1);
      const type = (meta.split(';')[0] || 'text/plain').trim();
      let blob: Blob;
      if (/;base64/i.test(meta)) {
        const bin = atob(payload.replace(/\s+/g, ''));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        blob = new Blob([bytes], { type });
      } else {
        let text = payload;
        try {
          text = decodeURIComponent(payload);
        } catch {
          // keep the raw payload when it contains stray percent signs
        }
        blob = new Blob([text], { type });
      }
      return await decodeBlob(blob);
    } catch {
      throw new QuadError('decode_error', 'The image could not be decoded.');
    }
  }
  const { blob } = await fetchBinary(url, { signal: opts.signal, maxBytes: opts.maxBytes ?? 8 * 1024 * 1024 });
  try {
    return await decodeBlob(blob);
  } catch {
    throw new QuadError('decode_error', 'The image could not be decoded.');
  }
}
