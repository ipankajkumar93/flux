#!/usr/bin/env bash
# One-time setup of the computer for the Flux virtual lab (AUDIT/VIRTUAL_LAB.md). Run it as your normal user.
#
#   scripts/lab/host-setup.sh --check    only look, change nothing
#   scripts/lab/host-setup.sh            download and build (about 4 GB of downloads, roughly 15 GB of disk)
#   scripts/lab/host-setup.sh --remove   delete everything this script made
#
# What it does NOT do: no sudo, no package installs, no kernel modules, no firewall, bridge or route changes,
# nothing outside the two places below. Everything runs in rootless podman containers.
#
# What it makes:
#   1. ~/.cache/flux-lab        pinned downloads, each checked against the checksum in this file
#   2. podman images            OpenWrt's SDK and ImageBuilder (three and four targets), and "flux-lab" (QEMU and network tools)
#
# How the lab stays away from the home network: this script needs the internet, the lab does not. The lab's
# containers start with `--network none`: no route, no bridge, no NAT. The browser on this computer reaches a
# lab router only through a socket file. So 192.168.1.1 in the lab can never be the real 192.168.1.1.
set -euo pipefail

VERSION=25.12.7
DIR="${XDG_CACHE_HOME:-$HOME/.cache}/flux-lab"
IMAGE=localhost/flux-lab:1
ALPINE=docker.io/library/alpine@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 # 3.23: QEMU 10.1.5. The 10.0.0 of Alpine 3.22 crashes MIPS programs

# OpenWrt's own build containers, by digest. SDK: builds the radio relay. ImageBuilder: makes the router images.
IMAGES="
ghcr.io/openwrt/sdk@sha256:07848547f931dde28206a05652579a6b1b6d3f443562ff994c5d76c7175803e1
ghcr.io/openwrt/sdk@sha256:5b35dab4d21f76995915915d77ea6fad1d9e76ee3c886371e0f62f5ffe71ec5f
ghcr.io/openwrt/sdk@sha256:605840eacdfdb2fc0af822c4e284eb8e6e5bc17d2445bbf1516721a5eeef3cc8
ghcr.io/openwrt/imagebuilder@sha256:f8ad9391b09ca129e77b5b43ebc188a32b7a112e4dcf06c192c554257a5e1c76
ghcr.io/openwrt/imagebuilder@sha256:4fef5d9f8d9c3f7843d18e30dd9c1adf48e31b05d20eb34057ad91a201d3a5e2
ghcr.io/openwrt/imagebuilder@sha256:dcb3830a513215c11b4991e75b42bbe3346b0aed03f49bd467e66778d05ef5ad
ghcr.io/openwrt/imagebuilder@sha256:7875d1e25b29169530ac9b82a710c563edb9bc2b75ef2d2c2bc7362d6baaaf46
"

# checksum, file name, address. The OpenWrt checksums come from sha256sums files whose signature was verified
# with OpenWrt's release key b5043e70f9a75cde on 2026-12-29. vwifi (LGPL-3) relays Wi-Fi frames between VMs,
# libnl is the library it needs. Both are used as lab tools only and never become part of Flux.
OW=https://downloads.openwrt.org/releases/$VERSION/targets
FILES="
a8a19e92ab96a52437f8300b51b73b13a23382ad9c08ea163cc2c9c2c668ebd1 malta-be-vmlinux.elf $OW/malta/be/openwrt-$VERSION-malta-be-vmlinux.elf
d7e4f95c8b4c29ef07816ae3642028219c2ba3b021ab47be7b475645e062f6e6 malta-le-vmlinux.elf $OW/malta/le/openwrt-$VERSION-malta-le-vmlinux.elf
3f5fe9bdeba4a19679aa9cab5b31d7b1f762b3777ecb0166deb5ed3c0b412f1e armv7-kernel.bin $OW/armsr/armv7/openwrt-$VERSION-armsr-armv7-generic-kernel.bin
e8d544aff217850dfefda7eb653ea2840660d89cccabf36bf7100dc6bb98a487 x86-64-kernel.bin $OW/x86/64/openwrt-$VERSION-x86-64-generic-kernel.bin
7c9bca49f9623bcae9706afee9f973899ea3d83ac9e8c3968ade0543d7315b28 vwifi-7.1.1.tar.gz https://github.com/Raizo62/vwifi/archive/refs/tags/v7.1.1.tar.gz
fc51ca7196f1a3f5fdf6ffd3864b50f4f9c02333be28be4eeca057e103c0dd18 libnl-3.12.0.tar.gz https://github.com/thom311/libnl/releases/download/libnl3_12_0/libnl-3.12.0.tar.gz
"

