#!/usr/bin/env bash
# Builds the lab's router images with OpenWrt's ImageBuilder containers.
#   build-images.sh [extra packages...]
set -euo pipefail
cd "$(dirname "$0")"
DIR="${XDG_CACHE_HOME:-$HOME/.cache}/flux-lab"
PACKAGES="-wpad-basic-mbedtls wpad-mbedtls kmod-mac80211-hwsim iw-full hostapd-utils usteer umdns ip-full ip-bridge luci-light rpcd-mod-iwinfo rpcd-mod-ucode $*"
[ -f "$DIR/key" ] || ssh-keygen -q -t ed25519 -N '' -C flux-lab -f "$DIR/key"

image() { # name, ImageBuilder digest, extra packages
  local files="$DIR/files/$1"
  rm -rf "$files" "$DIR/img/$1"
  mkdir -p "$files/usr/share/lab" "$files/etc/rc.d" "$DIR/img/$1"
  cp -r rootfs/. "$files/"
  cp "$DIR/bin/air-agent-$1" "$files/usr/sbin/air-agent"
  cp "$DIR/key.pub" "$files/usr/share/lab/authorized_keys"
  ln -s ../init.d/lab-air "$files/etc/rc.d/S09lab-air"
  podman run --rm --security-opt label=disable --user root -v "$DIR/img/$1:/out" -v "$files:/files:ro" "ghcr.io/openwrt/imagebuilder@sha256:$2" sh -c '
    cp -r /files /tmp/files; chmod -R go-w /tmp/files; chmod 700 /tmp/files/usr/share/lab; chmod 600 /tmp/files/usr/share/lab/*
    make image FILES=/tmp/files ROOTFS_PARTSIZE=100 PACKAGES="'"$PACKAGES $3"'" >/tmp/log 2>&1 || { tail -30 /tmp/log; exit 1; }
    cp bin/targets/*/*/*squashfs*rootfs.img.gz bin/targets/*/*/*rootfs-squashfs.img.gz /out/ 2>/dev/null; cp bin/targets/*/*/*.manifest /out/manifest; gunzip -f /out/*.gz 2>/dev/null; mv /out/*.img /out/rootfs.img'
  echo "ok    $1 $(stat -c %s "$DIR/img/$1/rootfs.img") bytes"
}
image malta-be f8ad9391b09ca129e77b5b43ebc188a32b7a112e4dcf06c192c554257a5e1c76 kmod-e1000 &
image malta-le 4fef5d9f8d9c3f7843d18e30dd9c1adf48e31b05d20eb34057ad91a201d3a5e2 kmod-e1000 &
image armv7 dcb3830a513215c11b4991e75b42bbe3346b0aed03f49bd467e66778d05ef5ad '' &
image x86-64 7875d1e25b29169530ac9b82a710c563edb9bc2b75ef2d2c2bc7362d6baaaf46 '' &
wait
