#!/bin/sh
# usage: scripts/test/backhaul-checks.sh <throw-away-openwrt-container>
# The wireless backhaul on a real 25.12 rootfs, as far as it goes without radios: the parent decisions
# (backhaul-rules.uc, tick by tick) and that the rest of Flux leaves the hidden links between routers
# alone: Wi-Fi sync, roaming, leaving the mesh, automatic channel. The links themselves need radios:
# tests/hil/matrix.yaml.
# e.g.: docker run -d --name fx-bh ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
# Needs network for `apk add ucode-mod-digest`.
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
C=${1:?container}
fail=0
ok() { echo "  PASS  $1"; }
bad() { echo "  FAIL  $1"; fail=1; }
x() { docker exec -i "$C" sh -c "$1"; }
is() { [ "$2" = "$3" ] && ok "$1" || bad "$1 (got '$2', want '$3')"; }
has() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1: $2" ;; esac; }

x 'apk info -e ucode-mod-digest >/dev/null 2>&1 || { apk update >/dev/null 2>&1; apk add ucode-mod-digest >/dev/null 2>&1; }
  mkdir -p /usr/libexec/rpcd /usr/libexec/flux'
docker cp "$ROOT/openwrt/files-mesh/usr/libexec/flux/backhaul-rules.uc" "$C:/tmp/backhaul-rules.uc" >/dev/null
docker cp "$HERE/backhaul-rules.uc" "$C:/tmp/bh-test.uc" >/dev/null
docker cp "$ROOT/openwrt/files-mesh/usr/libexec/rpcd/flux.mesh" "$C:/usr/libexec/rpcd/flux.mesh" >/dev/null
docker cp "$ROOT/openwrt/files/usr/libexec/flux/auto-channel.uc" "$C:/tmp/auto-channel.uc" >/dev/null
x 'chmod +x /usr/libexec/rpcd/flux.mesh'

x 'ucode /tmp/bh-test.uc' || fail=1

mesh() { printf '%s' "$2" > "/tmp/fx-bh.$$"; docker cp "/tmp/fx-bh.$$" "$C:/tmp/in.json" >/dev/null; rm -f "/tmp/fx-bh.$$"; x "/usr/libexec/rpcd/flux.mesh call $1 < /tmp/in.json"; }
get() { x "uci -q get $1"; }
links() { x "uci show wireless | grep -E '^wireless\\.flux_bh_' | sort | md5sum | cut -d' ' -f1"; }
seed() {
  x 'rm -rf /etc/flux/pre-adopt /tmp/flux-backhaul.way; cat > /etc/config/wireless <<EOF
config wifi-device "radio0"
	option band "2g"
config wifi-device "radio1"
	option band "5g"
config wifi-iface "main0"
	option device "radio0"
	option network "lan"
	option mode "ap"
	option ssid "Home"
	option encryption "psk2"
	option key "homehome1"
config wifi-iface "flux_bh_ap"
	option device "radio1"
	option network "lan"
	option mode "ap"
	option wds "1"
	option hidden "1"
	option ssid "flux-bh-12345678"
	option encryption "sae"
	option key "0123456789abcdef"
config wifi-iface "flux_bh_sta"
	option device "radio1"
	option network "lan"
	option mode "sta"
	option wds "1"
	option ssid "flux-bh-12345678"
	option encryption "sae"
	option key "0123456789abcdef"
config wifi-iface "main1"
	option device "radio1"
	option network "lan"
	option mode "ap"
	option ssid "Home"
	option encryption "psk2"
	option key "homehome1"
EOF
cat > /etc/config/flux <<EOF
config mesh "mesh"
	option role "agent"
	option mode "adopt"
	option mesh_id "flux"
	option gateway_ip "192.168.1.1"
config backhaul "backhaul"
	option stp_dev "br-lan"
EOF
uci -q delete network.lab; [ "$(uci -q get network.@device[0].name)" = br-lan ] || { uci set network.lab=device; uci set network.lab.name=br-lan; uci set network.lab.type=bridge; }
D=$(uci show network | sed -n "s/^network\.\([^.=]*\)\.name=.br-lan.\$/\1/p" | head -n 1)
uci set "network.$D.stp=1"; uci set "network.$D.forward_delay=4"; uci set "network.$D.max_age=6"; uci commit network'
}

