#!/bin/sh
# usage: scripts/test/ap-nets-checks.sh <throw-away-openwrt-container>
# The Gateway's Guest and IoT Wi-Fi on an Adopted AP (ap-nets.uc) on a real 25.12 rootfs, without radios: what is
# written, what is refused, the filter, the check of the lane, and that nothing is left after leaving.
# Needs network for `apk add ip-full unshare nsenter`.
# e.g.: docker run -d --privileged --name fx-nets ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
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
hasnt() { case "$2" in *"$3"*) bad "$1: $2" ;; *) ok "$1" ;; esac; }
get() { x "uci -q get $1"; }

M=openwrt/files-mesh
x 'for i in 1 2 3 4 5 6; do apk info -e nsenter >/dev/null 2>&1 && break; apk update >/dev/null 2>&1; apk add ip-full unshare nsenter >/dev/null 2>&1 || sleep 5; done
  mkdir -p /usr/libexec/flux /usr/libexec/rpcd /etc/hotplug.d/iface'
x 'unshare -n true' || { echo "  FAIL  no unshare in the container"; exit 1; }
for f in usr/libexec/flux/ap-nets.uc usr/libexec/flux/ap-nets-ask etc/init.d/flux-ap-nets; do docker cp "$ROOT/$M/$f" "$C:/$f" >/dev/null; done
x 'chmod 755 /usr/libexec/flux/ap-nets* /etc/init.d/flux-ap-nets
cat > /etc/config/network <<EOF
config interface loopback
	option device lo
	option proto static
	list ipaddr 127.0.0.1/8
config device
	option name br-lan
	option type bridge
	option bridge_empty 1
config interface lan
	option device br-lan
	option proto static
	option ipaddr 192.168.77.2
	option netmask 255.255.255.0
EOF
cat > /etc/config/wireless <<EOF
config wifi-device radio0
	option band 2g
config wifi-device radio1
	option band 5g
config wifi-iface main
	option device radio0
	option network lan
	option mode ap
	option ssid Home
	option key mainmain1
EOF
rm -f /var/run/flux-ap-nets.*; /etc/init.d/network restart; sleep 3'
N="$(x 'uci show network' | md5sum)"; W="$(x 'uci show wireless' | md5sum)"

G='{"id":"guest","vid":101,"gw":"10.9.0.1","mac":"02:00:00:00:00:01","isolate":true,"ssids":[{"band":"2g","ssid":"Visitors","enc":"psk2+ccmp","key":"welcome12","roaming":true},{"band":"5g","ssid":"Visitors","enc":"psk2+ccmp","key":"welcome12","roaming":true}]}'
I='{"id":"iot","vid":102,"gw":"10.8.0.1","mac":"02:00:00:00:00:02","isolate":false,"ssids":[{"band":"2g","ssid":"Things","enc":"psk2","key":"things123","roaming":false}]}'
apply() { printf '%s' "$1" | docker exec -i "$C" ucode /usr/libexec/flux/ap-nets.uc apply; }

echo "== written"
is "a Gateway that knows nothing of this changes nothing" "$(apply '{"ssids":[]}')" 0
is "both networks written" "$(apply "{\"nets\":[$G,$I]}")" 1
is "the same again changes nothing" "$(apply "{\"nets\":[$G,$I]}")" 0
is "tagged lane on the LAN bridge" "$(get network.flux_net_guest_vlan.name)" br-lan.101
is "no address on this router" "$(get network.flux_net_guest.proto)" none
is "off until checked" "$(get wireless.flux_net_guest_radio0.disabled)" 1
is "guest roams like the main Wi-Fi" "$(get wireless.flux_net_guest_radio1.ieee80211r)" 1
is "its roaming code comes from its name" "$(get wireless.flux_net_guest_radio1.mobility_domain)" ""
is "IoT does not" "$(get wireless.flux_net_iot_radio0.ieee80211r)" ""
is "IoT only on its band" "$(get wireless.flux_net_iot_radio1)" ""
is "guests cannot reach each other" "$(get wireless.flux_net_guest_radio0.isolate)$(get wireless.flux_net_guest_radio0.bridge_isolate)" 11
is "main Wi-Fi untouched" "$(get wireless.main.key)$(get wireless.main.disabled)" mainmain1

