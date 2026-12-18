#!/usr/bin/env bash
# package-alpha.sh - turn a staged Firefox dist/firefox tree into the Quadton
# Windows alpha payload, portable ZIP, NSIS per-user installer and SHA256SUMS.
#
# Usage:
#   gecko/scripts/package-alpha.sh <staged-firefox-dir> <output-dir>
#
# Environment:
#   ICON       path to the installer icon (default: gecko/branding/quadton/installer.ico)
#   SKIP_NSIS  set to 1 to skip the installer and only build the portable ZIP
#
# Needs: zip, python3, makensis (unless SKIP_NSIS=1), sha256sum.

set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <staged-firefox-dir> <output-dir>" >&2
  exit 2
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC_DIR="$(cd "$1" && pwd)"
OUT_DIR="$2"
VERSION="4.0.0-alpha.1"
TOP_NAME="QuadtonBrowser-${VERSION}-win64"
ZIP_NAME="${TOP_NAME}-portable.zip"
INSTALLER_NAME="${TOP_NAME}-setup.exe"
ICON="${ICON:-$REPO_ROOT/gecko/branding/quadton/installer.ico}"
NSIS_SCRIPT="$REPO_ROOT/gecko/installer/quadton-installer.nsi"
VERIFY_SCRIPT="$REPO_ROOT/gecko/scripts/verify_package.py"

if [ ! -f "$SRC_DIR/firefox.exe" ] || [ ! -f "$SRC_DIR/application.ini" ]; then
  echo "error: $SRC_DIR does not look like a staged Firefox package" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
STAGE_PARENT="$OUT_DIR/stage"
STAGE="$STAGE_PARENT/$TOP_NAME"

rm -rf "$STAGE_PARENT"
mkdir -p "$STAGE"
cp -a "$SRC_DIR/." "$STAGE/"

# Milestone 1 uses our own uninstaller and disables Mozilla update services.
# Drop any helper binaries left by the upstream packaging manifest so the
# portable ZIP and installer contain no Mozilla helper/uninstaller.
rm -rf "$STAGE/uninstall"
rm -f "$STAGE/updater.exe" \
      "$STAGE/maintenanceservice.exe" \
      "$STAGE/maintenanceservice_installer.exe" \
      "$STAGE/default-browser-agent.exe"

echo "== Staged payload: $STAGE"
du -sh "$STAGE"

# Portable ZIP with a single top-level folder so extracting is clean.
rm -f "$OUT_DIR/$ZIP_NAME"
( cd "$STAGE_PARENT" && zip -q -r -9 "$OUT_DIR/$ZIP_NAME" "$TOP_NAME" )
echo "== Portable ZIP: $OUT_DIR/$ZIP_NAME ($(du -h "$OUT_DIR/$ZIP_NAME" | cut -f1))"

if [ "${SKIP_NSIS:-0}" != "1" ]; then
  if ! command -v makensis >/dev/null 2>&1; then
    echo "error: makensis not found (install nsis or set SKIP_NSIS=1)" >&2
    exit 1
  fi
  if [ ! -f "$ICON" ]; then
    echo "error: installer icon not found: $ICON" >&2
    exit 1
  fi
  rm -f "$OUT_DIR/$INSTALLER_NAME"
  echo "== Building NSIS installer with $(makensis -VERSION)"
  makensis -V2 -NOCD \
    -DPAYLOAD_DIR="$STAGE" \
    -DOUTFILE="$OUT_DIR/$INSTALLER_NAME" \
    -DICON="$ICON" \
    "$NSIS_SCRIPT"
  echo "== Installer: $OUT_DIR/$INSTALLER_NAME ($(du -h "$OUT_DIR/$INSTALLER_NAME" | cut -f1))"
fi

# Checksums are relative to the download folder.
(
  cd "$OUT_DIR"
  if [ -f "$INSTALLER_NAME" ]; then
    sha256sum "$INSTALLER_NAME" "$ZIP_NAME" > SHA256SUMS
  else
    sha256sum "$ZIP_NAME" > SHA256SUMS
  fi
)
echo "== SHA256SUMS"
cat "$OUT_DIR/SHA256SUMS"
( cd "$OUT_DIR" && sha256sum -c SHA256SUMS )

echo "== Smoke checks"
if [ -f "$OUT_DIR/$INSTALLER_NAME" ]; then
  python3 "$VERIFY_SCRIPT" --tree "$STAGE" --zip "$OUT_DIR/$ZIP_NAME" --installer "$OUT_DIR/$INSTALLER_NAME"
else
  python3 "$VERIFY_SCRIPT" --tree "$STAGE" --zip "$OUT_DIR/$ZIP_NAME"
fi