echo "--- the rest of Flux leaves the links alone"
seed; before=$(links)
has "Wi-Fi sync works" "$(mesh sync_wifi '{"profile_rev":"r1","ssids":[{"ssid":"NewHome","enc":"psk2","key":"newnewnew1","band":"","roaming":true}]}')" '"ok": true'
is "main network renamed on 5 GHz" "$(get wireless.main1.ssid)" NewHome
is "sync keeps the links" "$(links)" "$before"
mesh set_roaming '{"enable":1}' >/dev/null
is "roaming on for the main network" "$(get wireless.main1.ieee80211r)" 1
is "roaming never on the links" "$(links)" "$before"
is "2 main networks counted" "$(x '/usr/libexec/rpcd/flux.mesh call status </dev/null | jsonfilter -e "@.lan_ap_total"')" 2
x 'uci set flux.mesh.role=controller; uci commit flux'
r1=$(x '/usr/libexec/rpcd/flux.mesh call status </dev/null | jsonfilter -e "@.profile_rev"')
x 'uci delete wireless.flux_bh_ap; uci delete wireless.flux_bh_sta; uci commit wireless'
r2=$(x '/usr/libexec/rpcd/flux.mesh call status </dev/null | jsonfilter -e "@.profile_rev"')
[ -n "$r1" ] || r1="no answer"
is "not part of the Wi-Fi profile" "$r1" "$r2"

echo "--- link type and leaving"
is "the LAN bridge is still found" "$(x 'sed -n "/^_lan_dev()/,/^}/p" /usr/libexec/rpcd/flux.mesh | grep -c "A-Za-z0-9._@-"')" 1
seed; before=$(links)
signal() { x '/usr/libexec/rpcd/flux.mesh call identity </dev/null | jsonfilter -e @.signal'; }
is "cable by default" "$(x '/usr/libexec/rpcd/flux.mesh call identity </dev/null | jsonfilter -e @.backhaul')" wired
x 'echo wireless > /tmp/flux-backhaul.way'
is "reports the wireless link" "$(x '/usr/libexec/rpcd/flux.mesh call identity </dev/null | jsonfilter -e @.backhaul')" wireless
is "no signal while nobody knows it" "$(signal)" ""
x 'cat > /tmp/fake-bh.uc <<EOF
import * as uloop from "uloop";
import { connect } from "ubus";
uloop.init();
let c = connect();
c.publish("flux.backhaul", { status: { call: (req) => req.reply({ link: { signal: -58 } }) } });
uloop.run();
EOF
(ucode /tmp/fake-bh.uc >/tmp/fake-bh.log 2>&1 & echo $! > /tmp/fake-bh.pid); sleep 1'
is "with the signal of the link" "$(signal)" -58
x 'echo wired > /tmp/flux-backhaul.way'
is "no signal over the cable" "$(signal)" ""
x 'echo wireless > /tmp/flux-backhaul.way; kill $(cat /tmp/fake-bh.pid)'
has "leaving over the link is refused" "$(mesh leave '{"restore_snapshot":0}')" 'network cable first'
has "restoring over the link is refused" "$(mesh restore_snapshot '{}')" 'network cable first'
has "monitored + restore over the link is refused" "$(mesh set_mode '{"mode":"monitor","restore_snapshot":1}')" 'network cable first'
is "nothing changed" "$(links)$(get flux.mesh.role)$(get flux.mesh.mode)" "${before}agentadopt"
has "monitored keeps the link" "$(mesh set_mode '{"mode":"monitor"}')" '"ok": true'
is "links still there" "$(links)" "$before"
x 'echo wired > /tmp/flux-backhaul.way'
has "leaving with a cable" "$(mesh leave '{"restore_snapshot":0}')" '"ok": true'
is "links removed" "$(get wireless.flux_bh_ap)$(get wireless.flux_bh_sta)" ""
is "main networks kept" "$(get wireless.main0.ssid)$(get wireless.main1.ssid)" HomeHome
is "loop protection removed" "$(x 'uci show network | grep -E "stp|forward_delay|max_age"')$(get flux.backhaul)" ""
is "bridge kept" "$(x 'uci show network | grep -c "name=.br-lan."')" 1

