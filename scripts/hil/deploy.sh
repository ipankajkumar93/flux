#!/bin/sh
# Phase 7 HIL: push the current working tree to test routers over SSH (no apk, no uci changes).
#   scripts/hil/deploy.sh 192.168.1.1 192.168.1.2
# Mirrors openwrt/Makefile's install rules for flux + flux-mesh payload files. The web UI is swapped
# in as a whole directory (never half-written); rpcd is reloaded only when a helper or ACL changed.
# uci-defaults are NOT re-run (they are first-boot scripts). An `apk add` of a real package restores
# the packaged files (the apk uninstall/reinstall HIL row does that at the end).
set -eu
cd "$(dirname "$0")/../.."
[ "$#" -ge 1 ] || { echo "usage: $0 <router-ip>..." >&2; exit 2; }
KEY="${HIL_SSH_KEY:-$HOME/.ssh/flux_hil_ed25519}"
SSH="ssh -o BatchMode=yes -o ConnectTimeout=8"
[ -f "$KEY" ] && SSH="$SSH -i $KEY"  # lab key: deploy still works while a row has set a root password

# Build with the version the routers' Flux packages report, so the Software page compares like with like
# (a local build would otherwise call itself package.json's 0.1.0 and offer a bogus update).
VER=$($SSH "root@$1" "apk list -I flux 2>/dev/null | sed -n 's/^flux-\\([0-9][^ ]*\\)-r[0-9]* .*/\\1/p'")
[ -n "$VER" ] || { echo "cannot read the installed flux version on $1" >&2; exit 1; }
echo "building as Flux $VER"
echo "$VER" > AUDIT/hil-run/flux-version  # what the test sheet writes down as the tested version
APP_VERSION="$VER" npm run --silent build:gz >/dev/null
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
# path-in-repo  path-on-router  mode (mirrors openwrt/Makefile Package/*/install)
cat >"$STAGE/map" <<'EOF'
openwrt/files/www/flux-home.html /www/flux-home.html 644
openwrt/files/usr/share/rpcd/acl.d/flux.json /usr/share/rpcd/acl.d/flux.json 644
openwrt/files/usr/libexec/rpcd/flux.clients /usr/libexec/rpcd/flux.clients 755
openwrt/files/usr/libexec/rpcd/flux.monitor /usr/libexec/rpcd/flux.monitor 755
openwrt/files/usr/libexec/rpcd/flux.history /usr/libexec/rpcd/flux.history 755
openwrt/files/usr/libexec/rpcd/flux.snapshot /usr/libexec/rpcd/flux.snapshot 755
openwrt/files/usr/libexec/rpcd/flux.alerts /usr/libexec/rpcd/flux.alerts 755
openwrt/files/usr/libexec/rpcd/flux.config /usr/libexec/rpcd/flux.config 755
openwrt/files/usr/libexec/rpcd/flux.ddns /usr/libexec/rpcd/flux.ddns 755
openwrt/files/etc/hotplug.d/dhcp/99-flux-newdev /etc/hotplug.d/dhcp/99-flux-newdev 755
openwrt/files/etc/hotplug.d/iface/96-flux-ap-roaming /etc/hotplug.d/iface/96-flux-ap-roaming 755
openwrt/files/etc/hotplug.d/iface/97-flux-uplink /etc/hotplug.d/iface/97-flux-uplink 755
openwrt/files/etc/hotplug.d/iface/97-flux-route /etc/hotplug.d/iface/97-flux-route 755
openwrt/files/etc/hotplug.d/iface/99-flux-wan /etc/hotplug.d/iface/99-flux-wan 755
openwrt/files/usr/libexec/flux/fw-rules.uc /usr/libexec/flux/fw-rules.uc 755
openwrt/files/usr/libexec/flux/wifi-sched.uc /usr/libexec/flux/wifi-sched.uc 755
openwrt/files/usr/libexec/flux/ap-revive.uc /usr/libexec/flux/ap-revive.uc 755
openwrt/files/usr/libexec/flux/uplink-revive.uc /usr/libexec/flux/uplink-revive.uc 755
openwrt/files/usr/libexec/flux/default-route.uc /usr/libexec/flux/default-route.uc 755
openwrt/files/usr/libexec/flux/tz-watch /usr/libexec/flux/tz-watch 755
openwrt/files/usr/libexec/flux/heal /usr/libexec/flux/heal 755
openwrt/files/usr/libexec/flux/notify /usr/libexec/flux/notify 755
openwrt/files/usr/libexec/flux/usage-save /usr/libexec/flux/usage-save 755
openwrt/files/usr/libexec/flux/run /usr/libexec/flux/run 755
openwrt/files/usr/libexec/flux/dhcp-ask /usr/libexec/flux/dhcp-ask 755
openwrt/files/usr/libexec/flux/auto-channel.uc /usr/libexec/flux/auto-channel.uc 755
openwrt/files/etc/init.d/flux-usage /etc/init.d/flux-usage 755
openwrt/files/usr/libexec/flux/net-led.uc /usr/libexec/flux/net-led.uc 755
openwrt/files/etc/init.d/flux-netled /etc/init.d/flux-netled 755
openwrt/files/etc/init.d/flux-fw /etc/init.d/flux-fw 755
openwrt/files/usr/share/flux/fw-include.sh /usr/share/flux/fw-include.sh 755
openwrt/files/usr/share/flux/heal-trigger /usr/share/flux/heal-trigger 755
openwrt/files/lib/upgrade/flux.sh /lib/upgrade/flux.sh 644
openwrt/files/lib/upgrade/keep.d/flux /lib/upgrade/keep.d/flux 644
openwrt/files-mesh/usr/libexec/rpcd/flux.mesh /usr/libexec/rpcd/flux.mesh 755
openwrt/files-mesh/usr/libexec/rpcd/flux.ap /usr/libexec/rpcd/flux.ap 755
openwrt/files-mesh/usr/libexec/flux/mesh-guard /usr/libexec/flux/mesh-guard 755
openwrt/files-mesh/usr/libexec/flux/mesh-pair.uc /usr/libexec/flux/mesh-pair.uc 755
openwrt/files-mesh/etc/hotplug.d/iface/98-flux-mesh-guard /etc/hotplug.d/iface/98-flux-mesh-guard 755
openwrt/files-mesh/usr/libexec/flux/backhaul.uc /usr/libexec/flux/backhaul.uc 755
openwrt/files-mesh/usr/libexec/flux/backhaul-rules.uc /usr/libexec/flux/backhaul-rules.uc 644
openwrt/files-mesh/etc/init.d/flux-backhaul /etc/init.d/flux-backhaul 755
openwrt/files-mesh/usr/libexec/flux/roam-names.uc /usr/libexec/flux/roam-names.uc 755
openwrt/files-mesh/usr/libexec/flux/roam-leftover.uc /usr/libexec/flux/roam-leftover.uc 755
openwrt/files-mesh/etc/init.d/flux-roam /etc/init.d/flux-roam 755
openwrt/files-mesh/usr/libexec/flux/ap-nets.uc /usr/libexec/flux/ap-nets.uc 755
openwrt/files-mesh/usr/libexec/flux/ap-nets-ask /usr/libexec/flux/ap-nets-ask 755
openwrt/files-mesh/etc/init.d/flux-ap-nets /etc/init.d/flux-ap-nets 755
openwrt/files-mesh/etc/hotplug.d/iface/97-flux-ap-nets /etc/hotplug.d/iface/97-flux-ap-nets 755
openwrt/files-mesh/usr/share/rpcd/acl.d/flux-mesh-public.json /usr/share/rpcd/acl.d/flux-mesh-public.json 644
EOF
mkdir -p "$STAGE/pkg/www.flux" "$STAGE/pkg/files"
(cd dist && find . -type f ! -name '*.gz' | tar -cf - -T -) | tar -xf - -C "$STAGE/pkg/www.flux"
while read -r src dst mode; do
  mkdir -p "$STAGE/pkg/files$(dirname "$dst")"
  cp "$src" "$STAGE/pkg/files$dst" && chmod "$mode" "$STAGE/pkg/files$dst"