echo "== refused"
for b in 's/"vid":101/"vid":1/' 's/"vid":101/"vid":"101;x"/' 's/"id":"guest"/"id":"lan"/' 's/02:00:00:00:00:01/02:00 drop; }/' 's/10.9.0.1/$(id)/' 's/psk2+ccmp/wep/' 's/welcome12/short/' 's/"Visitors"/"a\\nb"/'; do
  apply "{\"nets\":[$G,$I]}" >/dev/null
  apply "{\"nets\":[$(printf '%s' "$G" | sed "$b"),$I]}" >/dev/null
  is "refused: $b" "$(get network.flux_net_guest)$(x 'uci -q show wireless' | grep -c flux_net_guest)" 0
done
apply "{\"nets\":[$G,$I]}" >/dev/null

echo "== lane, filter, check"
x 'ubus call network reload; sleep 4'
is "lane is in the bridge" "$(x 'ls /sys/class/net/br-fx-guest/brif')" br-lan.101
is "bridge has no address" "$(x 'ip addr show br-fx-guest | grep -c inet')" 0
is "LAN keeps its address" "$(x 'ip addr show br-lan | grep -c 192.168.77.2')" 1
x 'ucode /usr/libexec/flux/ap-nets.uc rules'; is "filter loads" "$?" 0
R="$(x 'nft list ruleset')"
has "only the Gateway speaks on the guest lane" "$R" 'ether saddr != 02:00:00:00:00:01 drop'
has "nothing reaches this router" "$R" 'iifname "br-fx-*" drop'
hasnt "IoT without isolation has no lane filter" "$R" 02:00:00:00:00:02
run() { # $1 = what the question hears; waits until the first look is over
  x "printf '#!/bin/sh\n$1\n' > /tmp/ask; chmod 755 /tmp/ask; rm -f /var/run/flux-ap-nets.*
    (FLUX_NET_ASK=/tmp/ask ucode /usr/libexec/flux/ap-nets.uc up >/dev/null 2>&1 &) ; sleep 3; ucode /usr/libexec/flux/ap-nets.uc status"
}
is "no answer: off, says so" "$(run 'true')" "guest:blocked iot:blocked"
is "still off" "$(get wireless.flux_net_guest_radio0.disabled)" 1
x 'printf "#!/bin/sh\ncase \$1 in *guest) echo heard 10.9.0.1;; *) echo heard 192.168.77.1;; esac\n" > /tmp/ask; ucode /usr/libexec/flux/ap-nets.uc up; sleep 3'
is "a second call wakes the waiting one" "$(x 'ucode /usr/libexec/flux/ap-nets.uc status')" "guest:ok iot:mixed"
is "checked network is on the air" "$(get wireless.flux_net_guest_radio0.disabled)" ""
is "the mixed one stays off" "$(get wireless.flux_net_iot_radio0.disabled)" 1
apply "{\"nets\":[$(printf '%s' "$G" | sed 's/welcome12/changed12/g'),$I]}" >/dev/null
# What it starts after switching a network on runs on for a while. A restart of the network in that time is not missed.
x 'mkdir -p /tmp/sv; mv /usr/libexec/flux/ap-revive.uc /tmp/sv/ 2>/dev/null; echo "sleep(30000);" > /usr/libexec/flux/ap-revive.uc
  uci set wireless.flux_net_guest_radio0.disabled=1; uci commit wireless; for p in $(pgrep -f "^ucode .*ap-nets.uc up"); do kill $p; done; sleep 1
  export FLUX_NET_ASK=/tmp/ask; printf "#!/bin/sh\necho heard 10.9.0.1\n" > /tmp/ask
  (ucode /usr/libexec/flux/ap-nets.uc up >/dev/null 2>&1 &) ; for i in $(seq 40); do pgrep -f "^ucode .*ap-revive.uc" >/dev/null && ! pgrep -f "^ucode .*ap-nets.uc up" >/dev/null && break; sleep 0.5; done
  printf "#!/bin/sh\ntrue\n" > /tmp/ask; nft delete table inet flux_ap_nets; (ucode /usr/libexec/flux/ap-nets.uc up >/dev/null 2>&1 &) ; sleep 2'
