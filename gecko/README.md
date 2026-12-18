# Quadton Browser on Gecko — Milestone 1

This branch (`gecko`) holds the first Gecko-based Quadton Browser alpha. It is built from the official Firefox ESR **153.9.0esr** source tarball and keeps Firefox's core UI layout, tabs, sidebar and extension platform. The `main` branch remains the web app and Tauri demo.

**Status:** Milestone 1 scaffolding and Windows build workflow. The alpha is **unsigned**. Nothing here is published; builds attach to a draft GitHub release and CI artifacts.

## What is in this branch

- `gecko/patches/` — two patches (< 10):
  - `0001-quadton-start-page.patch`: points the base `about:newtab` redirector at `chrome://browser/content/quadton-start.html`, packs the page in `browser/base/jar.mn`, and makes startup use the local page without Firefox's built-in newtab/welcome screens.
  - `0002-quadton-about-version.patch`: changes the About dialog version string to `Quadton Browser 4.0.0-alpha.1 (based on Firefox { $version }, { $bits }-bit)`. `$version` is Firefox ESR's display version, `153.9.0esr`.
- `gecko/start/quadton-start.html` — local start page (inline CSS/SVG, CSP, no scripts or network requests on load) with quick links and pointers to uBlock Origin on AMO and an adblock test.
- `gecko/branding/quadton/` — branding overlay copied over a copy of `browser/branding/official` at build time:
  - `configure.sh`: `MOZ_APP_DISPLAYNAME="Quadton Browser"` (quoted so the space is preserved)
  - `branding.nsi`, `locales/en-US/brand.ftl`, `locales/en-US/brand.properties`, `pref/firefox-branding.js`
  - `content/`: `q` icon, wordmark, About dialog CSS, generic PDF icon
  - generated `q` icons (`firefox.ico`, `firefox64.ico`, `newtab.ico`, `newwindow.ico`, `pbmode.ico`, `document.ico`, `document_pdf.ico`, `installer.ico`) and tile/default PNGs
- `gecko/scripts/gen-branding-assets.mjs` — dependency-free Node generator for the PNG/ICO assets above. The PNG/ICO files are not committed; the workflow runs this generator right after checkout (while Node is available):
  `node gecko/scripts/gen-branding-assets.mjs gecko/branding/quadton`
- `gecko/mozconfig.win64` — Tier-1 `x86_64-pc-windows-msvc` cross-build from Linux: `--enable-bootstrap`, `--enable-release`, `--enable-optimize`, debug symbols and tests off, updater / maintenance service / crash reporter / default-browser agent off. No LTO. `MOZ_OBJDIR=obj-quadton-win64`, `CARGO_BUILD_JOBS=3`.
- `gecko/installer/quadton-installer.nsi` — unsigned NSIS 3 per-user installer:
  - `RequestExecutionLevel user`, no elevation/UAC
  - installs to `%LOCALAPPDATA%\Programs\Quadton Browser`
  - Start Menu shortcut, optional Desktop shortcut
  - HKCU uninstall entry (`Software\Microsoft\Windows\CurrentVersion\Uninstall\QuadtonBrowser`)
  - uninstaller removes app files, shortcuts and HKCU registration; **keeps the browser profile**
- `gecko/scripts/package-alpha.sh` — cleans the staged Firefox tree, builds the portable ZIP, builds the NSIS installer and writes `SHA256SUMS`.
- `gecko/scripts/verify_package.py` — headless smoke checks for the staged tree, ZIP and installer.
- `.github/workflows/gecko-windows.yml` — manual (`workflow_dispatch`) Ubuntu 24.04 cross-build.

## Version and compatibility choices

- User-visible version: **v4.0.0-alpha.1** (installer, uninstall entry, shortcuts metadata, About dialog, start page, release title).
- Internal Firefox version stays **153.9.0** (`application.ini` `Version`), display version **153.9.0esr**, and the Firefox application ID / `MOZ_APP_NAME=firefox` / `MOZ_APP_BASENAME=Firefox` stay unchanged so AMO, site compatibility and profile paths behave like Firefox ESR.
- `application.ini` will show `Name=Firefox` and `CodeName=Quadton Browser`. Visible strings (About, menus, title bar, installer) come from the branding files and should show **Quadton Browser**.

## Build workflow

Trigger manually on the `gecko` branch (GitHub → Actions → **Gecko Windows alpha (M1)** → Run workflow), or:

```sh
gh workflow run gecko-windows.yml --ref gecko
```

The job:

