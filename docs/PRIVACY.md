# Privacy

Quadton Browser is built so that the browser itself collects nothing. This page states exactly what happens to data and what does not, including the parts that depend on where you host it.

## Short version

- No accounts, no sync, no analytics, no crash reporting, no advertising, no fingerprinting, no AI features.
- The app sends network requests only to its own `/api/proxy` endpoint for addresses you open, plus same-origin files (brand assets, stylesheets, scripts) and inline demo artwork.
- Everything the browser remembers is stored in `localStorage` on your device under the key `quadton.browser.v1`.
- Cookies are never stored. The fetch proxy drops every upstream header including `Set-Cookie` and never sends a `Cookie` header upstream.
- Private tabs write nothing to history, counters, zoom, permissions or bookmarks.

## What is stored on your device

| Data | Where | Cleared by |
| --- | --- | --- |
| Settings (theme, blocking, HTTPS-first, private-by-default, lazy images) | `localStorage` | Settings → Reset settings |
| Quick links (new tab shortcuts) | `localStorage` | not exposed in the UI yet (applies to defaults) |
| History entries (URL, title, time, visit count; max 600) | `localStorage` | History → Clear all history; Site data → Clear; Settings |
| Bookmarks (URL, title, time) | `localStorage` | Bookmarks → Remove; Site data is independent |
| Downloads list (URL, filename, size, type, status, time; max 100) | `localStorage` | Downloads → Clear downloads list |
| Privacy counters: global and per site (requests, blocked, blocked host names) | `localStorage` | Privacy report → Reset statistics; Site data → Clear |
| Zoom per site | `localStorage` | Site data → Clear; zoom chip → reset |
| Image permission per site (`allow` / `block`) | `localStorage` | Site data → Clear |
| Custom blocklist domains (up to 25,000) and update timestamp/source | `localStorage` | Settings → Reset blocklist |

Nothing is sent to a server, not even hashed. The benchmark view calculates everything in the page and sends nothing. If `localStorage` is unavailable or full, the app keeps working in memory for the current session.

There is no cookie jar to manage. A per-site "cookie" does not exist in v1 alpha.

## Private tabs

A private tab:

- does not add history entries;
- does not change privacy counters, zoom levels or permissions;
- keeps its downloaded file names out of the downloads list;
- keeps page state, loaded images and the style cache in memory only, and drops them when the tab closes.

Like every browser, a private tab shares the same network connection and the same in-memory session with normal tabs. It does not hide your IP address from sites or from the proxy host, and it does not protect against someone watching your network traffic.

## The fetch proxy

All external browsing goes through `GET /api/proxy?url=…`, implemented once in `server/proxy-core.mjs` and used by the local Node server and the Vercel function.

What the proxy refuses:

- anything other than GET;
- schemes other than `http:` and `https:`;
- credentials in URLs;
- ports other than 80 and 443;
- host names that are local (`localhost`, `*.local`, `*.internal`, `*.lan`, single-label names) or known cloud metadata names;
- private, loopback, link-local, CGNAT, multicast, reserved, documentation, IPv4-mapped, NAT64 and 6to4-embedded private IPv4 and IPv6 addresses, checked on the DNS answers and pinned for the connection;
- redirects to any of the above (every hop is re-validated, max 5);
- requests slower than 10 seconds;
- responses over 4 MB, or over 2 MB for text;
- content types outside the allowlist (scripts and plugin objects are never returned as pages; page `<script>` tags are parsed and skipped by the engine anyway);
- browser requests from origins other than the proxy's own host, localhost, or extra origins set in `QUADTON_ALLOWED_ORIGINS`.

What the proxy sends upstream: `DNT: 1`, `Sec-GPC: 1`, a fixed Quadton user agent, `accept-language: en;q=0.9`, `accept-encoding: identity`, and no cookies, no referer and no headers copied from your browser.

What comes back to the browser: only the normalized content type, length, no-store caching, `nosniff`, `no-referrer`, a sandboxing CSP, `cross-origin-resource-policy: same-origin`, and the final URL. Everything else the site sent is dropped.

What the proxy host can see: the site addresses you open, the time, and the server's own IP address (not yours). On Vercel, Vercel's standard request logs apply to the proxy function and to static app assets. Self-host `npm run proxy` behind your own reverse proxy if you do not want a third party to see proxy requests.

Honest limits:

- The proxy does not authenticate callers. Anyone who knows the URL can use it to fetch public web pages. It applies a best-effort in-memory rate limit per client address (300 requests per minute, `429 rate_limited`), which is per serverless instance and resets on cold starts. It is designed to protect private networks and limit casual abuse, not as a bandwidth quota. Add rate limiting at your hosting provider or reverse proxy before a busy public launch.
- Sites see the proxy's IP address, not yours. That is different from a VPN: it hides your device address from sites, but the proxy operator can see which sites you fetched.
- Blocking is per resource request the engine makes. It is a curated list, not a guarantee. Trackers on first-party domains or with different names are not blocked automatically.

## Blocking

- The bundled blocklist (`packages/app/src/lib/blocklist.ts`) contains under 200 curated domains in five categories: advertising, analytics, tracking, social trackers and fingerprinting. It matches the domain and all subdomains.
- When blocking is on, requests to those domains for stylesheets and images are stopped in the browser before any network call. Sites themselves are never blocked from being opened by you; if you type a tracker's address, it is treated as a normal navigation.
- Optional "Update from URL" fetches a hosts-format list through the proxy (AdAway default list first, then a small StevenBlack alternate), parses it locally and adds up to 25,000 domains. Only the domain names are kept, with the source URL and time. The list can be reset in Settings. If the list server is unreachable, the bundled list stays active.
- Each blocked request is counted per site, and the shield popover lists the host names blocked for the current site.
- Images can be blocked per site from the shield popover; history entries for a site, counters, zoom and permissions can be cleared individually from `quadton://sitedata` or `quadton://privacy`.

## Fingerprinting and browser features

- No JavaScript from pages runs in v1 alpha, which removes the usual canvas, WebGL, audio and font fingerprinting channels from page code.
- The shell does not expose page-level APIs to content; engine documents are plain data structures without network or storage access.
- The shell does not collect device identifiers, screen size, fonts or language lists.

## Children and sensitive data

The browser does not create profiles, does not sell data and has no business model that depends on user data. Because history and counters are stored locally, treat a shared device profile like a shared notebook: clear history and site data before handing it over, or use private tabs.

## Changes

This page describes version 1.0.0-alpha.1. If a future version adds a feature that changes these statements (for example opt-in sync or sandboxed script execution), this document and the README will be updated in the same change.
