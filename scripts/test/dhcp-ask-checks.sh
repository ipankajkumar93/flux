#!/bin/sh
# usage: scripts/test/dhcp-ask-checks.sh [image]
# LAN-06: the helper `dhcp-ask` with the real udhcpc and dnsmasq of OpenWrt 25.12. Two throwaway containers on a
# network of their own: "a" is the router with its own DHCP server, "b" the second one. `ubus` in "a" is a stand-in
# for netifd. Nothing reaches the host's network (podman/docker network with --internal).
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
IMG=${1:-ghcr.io/openwrt/rootfs:x86_64-25.12.7}
P=$(command -v podman || command -v docker)
N=fx-dhcp-net
fail=0
a() { "$P" exec -i fx-dhcp-a sh -c "$1"; }
b() { "$P" exec -i fx-dhcp-b sh -c "$1"; }
clean() { "$P" rm -f -t 0 fx-dhcp-a fx-dhcp-b >/dev/null 2>&1; "$P" network rm "$N" >/dev/null 2>&1; }
is() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1: $2"; fail=1; fi; }
clean
trap clean EXIT
"$P" network create --internal --subnet 10.77.0.0/24 "$N" >/dev/null || exit 1
for c in a b; do "$P" run -d --privileged --network "$N" --name "fx-dhcp-$c" "$IMG" /bin/sh -c 'sleep 600' >/dev/null || exit 1; done

"$P" cp "$HERE/../../openwrt/files/usr/libexec/flux/dhcp-ask" fx-dhcp-a:/usr/libexec/dhcp-ask
b 'ip addr flush dev eth0; ip addr add 10.77.0.9/24 dev eth0'
a 'ip addr flush dev eth0; ip addr add 10.77.0.1/24 dev eth0; mkdir -p /tmp/bin
cat > /tmp/bin/ubus <<EOF
#!/bin/sh
echo "{\"interface\":[{\"interface\":\"lan\",\"up\":true,\"l3_device\":\"eth0\",\"device\":\"eth0\",\"proto\":\"static\"},{\"interface\":\"wan\",\"up\":true,\"l3_device\":\"eth0\",\"device\":\"eth0\",\"proto\":\"dhcp\"},{\"interface\":\"guest\",\"up\":false,\"proto\":\"static\"}]}"
EOF
chmod +x /tmp/bin/ubus
cat > /etc/config/network <<EOF
config interface lan
	option proto static
config interface wan
	option proto dhcp
config interface guest
	option proto static
EOF
cat > /etc/config/dhcp <<EOF
config dhcp lan
	option interface lan
config dhcp wan
	option interface wan
config dhcp guest
	option interface guest
EOF
dnsmasq -C /dev/null --port=0 --interface=eth0 --bind-interfaces --pid-file=/tmp/own.pid --dhcp-leasefile=/tmp/leases --dhcp-range=10.77.0.100,10.77.0.110,2m'
is "the router's own server runs" "$(a 'sleep 1; kill -0 "$(cat /tmp/own.pid)" && echo yes')" yes
is "and answers others" "$(b 'udhcpc -f -q -n -t 3 -T 2 -i eth0 -s /bin/true 2>&1 | grep -c "obtained from 10.77.0.1"')" 1
ask() { a 'PATH=/tmp/bin:$PATH sh /usr/libexec/dhcp-ask'; }
none='{"available":true,"servers":[]}'

is "only its own server: nothing is reported" "$(ask)" "$none"
b 'dnsmasq -C /dev/null --port=0 --interface=eth0 --bind-interfaces --pid-file=/tmp/d.pid --dhcp-leasefile=/tmp/leases --dhcp-range=10.77.0.200,10.77.0.210,2m'
is "a second server is named, once, with its network" "$(ask)" '{"available":true,"servers":[{"network":"lan","ip":"10.77.0.9"}]}'
sleep 1
ask >/dev/null
is "asking again takes no second address" "$(b 'wc -l < /tmp/leases')" 1
is "the router keeps its address and gets no other" "$(a 'ip -4 -o addr show dev eth0 | grep -c inet; ip -4 -o addr show dev eth0 | grep -c " 10.77.0.1/"' | tr '\n' ' ')" "1 1 "
a 'uci set dhcp.lan.ignore=1; uci commit dhcp'
is "a router that hands out no addresses does not ask" "$(ask)" "$none"
a 'uci delete dhcp.lan.ignore; uci commit dhcp'
b 'kill "$(cat /tmp/d.pid)"; sleep 1'
is "it stops: nothing is reported any more" "$(ask)" "$none"

[ "$fail" = 0 ] && echo "DHCP-ASK CHECKS: ALL PASSED" || echo "DHCP-ASK CHECKS: FAILURES"
exit $fail