[ "$(x 'pgrep -f "^ucode .*ap-revive.uc" | wc -l')" -gt 0 ] && ok "(its helper still runs)" || bad "its helper is gone: the next check proves nothing"
has "a call in that time is not lost: it looks again" "$(x 'ucode /usr/libexec/flux/ap-nets.uc status')" guest:blocked
has "and loads the filter again" "$(x 'nft list ruleset')" 'iifname "br-fx-*" drop'
# The way stays blocked: a network on the air is taken off after some questions, and comes back without help.
x 'for p in $(pgrep -f "^ucode .*ap-nets.uc up"); do kill $p; done; uci -q delete wireless.flux_net_guest_radio0.disabled; uci commit wireless
  export FLUX_NET_ASK=/tmp/ask FLUX_NET_WAITS="1 1 1 1 2"; (ucode /usr/libexec/flux/ap-nets.uc up >/dev/null 2>&1 &) ; sleep 3'
is "blocked for a moment: a network on the air stays there" "$(get wireless.flux_net_guest_radio0.disabled)" ""
x 'sleep 7'
is "blocked for longer: taken off the air" "$(get wireless.flux_net_guest_radio0.disabled)" 1
x 'sleep 5; printf "#!/bin/sh\necho heard 10.9.0.1\n" > /tmp/ask; sleep 5'
is "the way is free again, long after: on the air by itself" "$(x 'ucode /usr/libexec/flux/ap-nets.uc status' | cut -d' ' -f1)$(get wireless.flux_net_guest_radio0.disabled)" guest:ok
x 'for p in $(pgrep -f "^ucode .*(ap-nets.uc up|ap-revive.uc)"); do kill $p; done; rm -f /usr/libexec/flux/ap-revive.uc; mv /tmp/sv/ap-revive.uc /usr/libexec/flux/ 2>/dev/null; rm -rf /tmp/sv'
is "new password, same lane: stays on the air" "$(get wireless.flux_net_guest_radio0.key)$(get wireless.flux_net_guest_radio0.disabled)" changed12
apply "{\"nets\":[$(printf '%s' "$G" | sed 's/101/111/'),$I]}" >/dev/null
is "another lane: checked again first" "$(get wireless.flux_net_guest_radio0.disabled)" 1

echo "== a Gateway on the other end of the lane, and a guest"
apply "{\"nets\":[$G]}" >/dev/null
# Network namespaces without `ip netns` (it mounts /sys, which a rootless container may not).
x 'cat > /tmp/ns <<"EOF"
#!/bin/sh
# ns new <name> <port on this side> <bridge> | ns <name> <command...>
if [ "$1" = new ]; then
  unshare -n sleep 900 </dev/null >/dev/null 2>&1 & echo $! > /tmp/ns.$2; sleep 1
  ip link add $3 type veth peer name p$3; ip link set p$3 netns $(cat /tmp/ns.$2); ip link set $3 master $4 up
  /tmp/ns $2 ip link set lo up; /tmp/ns $2 ip link set p$3 name eth0; exec /tmp/ns $2 ip link set eth0 up
