// Bundled tracker/ad blocklist, hosts-list parsing and domain matching.
// Pure data + functions: no DOM access, safe to unit test and reuse.

export type BlockCategory = 'ads' | 'analytics' | 'trackers' | 'social' | 'fingerprinting';

export interface BlockEntry {
  domain: string;
  category: BlockCategory;
}

function list(category: BlockCategory, domains: string[]): BlockEntry[] {
  return domains.map((domain) => ({ domain, category }));
}

/** Curated, small blocklist shipped with the browser (first category wins on duplicates). */
export const BUNDLED_BLOCKLIST: BlockEntry[] = dedupe([
  ...list('ads', [
    'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adservice.google.com', 'adnxs.com',
    'adsrvr.org', 'rubiconproject.com', 'pubmatic.com', 'openx.net', 'casalemedia.com', 'criteo.com',
    'criteo.net', 'taboola.com', 'outbrain.com', 'amazon-adsystem.com', 'adroll.com',
    'bidswitch.net', 'contextweb.com', 'indexww.com', 'mathtag.com', 'media.net', 'mgid.com', 'outbrainimg.com',
    'revcontent.com', 'sharethrough.com', 'smartadserver.com', 'spotxchange.com', 'teads.tv', 'tremorhub.com',
    'yieldmo.com', 'zemanta.com', '33across.com', 'adform.net', 'adition.com', 'admob.com', 'applovin.com',
    'inmobi.com', 'mopub.com', 'flashtalking.com', 'simpli.fi', 'sovrn.com', 'gumgum.com', 'districtm.io',
    'loopme.me', 'triplelift.com', 'undertone.com', 'advertising.com', 'aolads.com', 'adsafeprotected.com',
    'adcolony.com', 'tapjoy.com', 'vungle.com', 'chartboost.com', 'supersonicads.com', 'inner-active.mobi',
    'popads.net', 'propellerads.com', 'adcash.com', 'exoclick.com', 'juicyads.com', 'trafficjunky.com',
    'onclickads.net', 'clickadu.com', 'hilltopads.net', 'adsterra.com', 'bidvertiser.com', 'adblade.com',
    'adroll.com', 'ads.yahoo.com', 'adtech.yahooinc.com', 'yieldmanager.com', 'rightmedia.net',
  ]),
  ...list('analytics', [
    'google-analytics.com', 'googletagmanager.com', 'scorecardresearch.com', 'quantserve.com', 'comscore.com',
    'hotjar.com', 'mixpanel.com', 'segment.io', 'segment.com', 'amplitude.com', 'heap.io', 'heapanalytics.com',
    'fullstory.com', 'clarity.ms', 'mouseflow.com', 'luckyorange.com', 'inspectlet.com', 'statcounter.com',
    'chartbeat.com', 'parsely.com', 'newrelic.com', 'nr-data.net', 'bugsnag.com', 'sentry.io',
    'datadoghq.com', 'loggly.com', 'kissmetrics.com', 'omniture.com', '2o7.net', 'omtrdc.net', 'demdex.net',
    'everesttech.net', 'adobedtm.com', 'matomo.cloud', 'plausible.io', 'umami.is', 'clicky.com',
    'getclicky.com', 'quantcast.com', 'quantcount.com', 'adobedc.net', 'branch.io', 'appsflyer.com',
    'adjust.com', 'kochava.com', 'singular.net', 'onesignal.com', 'pushwoosh.com', 'airship.com',
    'braze.com', 'iterable.com', 'klaviyo.com', 'optimizely.com', 'vwo.com', 'crazyegg.com', 'sessioncam.com',
  ]),
  ...list('trackers', [
    'bluekai.com', 'krxd.net', 'exelator.com', 'addthis.com', 'sharethis.com', 'tapad.com', 'bidr.io',
    'agkn.com', 'rlcdn.com', 'crwdcntrl.net', 'lijit.com', 'adsymptotic.com', 'matomo.org', 'digilant.com',
    'turn.com', 'mediamath.com', 'thetradedesk.com', 'adsrvr.org', 'zeotap.com', 'id5-sync.com', 'crtt.com',
    'adsafeprotected.com', 'doubleverify.com', 'moatads.com', 'integralads.com', 'iasds01.com',
  ]),
  ...list('social', [
    'facebook.net', 'connect.facebook.net', 'pixel.facebook.com', 'an.facebook.com', 'analytics.tiktok.com',
    'analytics.tiktokv.com', 'business-api.tiktok.com', 'ads.tiktok.com', 'ads-twitter.com', 'static.ads-twitter.com',
    'analytics.twitter.com', 'ads.linkedin.com', 'px.ads.linkedin.com', 'snap.licdn.com', 'ct.pinterest.com',
    'log.pinterest.com', 'alb.reddit.com', 'events.reddit.com', 'sc-static.net', 'tr.snapchat.com',
    'ads.pinterest.com', 'business.facebook.com', 'ads.instagram.com', 'ads-api.twitter.com',
  ]),
  ...list('fingerprinting', [
    'fingerprintjs.com', 'fpjs.io', 'deviceatlas.com', 'maxmind.com', 'sift.com', 'siftscience.com',
    'threatmetrix.com', 'iovation.com', 'perimeterx.net', 'px-cloud.net', 'datadome.co', 'arkoselabs.com',
    'mc.yandex.ru', 'metrika.yandex.ru', 'an.yandex.ru', 'top-fwz1.mail.ru', 'rating.gemius.com',
  ]),
]);

