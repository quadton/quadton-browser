#!/usr/bin/env python3
"""Smoke checks for a Quadton Browser Windows alpha package.

Checks the staged payload directory, the portable ZIP, and (optionally) the
NSIS installer without starting the browser or needing Windows.

Usage:
  verify_package.py --tree dist/quadton/payload
  verify_package.py --zip QuadtonBrowser-4.0.0-alpha.1-win64-portable.zip
  verify_package.py --zip ...zip --installer ...setup.exe
  verify_package.py --installer ...setup.exe
"""

from __future__ import annotations

import argparse
import configparser
import hashlib
import io
import re
import struct
import sys
import zipfile
from pathlib import Path

VERSION = "4.0.0-alpha.1"
INTERNAL_VERSION = "153.9.0"
ESR_DISPLAY_VERSION = "153.9.0esr"
EXPECTED_DISPLAY = f"Quadton Browser {VERSION} (based on Firefox {{ $version }}, {{ $bits }}-bit)"
APP_ID = "{ec8030f7-c20a-464f-9b0e-13a3a9e97384}"
WANTED_BRAND = "Quadton Browser"

CHECK_COUNT = 0
FAILURE_COUNT = 0


def check(condition: bool, message: str) -> bool:
    global CHECK_COUNT, FAILURE_COUNT
    CHECK_COUNT += 1
    if condition:
        print(f"  [PASS] {message}")
        return True
    FAILURE_COUNT += 1
    print(f"  [FAIL] {message}")
    return False


def section(title: str) -> None:
    print(f"\n== {title}")


class DirView:
    def __init__(self, root: Path):
        self.root = root

    def names(self) -> list[str]:
        return sorted(
            p.relative_to(self.root).as_posix()
            for p in self.root.rglob("*")
            if p.is_file()
        )

    def read(self, rel: str) -> bytes:
        return (self.root / rel).read_bytes()


class ZipView:
    def __init__(self, path: Path, prefix: str = ""):
        self.path = path
        self.zf = zipfile.ZipFile(path)
        self.prefix = prefix
        self.all_names = self.zf.namelist()

    def names(self) -> list[str]:
        out = []
        for n in self.all_names:
            if n.endswith("/"):
                continue
            if self.prefix and not n.startswith(self.prefix):
                continue
            out.append(n[len(self.prefix) :])
        return sorted(out)

    def read(self, rel: str) -> bytes:
        return self.zf.read(self.prefix + rel)

    def close(self) -> None:
        self.zf.close()


def detect_zip_prefix(zf: zipfile.ZipFile) -> str:
    names = [n for n in zf.namelist() if not n.endswith("/")]
    if "firefox.exe" in names:
        return ""
    candidates = {
        n.rsplit("/", 1)[0] + "/"
        for n in names
        if n.endswith("/firefox.exe") and n.count("/") == 1
    }
    if len(candidates) == 1:
        return candidates.pop()
    raise SystemExit(
        "ZIP has no firefox.exe at the root or inside one top-level folder: "
        + ", ".join(sorted(candidates))
    )


def pe_machine(data: bytes) -> int | None:
    if len(data) < 0x40 or data[:2] != b"MZ":
        return None
    e_lfanew = struct.unpack_from("<I", data, 0x3C)[0]
    if e_lfanew + 6 > len(data):
        return None
    if data[e_lfanew : e_lfanew + 4] != b"PE\0\0":
        return None
    return struct.unpack_from("<H", data, e_lfanew + 4)[0]


def read_omni(view, rel: str) -> tuple[list[str], zipfile.ZipFile]:
    data = view.read(rel)
    zf = zipfile.ZipFile(io.BytesIO(data))
    return zf.namelist(), zf


def find_entries(entries: list[str], suffix: str) -> list[str]:
    suffix = suffix.lstrip("/")
    return [n for n in entries if n.lstrip("/") == suffix or n.lstrip("/").endswith("/" + suffix)]


