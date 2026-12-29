#!/usr/bin/env bash
# Builds the lab's radio relay for every lab architecture with OpenWrt's SDK containers (no network needed).
set -euo pipefail
cd "$(dirname "$0")"
OUT="${XDG_CACHE_HOME:-$HOME/.cache}/flux-lab/bin"
mkdir -p "$OUT"
build() { # name, SDK digest, sources...
  podman run --rm --network none --security-opt label=disable --user root -v "$PWD/air:/air:ro" -v "$OUT:/out" "ghcr.io/openwrt/sdk@sha256:$2" sh -c '
    export STAGING_DIR=/builder/staging_dir; cc=$(ls staging_dir/toolchain-*/bin/*-openwrt-linux-musl*-gcc | head -1)
    for s in '"$3"'; do $cc -std=gnu11 -O2 -Wall -Wextra -static -s -o /out/$s-'"$1"' /air/$s.c -lm || exit 1; done'
  echo "ok    $1"
}
build malta-be 07848547f931dde28206a05652579a6b1b6d3f443562ff994c5d76c7175803e1 air-agent
build malta-le 5b35dab4d21f76995915915d77ea6fad1d9e76ee3c886371e0f62f5ffe71ec5f air-agent
build armv7 605840eacdfdb2fc0af822c4e284eb8e6e5bc17d2445bbf1516721a5eeef3cc8 air-agent
build x86-64 4ca5e81d9129638ebf6dc84ade19495ce831480bca4364cbeac33b17104691b1 'air-agent air-server'