function dedupe(entries: BlockEntry[]): BlockEntry[] {
  const seen = new Set<string>();
  const out: BlockEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.domain)) continue;
    seen.add(entry.domain);
    out.push(entry);
  }
  return out;
}

export const BLOCKLIST_VERSION = '2026.12';

/** Parse a hosts-format or plain-domain list. Returns normalized domains. */
export function parseBlocklist(text: string): string[] {
  const out = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').replace(/!.*$/, '').trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    let candidates: string[];
    if (parts.length > 1 && /^(0\.0\.0\.0|127\.0\.0\.1|::|::1|0\.0\.0\.0\.0\.0\.0\.0)$/.test(parts[0])) {
      candidates = parts.slice(1);
    } else if (parts.length === 1) {
      candidates = parts;
    } else {
      continue; // Not a hosts line and not a single domain.
    }
    for (const c of candidates) {
      const domain = normalizeDomain(c);
      if (domain) out.add(domain);
    }
  }
  return [...out];
}

function normalizeDomain(input: string): string | null {
  let d = input.trim().toLowerCase();
  d = d.replace(/^\*\./, '').replace(/^\.+/, '').replace(/\.+$/, '');
  if (!d || d.length > 253) return null;
  if (d === 'localhost' || d.includes('/') || d.includes(':') || /\s/.test(d)) return null;
  if (/^\d+(\.\d+)+$/.test(d)) return null; // bare IP addresses are not domains
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) return null;
  return d;
}

export interface CompiledBlocklist {
  readonly domains: Set<string>;
  readonly categories: Map<string, BlockCategory | 'custom'>;
  readonly size: number;
}

/** Combine bundled entries with extra custom domains into a matcher. */
export function compileBlocklist(extraDomains: Iterable<string> = []): CompiledBlocklist {
  const domains = new Set<string>();
  const categories = new Map<string, BlockCategory | 'custom'>();
  for (const entry of BUNDLED_BLOCKLIST) {
    domains.add(entry.domain);
    categories.set(entry.domain, entry.category);
  }
  for (const d of extraDomains) {
    const norm = normalizeDomain(d);
    if (norm) {
      domains.add(norm);
      if (!categories.has(norm)) categories.set(norm, 'custom');
    }
  }
  return { domains, categories, size: domains.size };
}

/**
 * Return the blocklist rule that matches `hostname`, or null.
 * A rule matches the domain itself and every subdomain.
 */
export function matchBlocklist(hostname: string, blocklist: CompiledBlocklist): { domain: string; category: BlockCategory | 'custom' } | null {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  let candidate = host;
  for (;;) {
    if (blocklist.domains.has(candidate)) {
      return { domain: candidate, category: blocklist.categories.get(candidate) ?? 'custom' };
    }
    const dot = candidate.indexOf('.');
    if (dot === -1) return null;
    candidate = candidate.slice(dot + 1);
  }
}

/** Extract the host name of a URL for blocking decisions. */
export function hostnameOf(url: string): string {
  const m = /^https?:\/\/([^/?#]+)/i.exec(url.trim());
  if (!m) return '';
  const authority = m[1].split('@').pop() ?? '';
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    return end === -1 ? authority.toLowerCase() : authority.slice(0, end + 1).toLowerCase();
  }
  return (authority.split(':')[0] ?? '').toLowerCase();
}

export const CATEGORY_LABELS: Record<BlockCategory | 'custom', string> = {
  ads: 'Advertising',
  analytics: 'Analytics',
  trackers: 'Tracking',
  social: 'Social trackers',
  fingerprinting: 'Fingerprinting',
  custom: 'Custom list',
};