fi
n=$(cat /tmp/ns.$1); shift; exec nsenter -t $n -n "$@"
EOF
chmod 755 /tmp/ns'
x 'ubus call network reload; sleep 4; ucode /usr/libexec/flux/ap-nets.uc rules
  /tmp/ns new gw vgw br-lan; /tmp/ns new g vg br-fx-guest; /tmp/ns new g2 vg2 br-lan
  /tmp/ns gw ip link add link eth0 name lane address 02:00:00:00:00:01 type vlan id 101
  /tmp/ns gw ip link set lane up; /tmp/ns gw ip addr add 10.9.0.1/24 dev lane
  /tmp/ns gw dnsmasq -C /dev/null -p0 -i lane --bind-interfaces -F 10.9.0.50,10.9.0.90,5m -l /tmp/gw.leases -x /tmp/gw.pid
  /tmp/ns g ip addr add 10.9.0.77/24 dev eth0
  /tmp/ns g2 ip link add link eth0 name lane type vlan id 101; /tmp/ns g2 ip link set lane up; /tmp/ns g2 ip addr add 10.9.0.88/24 dev lane
  sleep 2; for p in $(pgrep -f "^ucode .*ap-nets.uc up"); do kill $p; done; rm -f /var/run/flux-ap-nets.*
  ucode /usr/libexec/flux/ap-nets.uc up >/dev/null 2>&1 </dev/null & sleep 6'