echo "--- automatic channel"
x 'rm -rf /tmp/bhs; mkdir -p /tmp/bhs/net /tmp/bhs/bin; cat > /tmp/bhs/reason.uc <<"EOF"
import { readfile } from "fs";
// The helper is a program, so its function is taken out of the source and run on its own.
let src = readfile("/tmp/auto-channel.uc");
let from = index(src, "const SYSNET"), to = index(src, "function neighbours(");
let part = substr(src, from, to - from);
let yes = match(src, /\nconst yes = [^\n]*\n/) || match(src, /\nfunction yes[^\n]*\n/);
let code = "import { readfile, glob } from \"fs\";\n" + substr(part, 0, index(part, "\n") + 1) + yes[0] + substr(part, index(part, "function idleLink("));
code += "\nprint(fixedReason(json(ARGV[0])), \"\\n\");\n";
import { writefile } from "fs";
writefile("/tmp/bhs/run.uc", code);
EOF
ucode /tmp/bhs/reason.uc'
why() { x "FLUX_SYSNET=/tmp/bhs/net ucode /tmp/bhs/run.uc '$1'"; }
A='{"section":"flux_bh_ap","ifname":"phy1-ap1","config":{"mode":"ap","wds":true}}'
S='{"section":"flux_bh_sta","ifname":"phy1-sta0","config":{"mode":"sta","wds":true}}'
is "nobody connected: may move" "$(why "[$A,$S]")" ""
x 'mkdir -p /tmp/bhs/net/phy1-ap1.sta1'
is "a router connected: stays" "$(why "[$A,$S]")" backhaul
x 'rmdir /tmp/bhs/net/phy1-ap1.sta1; mkdir -p /tmp/bhs/net/phy1-sta0; echo up > /tmp/bhs/net/phy1-sta0/operstate'
is "connected itself: stays" "$(why "[$A,$S]")" backhaul
is "someone else's WDS: always stays" "$(why '[{"section":"mine","ifname":"phy1-ap1","config":{"mode":"ap","wds":true}}]')" backhaul
x 'rm -rf /tmp/bhs'

# A package upgrade: OpenWrt's own postinst starts new services but only the first install enables them.
x 'rm -f /etc/rc.d/*flux-backhaul /etc/rc.d/*flux-usage; mkdir -p /lib/apk/packages'
docker cp "$ROOT/openwrt/files-mesh/etc/init.d/flux-backhaul" "$C:/etc/init.d/flux-backhaul" >/dev/null
docker cp "$ROOT/openwrt/files/etc/init.d/flux-usage" "$C:/etc/init.d/flux-usage" >/dev/null
docker cp "$ROOT/openwrt/files-mesh/etc/uci-defaults/92-flux-mesh" "$C:/etc/uci-defaults/92-flux-mesh" >/dev/null
docker cp "$ROOT/openwrt/files/etc/uci-defaults/90-flux" "$C:/etc/uci-defaults/90-flux" >/dev/null
x 'chmod +x /etc/init.d/flux-backhaul /etc/init.d/flux-usage
  printf "/etc/init.d/flux-backhaul\n/etc/init.d/flux-usage\n/etc/uci-defaults/90-flux\n/etc/uci-defaults/92-flux-mesh\n" > /lib/apk/packages/fx-upg.list
  . /lib/functions.sh; export pkgname=fx-upg PKG_UPGRADE=1; default_postinst fx-upg x >/dev/null 2>&1; rm -f /lib/apk/packages/fx-upg.list'
is "after an upgrade: link service at boot" "$(x 'ls /etc/rc.d | grep -c "^S.*flux-backhaul"')" 1
is "after an upgrade: usage service at boot" "$(x 'ls /etc/rc.d | grep -c "^S.*flux-usage"')" 1
has "after an upgrade: reacts to settings" "$(x 'ubus call service list "{\"name\":\"flux-backhaul\",\"verbose\":true}"' | tr -d '\n\t ')" '"package","wireless"'

[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "FAILED"; exit 1; }
