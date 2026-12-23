#!/usr/bin/env bash
# Build a self-contained Electron AppImage for known-host.
# Usage: ELECTRON_DIST=/path/to/electron/dist ./build-appimage.sh
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

ROOT="$(pwd)"
VERSION="$(node -p "require('./package.json').version")"
OUT="$ROOT/dist/known-host-${VERSION}-x86_64.AppImage"
APPDIR="$ROOT/.appdir"
APP_NAME="known-host"
ELECTRON_DIST="${ELECTRON_DIST:-$ROOT/node_modules/electron/dist}"
TOOL="${APPIMAGETOOL:-$ROOT/.cache/appimagetool-x86_64.AppImage}"
ICON="$ROOT/packaging/known-host.png"

say() { printf '\033[1;36m▸ %s\033[0m\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[ -x "$ELECTRON_DIST/electron" ] || die "Electron not found at $ELECTRON_DIST/electron. Run 'npm install' or set ELECTRON_DIST."
[ -f "$ICON" ] || die "Icon missing: $ICON"
for f in package.json server.mjs LICENSE NOTICE electron/main.cjs electron/preload.cjs electron/icon.png \
         packaging/AppRun packaging/known-host.desktop; do
  [ -f "$f" ] || die "Missing $f"
done

say "Cleaning build directory"
rm -rf "$APPDIR"
mkdir -p "$ROOT/dist" "$APPDIR/usr/share/applications" \
         "$APPDIR/usr/share/icons/hicolor/512x512/apps" \
         "$APPDIR/usr/share/licenses/$APP_NAME"

say "Copying Electron $(cat "$ELECTRON_DIST/version")"
APP_DIR="$APPDIR/usr/lib/$APP_NAME"
mkdir -p "$APP_DIR"
cp -a "$ELECTRON_DIST/." "$APP_DIR/"
rm -f "$APP_DIR/resources/default_app.asar"
[ -f "$APP_DIR/electron" ] || die "Electron binary missing"
mv "$APP_DIR/electron" "$APP_DIR/$APP_NAME"
chmod 755 "$APP_DIR/$APP_NAME"
# The app is Arabic/English; keep those Chromium locale packs only.
if [ -d "$APP_DIR/locales" ]; then
  find "$APP_DIR/locales" -type f ! -name 'ar.pak' ! -name 'en-US.pak' -delete
fi

say "Copying known-host"
APP_ROOT="$APP_DIR/resources/app"
mkdir -p "$APP_ROOT"
cp package.json server.mjs LICENSE NOTICE "$APP_ROOT/"
cp -R electron lib public "$APP_ROOT/"
cp LICENSE NOTICE "$APPDIR/usr/share/licenses/$APP_NAME/"

say "Writing AppRun, desktop entry and icons"
cp packaging/AppRun "$APPDIR/AppRun"
chmod 755 "$APPDIR/AppRun"
cp packaging/known-host.desktop "$APPDIR/$APP_NAME.desktop"
cp packaging/known-host.desktop "$APPDIR/usr/share/applications/$APP_NAME.desktop"
cp "$ICON" "$APPDIR/$APP_NAME.png"
cp "$ICON" "$APPDIR/.DirIcon"
cp "$ICON" "$APPDIR/usr/share/icons/hicolor/512x512/apps/$APP_NAME.png"

if command -v desktop-file-validate >/dev/null 2>&1; then
  desktop-file-validate "$APPDIR/$APP_NAME.desktop"
fi

if [ ! -x "$TOOL" ]; then
  say "Downloading appimagetool"
  mkdir -p "$(dirname "$TOOL")"
  curl -fsSL -o "$TOOL" \
    https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage
  chmod +x "$TOOL"
fi

chmod -R a+rX "$APPDIR"
say "Packing $OUT"
# APPIMAGE_EXTRACT_AND_RUN lets appimagetool run even when /dev/fuse is unavailable.
ARCH=x86_64 VERSION="$VERSION" APPIMAGE_EXTRACT_AND_RUN=1 \
  "$TOOL" --no-appstream "$APPDIR" "$OUT"
chmod 755 "$OUT"

say "Done"
ls -lh "$OUT"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$OUT" > "$OUT.sha256"
  cat "$OUT.sha256"
fi
