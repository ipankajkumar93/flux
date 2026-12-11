#!/bin/sh
# One-line Flux + Flux Mesh installer for OpenWrt 25.12+ and future releases (apk).
# Usage:
#   wget -qO- https://ipankajkumar93.github.io/flux/install.sh | sh
set -eu

BASE_URL="https://ipankajkumar93.github.io/flux"
PKGS="flux-full flux-mesh"

for arg in "$@"; do
  case "$arg" in
    --core) PKGS="flux" ;;
    --with-mesh|--mesh) PKGS="flux-full flux-mesh" ;;
    -h|--help)
      cat <<EOF
Install Flux + Flux Mesh web UI for OpenWrt 25.12+ (alongside LuCI).
Default installs both 'flux-full' and 'flux-mesh' automatically.
EOF
      exit 0
      ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

[ -r /etc/openwrt_release ] || {
  echo "Error: /etc/openwrt_release not found. Run this script on an OpenWrt router." >&2
  exit 1
}

if ! [ -x /usr/bin/apk ] && ! command -v apk >/dev/null 2>&1; then
  echo "Error: apk not found. Flux requires OpenWrt 25.12 or newer." >&2
  exit 1
fi

echo "==> Installing $PKGS via apk..."

mkdir -p /etc/apk/keys /etc/apk/repositories.d
TMP_KEY=$(mktemp /tmp/flux.pem.XXXXXX)
wget -q -O "$TMP_KEY" "$BASE_URL/keys/flux.pem"
[ -s "$TMP_KEY" ] || { rm -f "$TMP_KEY"; echo "Error: failed to download flux.pem" >&2; exit 1; }
mv "$TMP_KEY" /etc/apk/keys/flux.pem

if ! grep -qsE "$BASE_URL/(apk|snapshot)/packages\.adb" /etc/apk/repositories /etc/apk/repositories.d/*.list 2>/dev/null; then
  printf '%s\n' "$BASE_URL/apk/packages.adb" > /etc/apk/repositories.d/flux.list
fi

apk update
# shellcheck disable=SC2086
apk add --upgrade $PKGS

LAN_IP=$(uci -q get network.lan.ipaddr 2>/dev/null | cut -d/ -f1 || true)
[ -n "$LAN_IP" ] || LAN_IP="192.168.1.1"
SCHEME="http"
[ "$(uci -q get uhttpd.main.redirect_https 2>/dev/null || true)" = "1" ] && SCHEME="https"

echo ""
echo "==> Flux is installed."
echo "    Open Flux:     $SCHEME://$LAN_IP/flux/"
echo "    LuCI fallback: $SCHEME://$LAN_IP/cgi-bin/luci"
echo "    Sign in with your router's OpenWrt admin (root) password."