say() { printf '%s\n' "$*"; }
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }

check() {
  [ "$(id -u)" -ne 0 ] || die 'run this as your normal user, not as root'
  [ "$(uname -m)" = x86_64 ] || die 'the pinned images are for x86_64 computers'
  local t
  for t in podman curl sha256sum awk df; do command -v "$t" >/dev/null || die "$t is missing"; done
  [ "$(podman info --format '{{.Host.Security.Rootless}}')" = true ] || die 'podman must run without root'
  if [ -r /dev/kvm ] && [ -w /dev/kvm ]; then say 'ok    KVM is usable without root'
  else die '/dev/kvm is missing or not writable for you (virtualization off in the BIOS, or no permission)'; fi
  case " $(podman info --format '{{.Host.CgroupControllers}}') " in
    *cpu*memory*) say 'ok    CPU and memory limits work without root' ;;
    *) die 'podman cannot limit CPU and memory for your user (cgroup delegation)' ;;
  esac
  local free_gb mem_gb
  free_gb=$(df -Pk "$HOME" | awk 'NR==2 {print int($4 / 1048576)}')
  mem_gb=$(awk '/^MemAvailable/ {print int($2 / 1048576)}' /proc/meminfo)
  [ "$free_gb" -ge 30 ] || die "only $free_gb GB of disk free, 30 needed"
  say "ok    $free_gb GB of disk free"
  if [ "$mem_gb" -ge 6 ]; then say "ok    $mem_gb GB of memory available"
  else say "note  only $mem_gb GB of memory available: close big programs before starting the lab"; fi
}

download() {
  mkdir -p "$DIR/dl"
  local sum name url
  while read -r sum name url; do
    [ -n "$sum" ] || continue
    if ! printf '%s  %s\n' "$sum" "$DIR/dl/$name" | sha256sum --check --status 2>/dev/null; then
      say "get   $name"
      curl -fsSL --proto '=https' --retry 3 -o "$DIR/dl/$name.part" "$url"
      printf '%s  %s\n' "$sum" "$DIR/dl/$name.part" | sha256sum --check --status || die "$name: wrong checksum, kept as $DIR/dl/$name.part"
      mv "$DIR/dl/$name.part" "$DIR/dl/$name"
    fi
    say "ok    $name"
  done <<<"$FILES"
}

images() {
  local i
  for i in $IMAGES; do
    podman image exists "$i" || podman pull --quiet "$i" >/dev/null
    say "ok    ${i%%@*} ${i##*sha256:}"
  done
  # Alpine keeps only its newest package builds, so packages have no fixed version; the list is saved for the record.
  podman build --quiet --pull=missing --tag "$IMAGE" - >/dev/null <<EOF
FROM $ALPINE
RUN apk add --no-cache bash coreutils python3 socat openssh-client \
  qemu-img qemu-system-x86_64 qemu-system-arm qemu-system-mips qemu-system-mipsel \
  iproute2 iputils bridge-utils nftables tcpdump dnsmasq radvd ppp rp-pppoe nginx iperf3 squashfs-tools
EOF
  podman run --rm --network none "$IMAGE" apk list --installed 2>/dev/null >"$DIR/lab-image-packages.txt"
  podman run --rm --network none --device /dev/kvm "$IMAGE" sh -c 'test -w /dev/kvm' || die 'KVM does not work inside a container'
  say "ok    $IMAGE"
}

remove() {
  local i
  for i in $IMAGES "$IMAGE"; do podman image exists "$i" && podman rmi "$i" >/dev/null && say "gone  $i"; done
  [ ! -d "$DIR" ] || { rm -rf -- "$DIR"; say "gone  $DIR"; }
}

case "${1:-}" in
  --check) check ;;
  --remove) remove ;;
  '') check; download; images; say "Done. Undo with: $0 --remove" ;;
  *) die "unknown option $1 (use --check, --remove or nothing)" ;;
esac
