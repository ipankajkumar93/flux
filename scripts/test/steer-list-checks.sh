#!/bin/sh
# usage: scripts/test/steer-list-checks.sh <throw-away-openwrt-container>
# roam-names.uc with the real usteer of 25.12: it gets the names of the main and guest networks, never those of IoT
# devices or of the links between routers. The real thing with devices: matrix rows of U-STEERLIST.
# e.g.: docker run -d --cap-add=NET_ADMIN --name fx-sl ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
# Needs network for `apk add usteer ucode-mod-uloop ucode-mod-ubus`.
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
C=${1:?container}
fail=0
x() { docker exec -i "$C" sh -c "$1" 2>/dev/null; }
is() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1 (got '$2', want '$3')"; fail=1; fi; }

x 'for i in 1 2 3 4; do apk info -e usteer ucode-mod-uloop ucode-mod-ubus && break; apk update; apk add usteer ucode-mod-uloop ucode-mod-ubus || sleep 4; done; mkdir -p /usr/libexec/flux' >/dev/null
docker cp "$ROOT/openwrt/files-mesh/usr/libexec/flux/roam-names.uc" "$C:/usr/libexec/flux/roam-names.uc" >/dev/null
docker cp "$ROOT/openwrt/files-mesh/etc/init.d/flux-roam" "$C:/etc/init.d/flux-roam" >/dev/null
[ "$(x 'apk info -e usteer')" = usteer ] || { echo "usteer could not be installed"; exit 1; }

cfg() { x "ubus call usteer get_config | jsonfilter -e '@.$1[*]' | tr '\n' '|'"; }
names() { cfg ssid_list; }
# A change as Flux and LuCI make it: commit, then the services that listen are told.
commit() { x "$1; uci commit; ubus call service event '{\"type\":\"config.change\",\"data\":{\"package\":\"$2\"}}'"; sleep 7; }

x 'rm -f /etc/config/wireless /etc/config/usteer; touch /etc/config/wireless /etc/config/usteer
uci batch <<U
set usteer.u=usteer
set usteer.u.network=lan
add_list usteer.u.event_log_types=signal_kick
set wireless.home=wifi-iface
set wireless.home.mode=ap
set wireless.home.network=lan
set wireless.home.ssid=Home
set wireless.uplink=wifi-iface
set wireless.uplink.mode=sta
set wireless.uplink.network=wwan
set wireless.uplink.ssid=Neighbour
U
uci commit; /etc/init.d/usteer enable; /etc/init.d/usteer restart; chmod +x /etc/init.d/flux-roam; /etc/init.d/flux-roam restart' >/dev/null
sleep 6

echo "== no IoT Wi-Fi and no links: usteer looks after every network"
is "no list" "$(names)" ''

echo "== guest and IoT Wi-Fi"
commit "uci set wireless.g=wifi-iface; uci set wireless.g.network=guest; uci set wireless.g.mode=ap; uci set wireless.g.ssid='My Guests'; uci set wireless.i=wifi-iface; uci set wireless.i.network=iot; uci set wireless.i.mode=ap; uci set wireless.i.ssid=Things" wireless
is "main and guest, not IoT, not the uplink" "$(names)" 'Home|My Guests|'
is "the other lists of usteer are kept" "$(cfg event_log_types)" 'signal_kick|'
is "nothing is written to the settings" "$(x 'uci -q get usteer.u.ssid_list; uci changes')" ''

echo "== names change"
commit "uci set wireless.home.ssid='Casa \"1\" ü'" wireless
is "renamed, with quotes and accents" "$(names)" 'Casa "1" ü|My Guests|'
commit "uci delete wireless.g" wireless
is "guest Wi-Fi removed" "$(names)" 'Casa "1" ü|'

echo "== usteer starts again (it forgets the list)"
x '/etc/init.d/usteer restart'; is "gone at first" "$(names)" ''
sleep 6
is "back" "$(names)" 'Casa "1" ü|'

echo "== on an access point: copies of the networks, and a link to the next router"
commit "uci delete wireless.i; uci set wireless.flux_net_iot_radio0=wifi-iface; uci set wireless.flux_net_iot_radio0.network=flux_net_iot; uci set wireless.flux_net_iot_radio0.ssid=Things; uci set wireless.flux_net_guest_radio0=wifi-iface; uci set wireless.flux_net_guest_radio0.network=flux_net_guest; uci set wireless.flux_net_guest_radio0.ssid='My Guests'" wireless
is "the copy of the guest network, not of IoT" "$(names)" 'Casa "1" ü|My Guests|'
commit "uci delete wireless.flux_net_iot_radio0; uci set wireless.flux_bh_ap_5=wifi-iface; uci set wireless.flux_bh_ap_5.mode=ap; uci set wireless.flux_bh_ap_5.network=lan; uci set wireless.flux_bh_ap_5.ssid=Link" wireless
is "never the link" "$(names)" 'Casa "1" ü|My Guests|'

echo "== segments"
commit "uci delete wireless.flux_bh_ap_5; uci set wireless.c=wifi-iface; uci set wireless.c.network=seg_cameras_2; uci set wireless.c.ssid=Cams; uci set wireless.o=wifi-iface; uci set wireless.o.network=seg_office; uci set wireless.o.ssid=Office" wireless
is "cameras no, office yes" "$(names)" 'Casa "1" ü|My Guests|Office|'

echo "== only IoT on this router: an empty list would mean every network"
commit "uci delete wireless.home; uci delete wireless.flux_net_guest_radio0; uci delete wireless.o" wireless
is "a name that no network can have" "$(names)" 'no network of this router is steered by Flux|'

echo "== nothing left to protect"
commit "uci delete wireless.c; uci set wireless.home=wifi-iface; uci set wireless.home.mode=ap; uci set wireless.home.network=lan; uci set wireless.home.ssid=Home" wireless
is "no list again" "$(names)" ''

echo "== a list of the owner"
commit "uci set wireless.i=wifi-iface; uci set wireless.i.network=iot; uci set wireless.i.ssid=Things; uci add_list usteer.u.ssid_list=Things" usteer
x '/etc/init.d/usteer restart'; sleep 6
is "left alone" "$(names)" 'Things|'

x '/etc/init.d/flux-roam stop; rm -f /etc/init.d/flux-roam'
[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "FAILED"; exit 1; }
