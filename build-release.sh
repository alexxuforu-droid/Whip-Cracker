#!/usr/bin/env bash
# Build a production Whip Cracker overlay exe.
#   bash build-release.sh            → exe + desktop shortcut
#   bash build-release.sh --installer → also builds the NSIS installer
#                                      (desktop shortcut guaranteed via hooks.nsh)
# Output: src-tauri/target/release/whip-cracker.exe
set -euo pipefail
cd "$(dirname "$0")"

echo "==> Generating icons"
node scripts/gen-icons.mjs

echo "==> Building frontend (dist/)"
npm run build

echo "==> Building Rust release (this takes a while)"
cargo build --release --manifest-path src-tauri/Cargo.toml

EXE="src-tauri/target/release/whip-cracker.exe"
echo "==> Done."
ls -la "$EXE"

echo "==> Refreshing desktop shortcut"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/make-desktop-shortcut.ps1 || \
  echo "  (shortcut not refreshed - run scripts/make-desktop-shortcut.ps1 manually)"

if [ "${1:-}" = "--installer" ]; then
  echo "==> Building NSIS installer (desktop shortcut guaranteed by hooks.nsh)"
  npm run tauri build
fi

echo "==> All done. Launch from the desktop shortcut 'Whip Cracker'."