done <"$STAGE/map"
cp "$STAGE/map" "$STAGE/pkg/map"
tar -czf "$STAGE/flux-hil.tgz" -C "$STAGE/pkg" .
WANT=$(md5sum dist/index.html | cut -d' ' -f1)

for ip in "$@"; do
  echo "== $ip"
  $SSH "root@$ip" 'rm -rf /tmp/flux-hil && mkdir -p /tmp/flux-hil && tar -xzf - -C /tmp/flux-hil' <"$STAGE/flux-hil.tgz"
  # shellcheck disable=SC2016 # expanded on the router
  $SSH "root@$ip" 'set -e; cd /tmp/flux-hil
    reload=0
    while read -r src dst mode; do
      f="files$dst"
      if ! cmp -s "$f" "$dst" 2>/dev/null; then
        mkdir -p "$(dirname "$dst")"; cp "$f" "$dst.hil-new"; chmod "$mode" "$dst.hil-new"; mv "$dst.hil-new" "$dst"
        echo "  updated $dst"
        case "$dst" in /usr/libexec/rpcd/*|/usr/share/rpcd/acl.d/*) reload=1 ;; esac
      fi
    done <map
    # Files on the router that the new build does not have (e.g. a plugin another package installed)
    # would be lost by the swap: stop instead. Old hashed assets are expected and fine to drop.
    extra=$(cd /www/flux && find . -type f ! -path "./assets/*" | while read -r f; do [ -e "/tmp/flux-hil/www.flux/$f" ] || echo "$f"; done)
    if [ -n "$extra" ] && [ "'"${HIL_FORCE:-0}"'" != 1 ]; then echo "  REFUSED: /www/flux has files not in this build:" $extra >&2; exit 3; fi
    rm -rf /www/flux.hil-new /www/flux.hil-old
    cp -a www.flux /www/flux.hil-new
    chown -R root:root /www/flux.hil-new; chmod -R u=rwX,go=rX /www/flux.hil-new # whatever the umask was here
    mv /www/flux /www/flux.hil-old && mv /www/flux.hil-new /www/flux && rm -rf /www/flux.hil-old
    /etc/init.d/flux-usage enabled || /etc/init.d/flux-usage enable # what the package postinst does
    # start registers it with procd, so it reacts when its networks are added (nothing runs before that)
    /etc/init.d/flux-backhaul enable; /etc/init.d/flux-backhaul start
    /etc/init.d/flux-netled enable; /etc/init.d/flux-netled restart 2>/dev/null
    /etc/init.d/flux-fw enable; /etc/init.d/flux-fw start 2>/dev/null
    /etc/init.d/flux-ap-nets enable; /etc/init.d/flux-ap-nets start
    /etc/init.d/flux-roam enable; /etc/init.d/flux-roam restart 2>/dev/null
    [ "$reload" = 1 ] && /etc/init.d/rpcd reload && echo "  rpcd reloaded"
    cd / && rm -rf /tmp/flux-hil; sync'
  GOT=$($SSH "root@$ip" 'md5sum /www/flux/index.html' | cut -d' ' -f1)
  SERVED=$(curl -sk --max-time 8 "https://$ip/flux/" | md5sum | cut -d' ' -f1)
  if [ "$GOT" = "$WANT" ] && [ "$SERVED" = "$WANT" ]; then echo "  ok: /www/flux/index.html on disk and served over https match dist/"
  else echo "  MISMATCH: disk=$GOT served=$SERVED want=$WANT" >&2; exit 1; fi
done