is "hears the Gateway through the lane" "$(x 'ucode /usr/libexec/flux/ap-nets.uc status')" guest:ok
is "takes no address from it" "$(x 'ip -4 addr show br-fx-guest | grep -c inet')" 0
x '/tmp/ns g ping -c2 -W2 10.9.0.1 >/dev/null 2>&1' && ok "a guest reaches the Gateway" || bad "a guest does not reach the Gateway"
# g2 = a guest of another access point on the same lane.
x '/tmp/ns g ping -c2 -W1 10.9.0.88 >/dev/null 2>&1' && bad "guests of two access points reach each other" || ok "guests of two access points do not reach each other"
# A frame from the other end of the lane whose sender is not the Gateway's address: does it arrive in the guest network?
x 'apk info -e socat || apk add socat' >/dev/null
frame() { x "printf 'table netdev t {}\ndelete table netdev t\ntable netdev t { chain c { type filter hook ingress device \"br-fx-guest\" priority 0; ether type 0x$1 counter; }; }\n' | nft -f -
  printf '\377\377\377\377\377\377\002\000\000\000\000\011$2 a frame of sixty bytes, so that nothing on the way calls it short' | /tmp/ns gw socat -u - INTERFACE:lane; sleep 1
  nft list table netdev t | sed -n 's/.*counter packets \([0-9]*\).*/\1/p'; nft delete table netdev t"; }
is "the routers' key messages for fast roaming get through (HW-161)" "$(frame 88b7 '\210\267')" 1
is "the announcement that a device is at another access point now, too (HW-158)" "$(frame 0006 '\000\006')" 1
is "nothing else from a stranger does" "$(frame 88b5 '\210\265')" 0
x 'nft delete table netdev flux_ap_nets; /tmp/ns g ping -c2 -W2 10.9.0.88 >/dev/null 2>&1' && ok "(without the filter they would: the check is real)" || bad "the check above proves nothing"
# This router's LAN address, asked for directly: does the packet arrive? An answer is not needed for an attack.
# rp_filter 0 as on a router; a container takes over the computer's setting.
arrived() { x 'echo 0 > /proc/sys/net/ipv4/conf/br-fx-guest/rp_filter; M=$(cat /sys/class/net/br-fx-guest/address)
  /tmp/ns g ip route replace 192.168.77.2 dev eth0; /tmp/ns g ip neigh replace 192.168.77.2 lladdr $M dev eth0
  printf "table inet t {}\ndelete table inet t\ntable inet t { chain c { type filter hook input priority -200; iifname \"br-fx-guest\" ip daddr 192.168.77.2 counter; }; }\n" | nft -f -
  /tmp/ns g ping -c3 -W1 192.168.77.2 >/dev/null 2>&1; nft list table inet t | sed -n "s/.*counter packets \([0-9]*\).*/\1/p"; nft delete table inet t'; }
is "nothing of a guest arrives at this router" "$(arrived)" 0
# The same over IPv6. Flux keeps IPv6 off on this bridge, so there is no address to reach. Even with one, the filter holds.
arrived6() { x 'L=$(ip -6 addr show dev br-fx-guest scope link | sed -n "s/.*inet6 \([^/]*\).*/\1/p" | head -1); [ -n "$L" ] || { echo none; exit; }; /tmp/ns g ping -6 -c2 -W1 $L%eth0 >/dev/null 2>&1 && echo yes || echo no'; }
is "no IPv6 address of this router in the guest network" "$(arrived6)" none
# (OpenWrt's own firewall would refuse it too, so it is taken away here: only Flux's filter is left.)
x 'nft delete table inet fw4 2>/dev/null; echo 0 > /proc/sys/net/ipv6/conf/br-fx-guest/disable_ipv6; ip link set br-fx-guest down; ip link set br-fx-guest up; sleep 4'
is "forced on: a guest still does not reach it" "$(arrived6)" no
x 'nft delete table inet flux_ap_nets'
is "(without the filter it would: the check is real)" "$(arrived)" 3
is "(IPv6: the same)" "$(arrived6)" yes
# A switch that takes the tag off: the LAN's own DHCP server answers in the guest network.
x 'kill $(cat /tmp/gw.pid); ip link set br-lan.101 nomaster; /tmp/ns gw ip addr add 192.168.77.1/24 dev eth0; ip link set vgw master br-fx-guest
  /tmp/ns gw dnsmasq -C /dev/null -p0 -i eth0 --bind-interfaces -F 192.168.77.50,192.168.77.90,5m -l /tmp/gw2.leases -x /tmp/gw.pid
  sleep 2; ucode /usr/libexec/flux/ap-nets.uc up >/dev/null 2>&1 </dev/null & sleep 7'
is "a lane mixed with the LAN is refused" "$(x 'ucode /usr/libexec/flux/ap-nets.uc status')$(get wireless.flux_net_guest_radio0.disabled)" guest:mixed1
x 'kill $(cat /tmp/gw.pid /tmp/ns.gw /tmp/ns.g /tmp/ns.g2)'

echo "== leaving"
is "removed" "$(x 'ucode /usr/libexec/flux/ap-nets.uc drop')" 1
is "network file as before" "$(x 'uci show network' | md5sum)" "$N"
is "wireless file as before" "$(x 'uci show wireless' | md5sum)" "$W"
hasnt "filter gone" "$(x 'nft list ruleset')" flux_ap_nets
is "nothing to remove the second time" "$(x 'ucode /usr/libexec/flux/ap-nets.uc drop')" 0
docker cp "$ROOT/openwrt/files-mesh/etc/hotplug.d/iface/97-flux-ap-nets" "$C:/tmp/97-ap-nets" >/dev/null
x 'nft add table inet flux_ap_nets; echo "{}" > /var/run/flux-ap-nets.json'
has "(a filter left over by a restored backup)" "$(x 'nft list ruleset')" flux_ap_nets
x 'ACTION=ifup INTERFACE=lan sh /tmp/97-ap-nets'
hasnt "the next network that changes takes it away" "$(x 'nft list ruleset')" flux_ap_nets
is "and its state" "$(x 'ls /var/run/flux-ap-nets.json 2>/dev/null')" ""

echo "== the same through flux.mesh, as the Gateway sends it"
docker cp "$ROOT/openwrt/files-mesh/usr/libexec/rpcd/flux.mesh" "$C:/usr/libexec/rpcd/flux.mesh" >/dev/null
x 'chmod 755 /usr/libexec/rpcd/flux.mesh; apk add ucode-mod-digest >/dev/null 2>&1; touch /etc/config/flux
  uci set flux.mesh=mesh; uci set flux.mesh.role=agent; uci set flux.mesh.mode=adopt; uci commit flux'
mesh() { printf '%s' "$2" | docker exec -i "$C" /usr/libexec/rpcd/flux.mesh call "$1" | tr -d '\n\t '; }
MAIN='"country":"DE","ssids":[{"band":"2g","ssid":"Home","enc":"psk2","key":"mainmain1"}]'
has "sync answers that it knows these networks" "$(mesh sync_wifi "{\"payload\":{\"profile_rev\":\"r1\",$MAIN,\"nets\":[$G,$I]}}")" '"nets":true'
is "networks written by the sync" "$(get wireless.flux_net_guest_radio0.ssid)$(get wireless.flux_net_iot_radio0.ssid)" VisitorsThings
is "main Wi-Fi synced as before" "$(get wireless.main.ssid)$(get wireless.main.network)" Homelan
has "status names both" "$(mesh status '{}')" '"nets":"guest:'
mesh sync_wifi "{\"payload\":{\"profile_rev\":\"r2\",$MAIN}}" >/dev/null
is "a Gateway that does not know these networks takes nothing away" "$(get wireless.flux_net_guest_radio0.ssid)" Visitors
mesh sync_wifi "{\"payload\":{\"profile_rev\":\"r3\",$MAIN,\"nets\":[]}}" >/dev/null
is "none shared any more: gone" "$(x 'uci show network; uci show wireless' | grep -c flux_net_)" 0
is "main Wi-Fi stays" "$(get wireless.main.ssid)" Home
mesh sync_wifi "{\"payload\":{\"profile_rev\":\"r4\",$MAIN,\"nets\":[$G]}}" >/dev/null
is "(it was there before)" "$(x 'uci show network' | grep -c '^network.flux_net_guest=')" 1
mesh set_mode '{"mode":"monitor"}' >/dev/null
is "Monitored AP: gone" "$(x 'uci show network; uci show wireless' | grep -c flux_net_)" 0
x 'uci set flux.mesh.role=agent; uci set flux.mesh.mode=adopt; uci commit flux'
mesh sync_wifi "{\"payload\":{\"profile_rev\":\"r5\",$MAIN,\"nets\":[$G]}}" >/dev/null
is "(it was there before)" "$(x 'uci show network' | grep -c '^network.flux_net_guest=')" 1
mesh leave '{}' >/dev/null
is "left the mesh: gone" "$(x 'uci show network; uci show wireless' | grep -c flux_net_)" 0
hasnt "left the mesh: filter gone" "$(x 'nft list ruleset')" flux_ap_nets

echo "== the Gateway's revision"
x 'uci set flux.mesh.role=controller; uci commit flux; uci set network.guest=interface; uci set network.guest.device=br-guest; uci set network.guest.ipaddr=10.9.0.1
  uci set wireless.g=wifi-iface; uci set wireless.g.device=radio0; uci set wireless.g.mode=ap; uci set wireless.g.network=guest; uci set wireless.g.ssid=Visitors; uci set wireless.g.key=welcome12; uci commit'
rev() { mesh status '{}' | sed 's/.*"profile_rev":"\([^"]*\)".*/\1/'; }
R0="$(rev)"
x 'uci set network.flux_share_guest=device; uci set network.flux_share_guest.vid=101; uci commit network'; R1="$(rev)"
[ -n "$R0" ] && [ "$R0" != "$R1" ] && ok "sharing marks the access points out of sync" || bad "revision $R0 -> $R1"
x 'uci set wireless.g.key=changed12; uci commit wireless'; R2="$(rev)"
[ "$R2" != "$R1" ] && ok "a new guest password too" || bad "revision $R1 -> $R2"
x 'uci delete network.flux_share_guest; uci set wireless.g.key=changed13; uci commit'
is "not shared: guest settings do not count" "$(rev)" "$R0"
exit $fail