def verify_payload(view, label: str) -> None:
    section(f"{label}: payload")
    names = view.names()
    name_set = set(names)
    lower_names = {n.lower() for n in names}

    required = [
        "firefox.exe",
        "application.ini",
        "platform.ini",
        "omni.ja",
        "browser/omni.ja",
        "xul.dll",
        "dependentlibs.list",
        "defaults/pref/channel-prefs.js",
        "browser/VisualElements/VisualElements_150.png",
        "browser/VisualElements/VisualElements_70.png",
        "browser/VisualElements/PrivateBrowsing_150.png",
        "browser/VisualElements/PrivateBrowsing_70.png",
        "firefox.VisualElementsManifest.xml",
        "private_browsing.VisualElementsManifest.xml",
    ]
    missing = [n for n in required if n not in name_set]
    check(not missing, f"required files present ({len(required)} checked)" + (f"; missing: {missing}" if missing else ""))
    check(len(names) >= 35, f"file count is plausible ({len(names)} loose files)")

    exe = view.read("firefox.exe")
    check(pe_machine(exe) == 0x8664, "firefox.exe is a PE x86-64 executable (machine 0x8664)")

    # application.ini: internal Firefox identity stays compatible with AMO and
    # sites, while the visible name comes from branding.
    cfg = configparser.ConfigParser(interpolation=None, strict=False)
    cfg.read_string(view.read("application.ini").decode("utf-8", "replace"))
    app = cfg["App"] if cfg.has_section("App") else {}
    check(app.get("Name") == "Firefox", "application.ini Name stays Firefox for compatibility")
    check(app.get("CodeName") == WANTED_BRAND, "application.ini CodeName is Quadton Browser")
    check(app.get("Version") == INTERNAL_VERSION, f"application.ini internal Version is {INTERNAL_VERSION}")
    check(app.get("ID") == APP_ID, "application.ini ID is the Firefox AMO-compatible app ID")
    check(bool(re.fullmatch(r"\d{14}", app.get("BuildID", ""))), f"application.ini BuildID is set ({app.get('BuildID')})")
    check(not cfg.has_section("AppUpdate"), "application.ini has no AppUpdate section (updater disabled)")
    check(not cfg.has_section("Crash Reporter"), "application.ini has no Crash Reporter section (crash reporter disabled)")
    gecko_min = cfg["Gecko"].get("MinVersion", "") if cfg.has_section("Gecko") else ""
    check(gecko_min.startswith("153.9"), f"Gecko base version is 153.9.x ({gecko_min})")

    # Branding overlays that ship as plain files.
    manifest = view.read("firefox.VisualElementsManifest.xml").decode("utf-8", "replace")
    check("VisualElements_150.png" in manifest and "#1c1c1e" in manifest, "VisualElements manifest points at Quadton tile images")
    png = view.read("browser/VisualElements/VisualElements_150.png")
    check(png.startswith(b"\x89PNG\r\n\x1a\n"), "VisualElements_150.png is a PNG")

    def read_packed_pref(rel: str) -> bytes | None:
        # In the omni package format, application prefs are packed inside
        # browser/omni.ja at defaults/preferences/<name>. Check there first,
        # then fall back to loose files for flat/jar test layouts.
        for omni_rel in ("browser/omni.ja", "omni.ja"):
            try:
                omni_data = view.read(omni_rel)
            except KeyError:
                continue
            with zipfile.ZipFile(io.BytesIO(omni_data)) as oz:
                if rel in oz.namelist():
                    return oz.read(rel)
        for prefix in ("browser/", ""):
            try:
                return view.read(prefix + rel)
            except KeyError:
                pass
        return None

    prefs_bytes = read_packed_pref("defaults/preferences/firefox.js")
    if check(prefs_bytes is not None, "firefox.js default preferences are present (packed in browser/omni.ja)"):
        prefs = prefs_bytes.decode("utf-8", "replace")
        check(bool(re.search(r'pref\("browser\.startup\.homepage",\s*"about:newtab"\)', prefs)), "homepage pref points to about:newtab")
        check(bool(re.search(r'pref\("browser\.newtabpage\.enabled",\s*false\)', prefs)), "Firefox built-in newtab page is disabled")
        check(bool(re.search(r'pref\("browser\.aboutwelcome\.enabled",\s*false\)', prefs)), "Firefox about:welcome is disabled")
        check(bool(re.search(r'pref\("browser\.startup\.firstrunSkipsHomepage",\s*false\)', prefs)), "first run does not skip the homepage")

    brandprefs_bytes = read_packed_pref("defaults/preferences/firefox-branding.js")
    if check(brandprefs_bytes is not None, "firefox-branding.js default preferences are present (packed in browser/omni.ja)"):
        brandprefs = brandprefs_bytes.decode("utf-8", "replace")
        check(
            'pref("app.releaseNotesURL.aboutDialog", "about:blank")' in brandprefs,
            "about dialog release-notes link is disabled",
        )
        check(
            "quadton-browser/releases" in brandprefs and "mozilla.org" not in brandprefs,
            "branding prefs point at Quadton releases and contain no Firefox update URLs",
        )

    # We ship our own uninstaller and no Mozilla helper/updater/maintenance service.
    forbidden = [
        "uninstall/helper.exe",
        "updater.exe",
        "maintenanceservice.exe",
        "maintenanceservice_installer.exe",
    ]
    leftovers = [n for n in forbidden if n.lower() in lower_names]
    check(not leftovers, "no Mozilla helper, updater or maintenance service binaries" + (f"; found: {leftovers}" if leftovers else ""))

    # Inspect both omni.ja archives (standard zip files).
    omni_entries: list[str] = []
    archives = {}
    for rel in ("omni.ja", "browser/omni.ja"):
        entries, zf = read_omni(view, rel)
        archives[rel] = zf
        omni_entries.extend(entries)
    check(len(omni_entries) > 3000, f"omni.ja archives are populated ({len(omni_entries)} entries total)")

    def omni_read(entry: str) -> bytes:
        for zf in archives.values():
            if entry in zf.namelist():
                return zf.read(entry)
        raise KeyError(entry)

    # 1. quadton-start.html is packed in the browser chrome.
    start_entries = find_entries(omni_entries, "content/browser/quadton-start.html")
    check(bool(start_entries), "quadton-start.html is packed in browser/omni.ja")
    if start_entries:
        html = omni_read(start_entries[0]).decode("utf-8", "replace")
        check("Quadton Browser" in html and "v4.0.0-alpha.1" in html, "start page shows Quadton Browser alpha branding")
        check("Content-Security-Policy" in html and "<script" not in html.lower(), "start page is local-only with a CSP and no scripts")
        check("d3ward.github.io/toolz/adblock" in html and "addons.mozilla.org" in html, "start page links to AMO uBlock Origin and the adblock test")

    # 2. New-tab redirector points at our page.
    redirector_entries = find_entries(omni_entries, "AboutNewTabRedirector.sys.mjs")
    check(bool(redirector_entries), "AboutNewTabRedirector.sys.mjs is packed")
    if redirector_entries:
        redirector = omni_read(redirector_entries[0]).decode("utf-8", "replace")
        check(
            'chrome://browser/content/quadton-start.html' in redirector,
            "base about:newtab redirector uses chrome://browser/content/quadton-start.html",
        )

    # 3. About dialog version string and branding assets.
    about_ftl_entries = find_entries(omni_entries, "aboutDialog.ftl")
    check(bool(about_ftl_entries), "aboutDialog.ftl is packed")
    if about_ftl_entries:
        ftl = omni_read(about_ftl_entries[0]).decode("utf-8", "replace")
        check(EXPECTED_DISPLAY in ftl, f"about dialog shows: {EXPECTED_DISPLAY}")
        check("based on Firefox { $version }" in ftl, "about dialog pulls the ESR base from the $version argument")

    app_constants_entries = find_entries(omni_entries, "AppConstants.sys.mjs")
    if check(bool(app_constants_entries), "AppConstants.sys.mjs is packed"):
        constants = omni_read(app_constants_entries[0]).decode("utf-8", "replace")
        check(
            bool(re.search(r'MOZ_APP_VERSION_DISPLAY:\s*"' + re.escape(ESR_DISPLAY_VERSION) + r'"', constants)),
            f"about dialog version argument is {ESR_DISPLAY_VERSION}",
        )
        check(bool(re.search(r"IS_ESR:\s*true", constants)), "build reports itself as ESR")

    brand_ftl_entries = find_entries(omni_entries, "brand.ftl")
    check(bool(brand_ftl_entries), "brand.ftl is packed")
    if brand_ftl_entries:
        bftl = omni_read(brand_ftl_entries[0]).decode("utf-8", "replace")
        check("-brand-full-name = Quadton Browser" in bftl, "brand.ftl sets the full product name to Quadton Browser")
        check("-brand-short-name = Quadton Browser" in bftl, "brand.ftl sets the short product name to Quadton Browser")
        check("trademarkInfo" in bftl and "Firefox ESR" in bftl, "brand.ftl includes the ESR trademark note")

    brand_props_entries = [
        n for n in omni_entries if n.lstrip("/").split("/")[-1] == "brand.properties"
    ]
    check(bool(brand_props_entries), "brand.properties is packed")
    if brand_props_entries:
        bp = omni_read(brand_props_entries[0]).decode("utf-8", "replace")
        check("brandFullName=Quadton Browser" in bp and "brandShorterName=Quadton" in bp, "brand.properties has Quadton names")

    css_entries = find_entries(omni_entries, "branding/aboutDialog.css")
    if check(bool(css_entries), "Quadton aboutDialog.css is packed"):
        css = omni_read(css_entries[0]).decode("utf-8", "replace")
        check("Quadton Browser" in css and "#ffd740" in css.lower(), "about dialog CSS carries Quadton colours")
    wordmark_entries = find_entries(omni_entries, "branding/about-wordmark.svg")
    if check(bool(wordmark_entries), "Quadton about-wordmark.svg is packed"):
        wm = omni_read(wordmark_entries[0]).decode("utf-8", "replace")
        check("Quadton" in wm, "about wordmark uses the Quadton name")
    logo_entries = find_entries(omni_entries, "branding/about-logo.png")
    if check(bool(logo_entries), "Quadton about-logo.png is packed"):
        logo = omni_read(logo_entries[0])
        check(logo.startswith(b"\x89PNG\r\n\x1a\n"), "about logo is a PNG")

    for zf in archives.values():
        zf.close()


