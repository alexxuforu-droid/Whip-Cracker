#!/usr/bin/env bash
# Build a production Whip Cracker overlay exe.
# Output: src-tauri/target/release/whip-cracker.exe
set -euo pipefail
cd "$(dirname "$0")"

echo "==> Building frontend (dist/)"
npm run build

echo "==> Building Rust release (this takes a while)"
cargo build --release --manifest-path src-tauri/Cargo.toml

echo "==> Done."
ls -la src-tauri/target/release/whip-cracker.exe

echo "==> Refreshing desktop shortcut"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/make-desktop-shortcut.ps1 || \
  echo "  (shortcut not refreshed - run scripts/make-desktop-shortcut.ps1 manually)"

echo "==> All done. Launch from the desktop shortcut 'Whip Cracker'."