#!/bin/sh
# usage: scripts/test/build-apk.sh <version> <outdir> [sdk-tag]
# Builds the three .apk packages locally with the OpenWrt 25.12 SDK, assembling
# the feed the same way .github/workflows/release.yml does. Run `npm run build` first.
set -e
VER=${1:?version, e.g. 0.1.0}
OUT=${2:?output directory}
SDK_TAG=${3:-x86_64-25.12.6}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
[ -f "$ROOT/dist/index.html" ] || { echo "dist/ is missing: run 'npm run build' first" >&2; exit 1; }

FEED=$(mktemp -d)
trap 'rm -rf "$FEED"' EXIT
F="$FEED/flux"
mkdir -p "$F" "$OUT"
cp "$ROOT/openwrt/Makefile" "$F/"
cp -r "$ROOT/openwrt/files" "$ROOT/openwrt/files-full" "$ROOT/openwrt/files-mesh" "$F/"
mkdir -p "$F/files/www/flux"
cp -r "$ROOT/dist/." "$F/files/www/flux/"
sed -i "s/^PKG_VERSION:=.*/PKG_VERSION:=$VER/" "$F/Makefile"
chmod -R a+rX "$FEED"
chmod a+rwx "$OUT"
OUT=$(cd "$OUT" && pwd)

SELINUX_OPT=""
docker --version 2>&1 | grep -qi podman && SELINUX_OPT="--security-opt label=disable"

docker run --rm $SELINUX_OPT -v "$FEED:/feed:ro" -v "$OUT:/out" -v "$HERE/sdk-build-inner.sh:/sdk-build-inner.sh:ro" \
  "ghcr.io/openwrt/sdk:$SDK_TAG" bash /sdk-build-inner.sh
ls -l "$OUT"