def verify_zip(path: Path) -> None:
    section(f"portable ZIP: {path.name} ({path.stat().st_size / 1024 / 1024:.1f} MiB)")
    zf = zipfile.ZipFile(path)
    bad = [
        n
        for n in zf.namelist()
        if n.startswith("/") or "\\" in n or ".." in Path(n).parts or re.match(r"^[A-Za-z]:", n)
    ]
    check(not bad, "ZIP entry paths are relative and safe" + (f"; bad: {bad[:3]}" if bad else ""))
    prefix = detect_zip_prefix(zf)
    bad_crc = zf.testzip()
    zf.close()
    check(bad_crc is None, "ZIP CRC check passes" + (f"; first bad entry: {bad_crc}" if bad_crc else ""))
    check(True, f"ZIP top-level folder: {prefix or '(none; files at root)'}")
    view = ZipView(path, prefix)
    try:
        verify_payload(view, f"ZIP {path.name}")
    finally:
        view.close()


def verify_tree(path: Path) -> None:
    section(f"payload directory: {path}")
    view = DirView(path)
    verify_payload(view, f"tree {path}")


def verify_installer(path: Path) -> None:
    section(f"installer: {path.name} ({path.stat().st_size / 1024 / 1024:.1f} MiB)")
    data = path.read_bytes()
    check(data[:2] == b"MZ", "installer is a Windows PE executable")
    check(pe_machine(data) is not None, "installer has a valid PE header")
    check(path.stat().st_size > 30 * 1024 * 1024, "installer is large enough to contain the browser payload")
    head = data[: 12 * 1024 * 1024]
    check(b"NullsoftInst" in head, "installer carries the NSIS signature")
    check(
        WANTED_BRAND.encode("utf-16le") in head or WANTED_BRAND.encode("ascii") in head,
        "installer header contains the Quadton Browser name",
    )
    check(
        VERSION.encode("utf-16le") in head or VERSION.encode("ascii") in head,
        f"installer header contains the version {VERSION}",
    )
    print(f"  SHA-256: {hashlib.sha256(data).hexdigest()}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--tree", type=Path, help="staged browser payload directory")
    parser.add_argument("--zip", type=Path, help="portable ZIP")
    parser.add_argument("--installer", type=Path, help="NSIS installer EXE")
    args = parser.parse_args()
    if not (args.tree or args.zip or args.installer):
        parser.error("pass at least one of --tree, --zip, --installer")

    print(f"Quadton Browser smoke check (version {VERSION}, ESR base {ESR_DISPLAY_VERSION})")
    if args.tree:
        verify_tree(args.tree)
    if args.zip:
        verify_zip(args.zip)
    if args.installer:
        verify_installer(args.installer)

    print(f"\nSummary: {CHECK_COUNT - FAILURE_COUNT}/{CHECK_COUNT} checks passed, {FAILURE_COUNT} failed")
    return 1 if FAILURE_COUNT else 0


if __name__ == "__main__":
    sys.exit(main())
