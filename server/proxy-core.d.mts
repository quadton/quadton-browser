// Type declarations for the JavaScript proxy core (shared by tests and tools).

export interface ProxyLimits {
  timeoutMs: number;
  maxBytes: number;
  maxHtmlBytes: number;
  maxRedirects: number;
  maxUrlLength: number;
  rateWindowMs: number;
  rateMax: number;
}

export type ProxyErrorCode =
  | 'bad_url'
  | 'blocked_scheme'
  | 'blocked_port'
  | 'blocked_host'
  | 'blocked_private'
  | 'dns_error'
  | 'timeout'
  | 'too_large'
  | 'too_many_redirects'
  | 'unsupported_type'
  | 'upstream_error'
  | 'method_not_allowed'
  | 'origin_not_allowed'
  | 'missing_url'
  | 'rate_limited';

export type ValidateResult =
  | { ok: true; url: { href: string; protocol: string; hostname: string; port: string }; href: string }
  | { ok: false; code: ProxyErrorCode; message: string };

export type FetchResult =
  | { ok: true; status: number; contentType: string; body: Uint8Array & { length: number }; finalUrl: string; headers: Record<string, string> }
  | { ok: false; code: ProxyErrorCode; message: string; detail?: string };

export interface ProxyRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}
export interface ProxyResponse {
  writeHead(status: number, headers: Record<string, string>): unknown;
  end(body?: Uint8Array | string): unknown;
}

export const DEFAULT_LIMITS: ProxyLimits;
export const USER_AGENT: string;
export const ERROR_STATUS: Record<ProxyErrorCode, number>;
export const ERROR_MESSAGES: Record<ProxyErrorCode, string>;
export function isPrivateIp(ip: string): boolean;
export function validateTargetUrl(raw: unknown, limits?: ProxyLimits): ValidateResult;
export function checkHostAddresses(
  hostname: string,
  lookup?: (hostname: string, options: { all: boolean; verbatim: boolean }) => Promise<Array<{ address: string; family: number }>>,
): Promise<{ ok: boolean; code?: ProxyErrorCode; addresses?: string[] }>;
export function buildRequestHeaders(): Record<string, string>;
export function isAllowedContentType(contentType: string | undefined | null): boolean;
export function normalizeContentType(contentType: string | undefined | null): string;
export function sanitizeResponseHeaders(upstreamContentType: string, byteLength: number): Record<string, string>;
export function isTextualContentType(contentType: string | undefined | null): boolean;
export function fetchUpstream(rawUrl: string, options?: Partial<ProxyLimits>): Promise<FetchResult>;
export function createProxyHandler(options?: {
  limits?: Partial<ProxyLimits>;
  fetchUpstream?: (url: string, limits: ProxyLimits) => Promise<FetchResult>;
  allowedOrigins?: string[];
}): (req: ProxyRequest, res: ProxyResponse) => Promise<void>;
