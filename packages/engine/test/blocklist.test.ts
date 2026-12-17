import { describe, expect, it } from 'vitest';
import {
  BUNDLED_BLOCKLIST,
  BLOCKLIST_VERSION,
  CATEGORY_LABELS,
  compileBlocklist,
  hostnameOf,
  matchBlocklist,
  parseBlocklist,
} from '../../app/src/lib/blocklist';

describe('curated blocklist', () => {
  it('is non-trivial and has no duplicate domains', () => {
    expect(BUNDLED_BLOCKLIST.length).toBeGreaterThan(100);
    const unique = new Set(BUNDLED_BLOCKLIST.map((e) => e.domain));
    expect(unique.size).toBe(BUNDLED_BLOCKLIST.length);
    expect(BLOCKLIST_VERSION).toMatch(/^\d{4}\.\d{2}$/);
  });

  it('contains well known trackers across categories', () => {
    const compiled = compileBlocklist();
    expect(matchBlocklist('doubleclick.net', compiled)).toEqual({ domain: 'doubleclick.net', category: 'ads' });
    expect(matchBlocklist('www.google-analytics.com', compiled)).toEqual({ domain: 'google-analytics.com', category: 'analytics' });
    expect(matchBlocklist('static.ads-twitter.com', compiled)).toEqual({ domain: 'static.ads-twitter.com', category: 'social' });
    expect(matchBlocklist('ads-twitter.com', compiled)).toEqual({ domain: 'ads-twitter.com', category: 'social' });
    expect(matchBlocklist('fpjs.io', compiled)?.category).toBe('fingerprinting');
    expect(matchBlocklist('connect.facebook.net', compiled)?.category).toBe('social');
    for (const entry of BUNDLED_BLOCKLIST) {
      expect(CATEGORY_LABELS[entry.category]).toBeTruthy();
    }
  });

  it('matches subdomains but not lookalike domains', () => {
    const compiled = compileBlocklist();
    expect(matchBlocklist('a.b.doubleclick.net', compiled)?.domain).toBe('doubleclick.net');
    expect(matchBlocklist('notdoubleclick.net', compiled)).toBeNull();
    expect(matchBlocklist('doubleclick.net.example.com', compiled)).toBeNull();
    expect(matchBlocklist('example.com', compiled)).toBeNull();
    expect(matchBlocklist('', compiled)).toBeNull();
    expect(matchBlocklist('DOUBLECLICK.NET.', compiled)?.domain).toBe('doubleclick.net');
  });

  it('merges custom domains and labels them as custom', () => {
    const compiled = compileBlocklist(['tracker.example.org', 'https://bad.example', 'doubleclick.net', '']);
    expect(compiled.domains.has('tracker.example.org')).toBe(true);
    expect(compiled.domains.has('doubleclick.net')).toBe(true);
    expect(compiled.categories.get('doubleclick.net')).toBe('ads');
    expect(matchBlocklist('sub.tracker.example.org', compiled)).toEqual({ domain: 'tracker.example.org', category: 'custom' });
    expect(compiled.size).toBe(BUNDLED_BLOCKLIST.length + 1);
  });
});

describe('parseBlocklist', () => {
  it('parses hosts files, plain lists and comments', () => {
    const text = [
      '# comment line',
      '! adblock style comment',
      '0.0.0.0 ads.example.com',
      '127.0.0.1 tracker.example.net  # trailing comment',
      '::1 ipv6.example.org',
      'plain.example.org',
      '*.wild.example.org',
      '.dot.example.org',
      '0.0.0.0 localhost',
      '0.0.0.0 0.0.0.0',
      'bad line with too many words here',
      'not a domain!',
      '',
    ].join('\n');
    const out = parseBlocklist(text);
    expect(out).toContain('ads.example.com');
    expect(out).toContain('tracker.example.net');
    expect(out).toContain('ipv6.example.org');
    expect(out).toContain('plain.example.org');
    expect(out).toContain('wild.example.org');
    expect(out).toContain('dot.example.org');
    expect(out).not.toContain('localhost');
    expect(out).not.toContain('0.0.0.0');
    expect(out).not.toContain('bad');
    expect(out.length).toBe(6);
  });

  it('deduplicates and lowercases', () => {
    const out = parseBlocklist('0.0.0.0 ADS.Example.com\nads.example.com\nADS.EXAMPLE.COM\n');
    expect(out).toEqual(['ads.example.com']);
  });

  it('handles empty input and CRLF', () => {
    expect(parseBlocklist('')).toEqual([]);
    expect(parseBlocklist('\r\n# only comments\r\n')).toEqual([]);
    expect(parseBlocklist('0.0.0.0 a.example.com\r\n0.0.0.0 b.example.com\r\n')).toEqual(['a.example.com', 'b.example.com']);
  });
});

describe('hostnameOf', () => {
  it('extracts hosts from URLs', () => {
    expect(hostnameOf('https://Example.com:443/path')).toBe('example.com');
    expect(hostnameOf('http://user:pass@sub.example.org/x')).toBe('sub.example.org');
    expect(hostnameOf('http://[::1]:8080/')).toBe('[::1]');
    expect(hostnameOf('quadton://settings')).toBe('');
    expect(hostnameOf('not a url')).toBe('');
  });
});
