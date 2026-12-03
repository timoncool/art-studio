#!/bin/bash
# Builds the Art Studio .dmg for Apple silicon, signed ad hoc. Engines and models are downloaded in the app
# ("First run"); the bundle carries only the frontend.
set -euo pipefail

# The repository toolchain file selects Windows MSVC. Use the host toolchain for Unix bundles.
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-stable}"

root="$(cd "$(dirname "$0")/.." && pwd)"
staging="$root/desktop/src-tauri/staging"
release_staging=
if [ "$#" -ne 0 ]; then
  if [ "$#" -ne 2 ] || [ "$1" != "--stage" ] || [ ! -d "$2" ] || [ -L "$2" ]; then
    echo "Usage: $0 [--stage <existing-directory>]" >&2
    exit 1
  fi
  release_staging="$(cd -- "$2" && pwd -P)"
fi

cd "$root"
npm --prefix frontend ci --no-audit --no-fund
npm --prefix frontend run build
cargo test --workspace --locked

rm -rf "$staging"
mkdir -p "$staging/frontend"
cp -r frontend/dist "$staging/frontend/dist"
echo "[OK] bundle staged in $staging"

npm --prefix desktop ci --no-audit --no-fund
cd desktop
if [ -n "$release_staging" ]; then
  export CARGO_TARGET_DIR
  CARGO_TARGET_DIR="$(mktemp -d "${TMPDIR:-/tmp}/art-macos-release.XXXXXXXX")"
  CARGO_TARGET_DIR="$(cd -- "$CARGO_TARGET_DIR" && pwd -P)"
  echo "[..] Fresh Cargo target: $CARGO_TARGET_DIR"
fi
npm exec -- tauri build --target aarch64-apple-darwin --config src-tauri/tauri.macos-release.conf.json --bundles dmg -- --locked

if [ -n "$release_staging" ]; then
  version="$(node -p "require('./src-tauri/tauri.conf.json').version")"
  node "$root/scripts/stage-unix-release-assets.mjs" --staging "$release_staging" --version "$version" \
    --macos-bundle "$CARGO_TARGET_DIR/aarch64-apple-darwin/release/bundle"
else
  find src-tauri/target/aarch64-apple-darwin/release/bundle/dmg -name '*.dmg'
fi
