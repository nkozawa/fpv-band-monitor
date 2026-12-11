#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-only
# Build production band_monitor_web.{js,wasm} inside Docker and copy into web/public/wasm/.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE="fpv-band-monitor-wasm:emsdk-4.0.12"

if ! docker info >/dev/null 2>&1; then
  echo "ERROR: Docker daemon is not running. Start Docker Desktop first." >&2
  exit 1
fi

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "==> Building Docker image $IMAGE"
  docker build -f "$ROOT/docker/Dockerfile.wasm" -t "$IMAGE" "$ROOT"
fi

echo "==> Building band_monitor_web.wasm inside Docker"
docker run --rm \
  -v "$ROOT:/work" \
  -v fpv-band-monitor-emcache:/emcache \
  -w /work \
  "$IMAGE" \
  bash -euo pipefail -c '
    OUT=/work/build/phase0
    export EM_CACHE=/emcache
    WSDR=/work/third_party/wifi-sdr
    LIBUSB_SRC="$WSDR/external/libusb"

    emcc --check >/dev/null

    emcmake cmake -S "$WSDR/web/libusb" -B "$OUT/libusb" -G Ninja \
      -DCMAKE_BUILD_TYPE=Release \
      -DLIBUSB_SRC="$LIBUSB_SRC" \
      -DWSDR_EXC_FLAGS="-fwasm-exceptions;-pthread" \
      -DCMAKE_INSTALL_PREFIX="$OUT/prefix"
    cmake --build "$OUT/libusb"
    cmake --install "$OUT/libusb"

    export PKG_CONFIG_PATH="$OUT/prefix/lib/pkgconfig"
    export EM_PKG_CONFIG_PATH="$OUT/prefix/lib/pkgconfig"
    emcmake cmake -S /work/wasm -B "$OUT/wasm" -G Ninja \
      -DCMAKE_BUILD_TYPE=Release \
      -DWSDR_DIR="$WSDR" \
      -DLIBUSB_PREFIX="$OUT/prefix"
    cmake --build "$OUT/wasm" --target band_monitor_web

    DEST=/work/web/public/wasm
    mkdir -p "$DEST"
    cp "$WSDR/web/site/wsdr_bulkin.js" \
       "$OUT/wasm/band_monitor_web.js" \
       "$OUT/wasm/band_monitor_web.wasm" \
       "$DEST/"
    ls -lh "$DEST"
  '
