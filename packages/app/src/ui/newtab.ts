// New tab page (DOM view of the shell) with search, quick links and privacy stats.

import { h, clear, svgIcon } from './dom';
import type { Store } from '../state/store';
import { prettyUrl } from '../lib/url';

export interface NewTabHost {
  store: Store;
  theme(): 'light' | 'dark';
  search(text: string): void;
  navigate(url: string): void;
}

function monogram(title: string): string {
  const t = title.trim();
  return (t[0] || '?').toUpperCase();
}

export function renderNewTab(container: HTMLElement, host: NewTabHost, opts: { private: boolean }): void {
  clear(container);
  const state = host.store.state;
  const theme = host.theme();
  const dark = theme === 'dark';
  const stats = state.counters;

  const brand = h('div', { class: 'nt-brand' },
    h('img', { class: 'nt-wordmark-icon', src: '/brand/icon.svg', alt: '', width: 44, height: 44 }),
    h('img', { class: 'nt-wordmark', src: dark ? '/brand/wordmark.svg' : '/brand/wordmark-light.svg', alt: 'quadton', height: 36 }),
  );

  const input = h('input', {
    class: 'nt-search-input',
    type: 'text',
    placeholder: 'Search with DuckDuckGo or type an address',
    'aria-label': 'Search or enter an address',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
  });
  const form = h('form', { class: 'nt-search', role: 'search', onSubmit: (e: Event) => {
    e.preventDefault();
    const value = input.value.trim();
    if (!value) return;
    host.search(value);
  } },
    h('span', { class: 'nt-search-icon', html: svgIcon('search', 18) }),
    input,
    h('button', { class: 'nt-search-btn', type: 'submit' }, 'Search'),
  );

  const links = h('div', { class: 'nt-links' },
    ...state.quickLinks.map((q) =>
      h('a', {
        class: 'nt-link',
        href: q.url,
        onClick: (e: Event) => {
          e.preventDefault();
          host.navigate(q.url);
        },
      },
        h('span', { class: 'nt-link-badge', text: monogram(q.title) }),
        h('span', { class: 'nt-link-title', text: q.title }),
      ),
    ),
  );

  const bookmarks = state.bookmarks.slice(0, 4);
  const bookmarkRow = bookmarks.length
    ? h('div', { class: 'nt-section' },
        h('div', { class: 'nt-section-title' }, 'Bookmarks'),
        h('div', { class: 'nt-links' },
          ...bookmarks.map((b) =>
            h('a', {
              class: 'nt-link',
              href: b.url,
              title: b.url,
              onClick: (e: Event) => {
                e.preventDefault();
                host.navigate(b.url);
              },
            },
              h('span', { class: 'nt-link-badge alt', text: monogram(b.title || b.url) }),
              h('span', { class: 'nt-link-title', text: b.title || prettyUrl(b.url) }),
            ),
          ),
        ),
      )
    : null;

  const statBlock = h('div', { class: 'nt-stats' },
    h('div', { class: 'nt-stat' },
      h('span', { class: 'nt-stat-value', text: stats.blocked.toLocaleString() }),
      h('span', { class: 'nt-stat-label', text: 'Requests blocked' }),
    ),
    h('div', { class: 'nt-stat' },
      h('span', { class: 'nt-stat-value', text: host.store.compiledBlocklist().size.toLocaleString() }),
      h('span', { class: 'nt-stat-label', text: 'Domains on blocklist' }),
    ),
    h('div', { class: 'nt-stat' },
      h('span', { class: 'nt-stat-value', text: '0' }),
      h('span', { class: 'nt-stat-label', text: 'Cookies stored' }),
    ),
  );

  const privateNote = opts.private
    ? h('div', { class: 'nt-private' },
        h('span', { class: 'nt-private-icon', html: svgIcon('private', 16) }),
        h('span', { text: 'Private tab. Nothing on this tab is saved to history, bookmarks or site data.' }),
      )
    : null;

  const inner = h('div', { class: 'nt-inner' },
    privateNote,
    brand,
    h('p', { class: 'nt-tagline', text: 'Private by design. Rendered by Quadton.' }),
    form,
    links,
    bookmarkRow,
    statBlock,
    h('div', { class: 'nt-foot' },
      h('span', { text: 'Quadton Browser alpha' }),
      h('span', { class: 'nt-dot', text: '\u00b7' }),
      h('a', { href: 'quadton://gallery', onClick: (e: Event) => { e.preventDefault(); host.navigate('quadton://gallery'); } }, 'Gallery'),
      h('span', { class: 'nt-dot', text: '\u00b7' }),
      h('a', { href: 'quadton://settings', onClick: (e: Event) => { e.preventDefault(); host.navigate('quadton://settings'); } }, 'Settings'),
      h('span', { class: 'nt-dot', text: '\u00b7' }),
      h('a', { href: 'quadton://privacy', onClick: (e: Event) => { e.preventDefault(); host.navigate('quadton://privacy'); } }, 'Privacy report'),
    ),
  );

  container.appendChild(h('div', { class: 'newtab' }, inner));
  // Focus the search field on normal tabs without stealing focus on background tabs.
  window.setTimeout(() => {
    if (!opts.private && document.activeElement === document.body) input.focus();
  }, 0);
}
