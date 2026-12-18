# Quadton Browser v4.0.0-alpha.1 (Gecko ESR 153.9.0)

**DRAFT — not published.** This is the first Gecko-based Quadton Browser alpha for Windows x64, built from the official Firefox ESR **153.9.0esr** source. It is **unsigned**.

## Downloads (draft assets)

- `QuadtonBrowser-4.0.0-alpha.1-win64-setup.exe` — per-user installer, no administrator rights needed
- `QuadtonBrowser-4.0.0-alpha.1-win64-portable.zip` — portable build; extract the folder and run `firefox.exe`
- `SHA256SUMS` — SHA-256 checksums for both files

Check a download in PowerShell:

```powershell
Get-FileHash .\QuadtonBrowser-4.0.0-alpha.1-win64-setup.exe -Algorithm SHA256
Get-Content .\SHA256SUMS
```

## SmartScreen and install steps

The installer is not signed, so Windows will warn you. This is expected for the alpha.

1. On the SmartScreen prompt **"Windows protected your PC"**, click **More info**, then **Run anyway**.
2. If your browser holds the download (Edge: **Keep** → **Show more** → **Keep anyway**), allow it first.
3. Run `QuadtonBrowser-4.0.0-alpha.1-win64-setup.exe`. It installs for the current user into `%LOCALAPPDATA%\Programs\Quadton Browser` and does not ask for UAC/admin rights.
4. Start **Quadton Browser** from the Start Menu.

## What is in this alpha

- Based on Firefox ESR 153.9.0esr, keeping Firefox's core layout, tabs, sidebar and WebExtension support.
- Branding: **Quadton Browser** name, yellow `q` icon, Quadton-coloured About dialog and a local **q** mark.
- Local start page at `about:newtab` / startup: no Firefox newtab or welcome screens, no network requests on load, quick links for real-site checks, uBlock Origin on addons.mozilla.org and an adblock test.
- Version shown in About and on the installer: **Quadton Browser 4.0.0-alpha.1 (based on Firefox 153.9.0esr, 64-bit)**.
- Uninstaller removes the app, shortcuts and HKCU registration; it keeps your browser profile.
- Disabled: Mozilla updater, maintenance service, crash reporter and default-browser agent. This alpha is updated manually.

## Compatibility note

AMO and websites see Firefox ESR 153.9.0 with the Firefox application ID and `MOZ_APP_NAME=firefox`, so add-ons such as uBlock Origin install normally. The profile folder is therefore `%APPDATA%\Mozilla\Firefox` (the same tree Firefox uses), and the executable is `firefox.exe` inside the Quadton install folder.

## Checks already done in CI (headless)

- Built and packaged on a free `ubuntu-24.04` runner (4 vCPU, 15 GiB RAM + 16 GiB swap). Whole job: 85 min 29 s. Firefox build: 76 min 01 s, 3.89 GB peak RSS. Disk: 89 GB free before cleanup, 124 GB after cleanup, 87 GB free after build.
- Source tarball SHA-512 verified against the pinned ESR 153.9.0esr hash.
- Two patches applied cleanly; no more than two patches used.
- Build completed and staged tree packaged.
- Portable ZIP CRC checked; required files, x64 PE executable, `application.ini`, preferences, `omni.ja` contents, About version string, `AppConstants` (ESR 153.9.0esr), start page, redirector and branding assets verified by `gecko/scripts/verify_package.py`.
- Installer carries the NSIS signature, Quadton Browser name and 4.0.0-alpha.1 version.
- `SHA256SUMS` checked in the artifact folder; CI artifacts uploaded.
- Headless smoke check result: **103/103 checks passed, 0 failed**.
- SHA-256: installer `a72a8e6b3c17789de8b6b8b98580196ee2d7d47354e195193d8ac1080ceb6026`; portable ZIP `eb45a4f6b6e2e0a05d89aff06bf37c2b1f6927ba4e7f4561853bc4ad6b21d586`.
- This release is a draft; nothing was published.

## Still to test on a Windows PC (alpha sign-off)

1. Run the installer (no UAC), open Quadton Browser and confirm the `q` icon, title, local start page and no Firefox welcome screens.
2. Open Help → About and confirm the version text shows the ESR 153.9.0esr base.
3. Load real sites (e.g. example.com, Wikipedia, GitHub and everyday sites).
4. Install uBlock Origin from addons.mozilla.org and confirm it blocks ads on the linked adblock test.
5. Record RAM use in Task Manager: idle on the start page and with a few normal sites. Gecko still uses hundreds of MB with normal sites.
6. Uninstall from Windows Settings → Apps; confirm app files, shortcuts and HKCU uninstall entry are gone and the profile is kept.
7. Extract the portable ZIP and run it directly.

## Known gaps

- Unsigned; SmartScreen warning is expected.
- No auto-update, crash reporter or maintenance service.
- Installer does not register default-browser capabilities or file associations.
- Profile data shares the Firefox profile tree because the internal app name stays `firefox`.
- en-US and Windows x64 only in Milestone 1.
- Firefox's sidebar is retained as-is; no custom Quadton sidebar yet.
