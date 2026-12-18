# Quadton Browser v3.0.0-alpha.1

This is the Rust engine cutover release for Quadton Browser. The web app on
<https://quadton-browser.vercel.app> and the desktop app now run the Rust engine, Rust networking and Rust privacy layer.

## What is new

- **Rust engine**: HTML parsing, CSS cascade, layout, paint and RGBA rasterisation live in `crates/quadton-*`. The same pipeline is built natively for desktop and to WebAssembly for the web demo.
- **Rust proxy**: the production `/api/proxy` endpoint is the Rust `quadton-net` / `quadton-privacy` function. It blocks private, loopback and reserved addresses after DNS resolution, re-checks redirects, strips cookies and referer, and enforces size, type and port limits.
- **QuickJS page scripts**: page JavaScript runs in QuickJS through `rquickjs`, natively on desktop and through WebAssembly in the web demo. Pages get DOM bindings, events, timers, public `fetch`/XHR through the privacy layer, relayout/repaint and a watchdog for runaway scripts.
- **Tauri desktop app**: the desktop shell uses a UI-only TypeScript frontend and calls Rust over Tauri IPC. It has tabs, omnibox, find, private tabs, history, bookmarks and settings in a local SQLite store, with the native Rust engine and Rust networking.
- **TypeScript extensions**: extensions stay TypeScript and run in one sandboxed Web Worker per extension with explicit permissions (`commands`, `contentStyles`, `storage`, `network`, `tabs`). The sample "Reading Tint" extension adds a toolbar command that injects a warm page tint; its state persists across reload in the web app. Extension network fetch goes through `/api/proxy` on the web and through Rust privacy checks on desktop.
- **Web demo**: try the engine and QuickJS login sample at <https://quadton-browser.vercel.app/wasm-demo.html>.

## Installers

The draft release includes Tauri bundles built by GitHub Actions for:

- **Windows**: `.msi` and NSIS `-setup.exe` installers (x64).
- **macOS**: `.dmg` installer (built on GitHub's current macOS runner; see the architecture in the file name).
- **Linux**: `.deb` package and `.AppImage` (x64).

The installers are **unsigned**. Windows SmartScreen and macOS Gatekeeper will warn on first launch. On macOS, right-click the app and choose Open, or allow it in System Settings. Linux may need `chmod +x` on the AppImage. Desktop extension storage is in memory for the session only in this release.

## Known limits

- The installers are unsigned.
- Quadton does not bypass Cloudflare or other bot challenges and does not offer a challenge-solving service.
- The desktop app is built and tested in CI, but it has not yet been run in a real desktop window on a screen.
- Page scripts, CSS, layout, forms and media support are useful for static pages and demos, not a full replacement for a mainstream browser engine. No form submission, video, audio or embedded frames yet.
- Extensions run in a Web Worker sandbox, not on QuickJS. There is no extension store or installer UI yet.
- The web app is a static demo shell with a proxy; the fetch proxy is not a VPN or anonymity service, and it does not authenticate callers.

## Privacy model

- No telemetry, accounts, cookies stored or paid APIs.
- Every network request is GET only, public http(s) only, standard ports only, with no URL credentials.
- Private, loopback, link-local, CGNAT, multicast and reserved addresses are blocked after DNS lookup; redirects are re-validated.
- Upstream responses are filtered through a strict content-type allowlist and size caps; cookies and referer are never forwarded.
- Private desktop tabs do not write history or bookmarks.
- Extensions have no direct network or OS access; their fetch calls go through the privacy layer.

## Checks

- Node lint, typecheck, engine tests (187), extension tests (9), build, WASM smoke check and benchmark smoke run.
- Rust fmt, clippy, workspace tests, generated contract check, wasm32 build and proxy binary build.
- Tauri desktop build without installers in CI on every change; installers are built by the release workflow for Windows, macOS and Linux.
- Production cutover checks by the maintainers: main app load, WASM worker render, QuickJS scripts and production `/api/proxy`. See the milestone 6 report.
