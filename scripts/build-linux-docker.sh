#!/bin/bash
# The Linux x86-64 .deb and AppImage, built on this machine in an Ubuntu 22.04 container (glibc 2.35, so they run there
# and on anything newer; Docker under WSL on Windows) from the committed HEAD.
#   scripts/build-linux-docker.sh <output folder> [cache folder]
# The cache keeps Rust, Node, ffmpeg and the cargo target between runs; CARGO_BUILD_JOBS, when set, caps the compile jobs.
set -euo pipefail

begin_bundle_build() {
  local bundle_dir="$1" target_dir="$2" run_dir
  mkdir -p -- "$(dirname -- "$bundle_dir")" || return
  run_dir="$(mktemp -d "$target_dir/bundle-run.XXXXXXXX")" || return
  # Keep earlier packages in the cache but give this build an empty output directory.
  # Bundle identity then does not depend on the cache filesystem's timestamp resolution.
  if [ -e "$bundle_dir" ] || [ -L "$bundle_dir" ]; then
    mv -- "$bundle_dir" "$run_dir/previous" || return
  fi
  mkdir -- "$bundle_dir" || return
  : > "$run_dir/build-started"
}

fresh_package() (
  local directory="$1" suffix="$2" path
  local -a matches=()
  shopt -s globstar nullglob
  for path in "$directory"/**/*"$suffix"; do
    if [ -f "$path" ] && [ ! -L "$path" ] && [ -s "$path" ]; then
      matches+=("$path")
    fi
  done
  if [ "${#matches[@]}" -ne 1 ]; then
    printf '[ERROR] expected one fresh nonempty *%s in %s, found %s\n' \
      "$suffix" "$directory" "${#matches[@]}" >&2
    return 1
  fi
  printf '%s\n' "${matches[0]}"
)

if [ "${1:-}" = "--inside" ]; then
  export DEBIAN_FRONTEND=noninteractive APPIMAGE_EXTRACT_AND_RUN=1 RUSTUP_TOOLCHAIN=stable CARGO_TERM_COLOR=never
  export CARGO_HOME=/cache/cargo RUSTUP_HOME=/cache/rustup npm_config_cache=/cache/npm PATH=/cache/cargo/bin:/cache/node/bin:$PATH
  echo "[..] packages"
  apt-get update -q >/dev/null
  apt-get install -y -q --no-install-recommends build-essential cmake pkg-config curl ca-certificates git unzip xz-utils \
    libssl-dev libasound2-dev libwayland-dev libxkbcommon-dev libgtk-3-dev \
    libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libdbus-1-dev libxdo-dev patchelf file libfuse2 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav >/dev/null
  if [ ! -x /cache/node/bin/node ]; then
    echo "[..] node 24"
    v=$(curl -s https://nodejs.org/dist/latest-v24.x/ | grep -o 'node-v24[0-9.]*-linux-x64.tar.xz' | head -1)
    mkdir -p /cache/node && curl -sL "https://nodejs.org/dist/latest-v24.x/$v" | tar -xJ -C /cache/node --strip-components=1
  fi
  if [ ! -x /cache/cargo/bin/cargo ]; then
    echo "[..] rust stable"
    curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable >/dev/null
  fi
  # the tests run ffmpeg; the build the app downloads on Linux, not Ubuntu's 4.4
  ffmpeg_build=ffmpeg-N-126342-gf88b741dbf-linux64-gpl
  if [ ! -x /cache/$ffmpeg_build/bin/ffmpeg ]; then
    echo "[..] ffmpeg $ffmpeg_build"
    curl -sSfL -o /tmp/ffmpeg.tar.xz "https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-08-31-13-27/$ffmpeg_build.tar.xz"
    echo "d1cf19f669510448f18a4cffcdbd8fa9592ee7c15c92feb5b96ad7e9ccc30114  /tmp/ffmpeg.tar.xz" | sha256sum -c - >/dev/null
    tar -xJf /tmp/ffmpeg.tar.xz -C /cache && rm /tmp/ffmpeg.tar.xz
  fi
  export PATH=/cache/$ffmpeg_build/bin:$PATH
  # Serialise source and bundle writes by containers sharing this target cache.
  exec 9>/cache/linux-build.lock
  flock 9
  echo "[..] source $(git -c safe.directory=/src -C /src rev-parse --short HEAD)"
  rm -rf /cache/src && mkdir -p /cache/src
  git -c safe.directory=/src -C /src archive HEAD | tar -x -C /cache/src
  cd /cache/src
  export CARGO_TARGET_DIR=/cache/target
  mkdir -p desktop/src-tauri
  ln -sfn /cache/target desktop/src-tauri/target
  echo "[..] build (log: build.log)"
  bundle_dir="$CARGO_TARGET_DIR/release/bundle"
  begin_bundle_build "$bundle_dir" "$CARGO_TARGET_DIR"
  bash scripts/build-release-linux.sh > /out/build.log 2>&1 || { echo "[ERROR] build failed"; tail -40 /out/build.log; exit 1; }
  version="$(node -p "require('./desktop/src-tauri/tauri.conf.json').version")"
  deb="$(fresh_package "$bundle_dir/deb" "_${version}_amd64.deb")"
  appimage="$(fresh_package "$bundle_dir/appimage" "_${version}_amd64.AppImage")"
  staged_deb="/out/Art-Studio-${version}-linux-amd64-experimental.deb"
  staged_appimage="/out/Art-Studio-${version}-linux-x86_64-experimental.AppImage"
  cp -- "$deb" "$staged_deb"
  cp -- "$appimage" "$staged_appimage"
  ls -la -- "$staged_deb" "$staged_appimage"
  echo "[OK] Art Studio ${version} for Linux"
  exit 0
fi

out="${1:?output folder}"
cache="${2:-$HOME/art-linux2204-cache}"
repo="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$out" "$cache"
cp "$repo/scripts/build-linux-docker.sh" "$out/.build-linux-docker.sh"
docker run --rm ${CARGO_BUILD_JOBS:+-e CARGO_BUILD_JOBS=$CARGO_BUILD_JOBS} -v "$repo:/src:ro" -v "$(cd "$out" && pwd):/out" -v "$cache:/cache" ubuntu:22.04 bash /out/.build-linux-docker.sh --inside