1. Frees disk on the runner (removes preinstalled Android, .NET, Haskell, JVM, browser and toolcache packages) and adds 16 GB swap.
2. Downloads the ESR 153.9.0esr source tarball and verifies its SHA-512.
3. Applies the two patches, builds the `quadton` branding directory and copies the start page.
4. Installs Linux prerequisites (`msitools`, `nsis`, `zip`, etc.) and runs `./mach --no-interactive bootstrap --application-choice=browser`, then `rustup target add x86_64-pc-windows-msvc`.
5. Runs `./mach configure` (the `--enable-bootstrap` toolchain download gets the VS sysroot, Windows App SDK, `windows-rs` and clang toolchains) and `./mach build -j3`.
6. Stages `dist/firefox` with `make-package-internal`, deliberately skipping Mozilla's Windows-only NSIS/SFX installer step. A fallback to `mach package` tolerates that final step failing.
7. Packages the payload, portable ZIP and per-user NSIS installer, writes `SHA256SUMS`, and runs `verify_package.py`.
8. Uploads the three files as the CI artifact `quadton-browser-4.0.0-alpha.1-win64` (30 days), then creates or updates the **draft** release `v4.0.0-alpha.1` with them. It refuses to touch a release that is already published and never references `v3.0.0-alpha.1`.

The job timeout is 350 minutes (free GitHub jobs are hard-capped at 6 hours). If it cannot finish in time, the run log shows the last completed step and real timings; no paid runner is used.

### Measured run (2026-12-18, free `ubuntu-24.04` runner)

- Runner: 4 vCPU, 15 GiB RAM, 3 GiB zram + 16 GiB swapfile; disk 89 GB free before cleanup, 124 GB after cleanup, 87 GB after build.
- Whole job: **85 min 29 s** (16:19:31 to 17:45:00 UTC), inside the 350-minute timeout and the 6-hour free-runner cap.
- Main steps: cleanup 1:38, source download 0:05, extract 0:38, bootstrap 1:08, configure 1:57, build **76:01**, stage 0:30, package + smoke check 2:43, artifact upload 0:02, draft release 0:08. `/usr/bin/time -v` reported 299% CPU and 3.89 GB maximum RSS for the build.
- Package: payload 337 MB (53 loose files: prefs and most app content are inside `omni.ja`), portable ZIP 122.2 MiB, NSIS installer 88.7 MiB.
- Smoke check: **103/103 passed, 0 failed**. SHA-256: installer `a72a8e6b3c17789de8b6b8b98580196ee2d7d47354e195193d8ac1080ceb6026`, portable ZIP `eb45a4f6b6e2e0a05d89aff06bf37c2b1f6927ba4e7f4561853bc4ad6b21d586`.

## Outputs

On success the workflow produces:

- `QuadtonBrowser-4.0.0-alpha.1-win64-setup.exe` — unsigned per-user installer
- `QuadtonBrowser-4.0.0-alpha.1-win64-portable.zip` — extract the single folder and run `firefox.exe`
- `SHA256SUMS` — SHA-256 for both files

They are uploaded as CI artifacts and attached to the draft GitHub release `v4.0.0-alpha.1`.

## Local checks that do not need the full build

```sh
# Apply patches cleanly to pristine ESR 153.9.0esr source
patch -p1 --dry-run < gecko/patches/0001-quadton-start-page.patch
patch -p1 --dry-run < gecko/patches/0002-quadton-about-version.patch

# Rebuild and check branding assets
node gecko/scripts/gen-branding-assets.mjs gecko/branding/quadton

# Compile-check the installer with a dummy payload using NSIS 3
makensis -NOCD -DPAYLOAD_DIR=... -DOUTFILE=... gecko/installer/quadton-installer.nsi

# Check scripts
python3 -m py_compile gecko/scripts/verify_package.py
bash -n gecko/scripts/package-alpha.sh
```

## What still needs testing on Bunny's Windows PC

The build workflow cannot launch Windows. These remain manual tests:

1. Verify the SHA-256 of each downloaded file with `Get-FileHash ... -Algorithm SHA256` against `SHA256SUMS`.
2. Run the installer; confirm no UAC prompt; launch from the Start Menu; confirm the `q` icon, window/title text, local start page, no Firefox welcome/newtab screens.
3. Open Help → About; confirm `Quadton Browser 4.0.0-alpha.1 (based on Firefox 153.9.0esr, 64-bit)` and check for updates is absent.
4. Load real sites (example.com, Wikipedia, GitHub, plus your usual sites).
5. Install uBlock Origin from `addons.mozilla.org`, run the adblock test linked on the start page, and confirm ads/trackers are blocked.
6. Measure RAM in Task Manager (idle on start page and with a few normal sites). Gecko still uses hundreds of MB with normal sites; record numbers so the alpha notes can state them.
7. Uninstall from Windows Settings → Apps; confirm app folder, Start Menu/Desktop shortcuts and HKCU uninstall entry are removed; confirm the profile folder is kept.
8. Extract the portable ZIP to a clean folder and run `firefox.exe` directly.

Known alpha gaps: unsigned build (SmartScreen warning); no updater, maintenance service, crash reporter or default-browser agent; installer does not register default-browser capabilities or file associations; profile data lives under `%APPDATA%\Mozilla\Firefox` because the internal app name stays `firefox`; en-US and x64 only; no custom sidebar beyond keeping Firefox's sidebar.
