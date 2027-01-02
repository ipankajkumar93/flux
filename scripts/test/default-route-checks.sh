#!/bin/sh
# usage: scripts/test/default-route-checks.sh <throw-away-openwrt-container>
# e.g.: docker run -d --privileged --name fx-route ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
# A tunnel that carries all traffic goes down: the real netifd loses the internet route (shown first, without Flux),
# and 97-flux-route + default-route.uc put it back. Never run it against a real router: it replaces the network config.
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
C=${1:?container name or id}
D=$(command -v docker || command -v podman)
fail=0
x() { $D exec -i "$C" sh -c "$1" 2>/dev/null; }
is() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1 (got '$2', want '$3')"; fail=1; fi; }
way() { x "ip -4 route show table main | sed -n 's/^default *//p' | sed 's/ *$//' | sort | tr '\n' ';'"; }
SCRIPTS="usr/libexec/flux/default-route.uc etc/hotplug.d/iface/97-flux-route"

x 'rm -f /etc/hotplug.d/iface/*flux*; for d in wana wanb tuna tunb; do ip link add $d type dummy; done
mkdir -p /usr/libexec/flux /etc/hotplug.d/iface
ip -4 route show table main | grep ^default | while read -r r; do ip route del $r; done'
# net <option lines of wan>: a line, a second line (metric 20) and two tunnels, as plain interfaces with a route each.
net() {
	x "cat > /etc/config/network" <<EOF
config interface loopback
	option device lo
	option proto static
	list ipaddr 127.0.0.1/8
config interface wan
	option device wana
	option proto static
$1
config interface wanb
	option device wanb
	option proto static
	option ipaddr 192.168.78.2
	option netmask 255.255.255.0
	option gateway 192.168.78.1
	option metric 20
$(for t in a b; do printf 'config interface vpnc_%s\n\toption device tun%s\n\toption proto static\n\toption auto 0\n\toption ipaddr 10.9.%s.2\n\toption netmask 255.255.255.255\nconfig route r_%s\n\toption interface vpnc_%s\n\toption target 0.0.0.0/0\n' $t $t "$([ $t = a ] && echo 8 || echo 9)" $t $t; done)
EOF
	x '/etc/init.d/network restart; sleep 5'
}
LINE='	option ipaddr 192.168.77.2
	option netmask 255.255.255.0
	option gateway 192.168.77.1'
BOTH='via 192.168.77.1 dev wana;via 192.168.78.1 dev wanb  metric 20;'

echo "--- without Flux: the fault itself"
net "$LINE"
is "two lines" "$(way)" "$BOTH"
x 'ifup vpnc_a; sleep 2'
is "tunnel up: its route replaces the one of the line" "$(way)" "dev tuna scope link;via 192.168.78.1 dev wanb  metric 20;"
x 'ifdown vpnc_a; sleep 2'
is "tunnel down: the line has no route" "$(way)" "via 192.168.78.1 dev wanb  metric 20;"

echo "--- with Flux"
for f in $SCRIPTS; do
	$D cp "$ROOT/openwrt/files/$f" "$C:/$f" >/dev/null 2>&1
	x "chmod 755 /$f"
done
net "$LINE"
x 'ifup vpnc_a; sleep 2; ifdown vpnc_a; sleep 2'
is "tunnel switched off: the route of the line is back" "$(way)" "$BOTH"
x 'ifup vpnc_a; sleep 2; ifup vpnc_b; sleep 2; ifdown vpnc_a; sleep 2'
is "the other tunnel still carries the traffic: not touched" "$(way)" "dev tunb scope link;via 192.168.78.1 dev wanb  metric 20;"
x 'ifup vpnc_a; sleep 2; uci delete network.vpnc_a; uci delete network.r_a; uci delete network.vpnc_b; uci delete network.r_b
uci commit network; ubus call network reload; sleep 4'
is "both tunnels removed (as the VPN page does): the route of the line is back" "$(way)" "$BOTH"
x 'ifdown wan; sleep 2'
is "the line itself switched off: its route goes and stays away" "$(way)" "via 192.168.78.1 dev wanb  metric 20;"
x 'ifup wan; sleep 2'
is "and comes back with it" "$(way)" "$BOTH"
is "nothing to do: nothing added" "$(x '/usr/libexec/flux/default-route.uc')" '{ "added": [ ] }'
x 'ip route del default dev wana; ACTION=ifup INTERFACE=x sh /etc/hotplug.d/iface/97-flux-route'
is "only when an interface goes down" "$(way)" "via 192.168.78.1 dev wanb  metric 20;"

echo "--- a gateway outside the network of the address"
net '	option ipaddr 192.168.77.2
	option netmask 255.255.255.255
config route gw
	option interface wan
	option target 0.0.0.0/0
	option gateway 192.168.99.1
	option onlink 1'
before=$(way)
x 'ifup vpnc_a; sleep 2; ifdown vpnc_a; sleep 2'
is "the same route as before" "$(way)" "$before"
case "$before" in *"192.168.99.1 dev wana"*) ;; *) echo "  FAIL  netifd did not make the route ($before)"; fail=1 ;; esac

[ $fail = 0 ] && echo "ALL PASSED" || echo "FAILED"
exit $fail
