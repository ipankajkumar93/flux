#!/bin/sh
# usage: scripts/test/net-ipv6-checks.sh <throw-away-openwrt-container>
# IPv6 for the Guest and IoT networks (src/lib/netIpv6.ts) on a real 25.12 rootfs with packets: the settings come from
# the real code (net-ipv6-uci.ts), the devices are network namespaces that make their own address (SLAAC, as Android).
# Every "does not reach" has a control without the firewall, so that a broken test cannot pass.
# e.g.: docker run -d --privileged --name fx-v6 ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
# Needs network for `apk add ip-full unshare nsenter socat`.
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
C=${1:?container}
fail=0
ok() { echo "  PASS  $1"; }
bad() { echo "  FAIL  $1"; fail=1; }
x() { docker exec -i "$C" sh -c "$1" 2>/dev/null; }
is() { [ "$2" = "$3" ] && ok "$1" || bad "$1 (got '$2', want '$3')"; }
yes() { if x "$2"; then ok "$1"; else bad "$1"; fi; }
no() { if x "$2"; then bad "$1"; else ok "$1"; fi; }

x 'for i in 1 2 3 4 5 6; do apk info -e nsenter socat && break; apk update; apk add ip-full unshare nsenter socat || sleep 5; done' >/dev/null
x 'unshare -n true && [ -x /usr/bin/nsenter ]' || { echo "  FAIL  packages"; exit 1; }
x 'for f in /tmp/ns.*; do kill $(cat $f); done; killall socat dnsmasq; for l in vup vlan2 vg vg2 vi; do ip link del $l; done; rm -f /tmp/ns.*' # a run before this one
x 'sysctl -qw net.ipv6.conf.all.forwarding=1; cat > /tmp/ns <<"EOF"
#!/bin/sh
# ns new <name> <port on this side> [bridge] | ns <name> <command...>
if [ "$1" = new ]; then
  unshare -n sleep 3000 </dev/null >/dev/null 2>&1 & echo $! > /tmp/ns.$2; sleep 1
  ip link add $3 type veth peer name p$3; ip link set p$3 netns $(cat /tmp/ns.$2); ip link set $3 up
  [ -z "${4:-}" ] || ip link set $3 master $4
  /tmp/ns $2 ip link set lo up; /tmp/ns $2 ip link set p$3 name eth0; exec /tmp/ns $2 ip link set eth0 up
fi
n=$(cat /tmp/ns.$1); shift; exec nsenter -t $n -n "$@"
EOF
chmod 755 /tmp/ns
cat > /etc/config/network <<EOF
config interface loopback
	option device lo
	option proto static
	list ipaddr 127.0.0.1/8
config globals globals
	option ula_prefix fdaa:bbcc:dd00::/48
config device br_lan
	option name br-lan
	option type bridge
	option bridge_empty 1
config interface lan
	option device br-lan
	option proto static
	option ipaddr 192.168.77.1
	option netmask 255.255.255.0
	option ip6assign 60
config interface wan
	option device vup
	option proto static
	option ipaddr 10.99.0.1
	option netmask 255.255.255.0
	option ip6addr 2001:db8:ffff::1/64
	option ip6gw 2001:db8:ffff::2
EOF
uci -q delete dhcp.wan; uci -q delete dhcp.guest; uci -q delete dhcp.iot; uci set dhcp.lan=dhcp; uci set dhcp.lan.interface=lan; uci set dhcp.lan.ra=server; uci set dhcp.lan.dhcpv6=server; uci commit dhcp
mkdir -p /tmp/base; cp /etc/config/network /etc/config/dhcp /tmp/base/
[ -f /tmp/base/firewall ] || cp /etc/config/firewall /tmp/base/
/tmp/ns new net vup; for a in 2001:db8:ffff::2/64; do /tmp/ns net ip -6 addr add $a dev eth0 nodad; done
/tmp/ns net ip -6 addr add 2001:db8:dead::1/128 dev lo
# Listeners: the site in the internet, and on this router one port that nobody but the main network may use.
listen() { "$@" socat -u TCP6-LISTEN:5555,fork,reuseaddr /dev/null </dev/null >/dev/null 2>&1 & }
listen /tmp/ns net; listen env
sleep 1' >/dev/null

# <range of the provider> "<guest and iot choice>": from scratch, with fresh devices.
begin() {
  UCI=$(node --import "$ROOT/scripts/ts-resolve.mjs" "$HERE/net-ipv6-uci.ts" "" "$2") || exit 1
  x "for n in lan2 g g2 i; do [ -f /tmp/ns.\$n ] && kill \$(cat /tmp/ns.\$n); done; for l in vlan2 vg vg2 vi; do ip link del \$l; done
  for c in network dhcp firewall; do cp /tmp/base/\$c /etc/config/\$c; done
  $( [ "$1" = none ] || echo "uci set network.wan.ip6prefix=2001:db8:0:100::/$1; uci commit" )"
  printf '%s\ncommit\n' "$UCI" | docker exec -i "$C" uci batch >/dev/null 2>&1
  x '/etc/init.d/network restart; sleep 5; /etc/init.d/firewall restart; /etc/init.d/dnsmasq restart; /etc/init.d/odhcpd restart
  # Its jail has no /dev/urandom in a container: the same settings without the jail.
  /etc/init.d/dnsmasq stop; dnsmasq -C /var/etc/dnsmasq.conf.*
  /tmp/ns net ip -6 route replace 2001:db8::/32 via 2001:db8:ffff::1
  /tmp/ns new lan2 vlan2 br-lan; /tmp/ns new g vg br-guest; /tmp/ns new g2 vg2 br-guest; /tmp/ns new i vi br-iot
  /tmp/ns lan2 socat -u TCP6-LISTEN:5555,fork,reuseaddr /dev/null </dev/null >/dev/null 2>&1 &
  /tmp/ns i socat -u TCP6-LISTEN:5555,fork,reuseaddr /dev/null </dev/null >/dev/null 2>&1 &
  sleep 12' >/dev/null 2>&1
}
# A change on the running router, as the UI makes it.
change() { # "<from>" "<to>"
  { node --import "$ROOT/scripts/ts-resolve.mjs" "$HERE/net-ipv6-uci.ts" "$1" "$2"; echo commit; } | docker exec -i "$C" uci batch >/dev/null 2>&1
  x 'ubus call network reload; sleep 3; /etc/init.d/firewall reload; /etc/init.d/odhcpd reload; sleep 12' >/dev/null
}
# The usable address of a device: global (2) or private (f); deprecated ones do not count.
addr() { x "/tmp/ns $1 ip -6 addr show dev eth0 scope global | grep -v deprecated | sed -n 's/.*inet6 \($2[^/]*\).*/\1/p' | head -1"; }
half() { echo "$1" | cut -d: -f1-4; }
route6() { x "/tmp/ns $1 ip -6 route show default" | grep -c via; }
# <device> <address>
try() { echo "[ -n '$2' ] && /tmp/ns $1 socat -u /dev/null TCP6:[$2]:5555,connect-timeout=2"; }
router() { x "ip -6 addr show dev $1 | sed -n 's/.*inet6 \($2[^/]*\).*/\1/p' | head -1"; }
SITE=2001:db8:dead::1
# Not reached, and the device is told so instead of waiting (it tries for 2 s otherwise).
quick() { is "$1" "$(x "a=\$(cut -d. -f1 /proc/uptime); $(try "$2" $SITE) && echo reached; b=\$(cut -d. -f1 /proc/uptime); [ \$((b - a)) -le 1 ] && echo quick")" quick; }
nofw() { x 'fw4 flush' >/dev/null; }
fw() { x '/etc/init.d/firewall restart; /tmp/ns i ip -6 addr del 2001:db8:0:1ff::66/64 dev eth0; /tmp/ns i ip -6 route del default metric 5' >/dev/null; }

echo "== the provider gives /56: guest with internet, IoT private"
begin 56 "guest=full iot=local"
L=$(addr lan2 2); G=$(addr g 2); G2=$(addr g2 2)
is "the main network has the first part" "$(half "$L")" 2001:db8:0:100
is "guests have a part of their own" "$(half "$G")" 2001:db8:0:11f
yes "main network: internet" "$(try lan2 $SITE)"
yes "guest: internet" "$(try g $SITE)"
RG=$(router br-guest 2); RGU=$(router br-guest fdaa); RL=$(router br-lan 2); RLU=$(router br-lan fdaa); LU=$(addr lan2 f)
FE=$(router br-guest fe80)
yes "guest: names over IPv6" "/tmp/ns g nslookup -type=aaaa localhost $RGU 2>&1 | grep -q '^Name'"
for pair in "router, guest side:$RG" "router, guest side, private:$RGU" "router, main side:$RL" "router, main side, private:$RLU" "main device:$L" "main device, private:$LU"; do
  no "guest does not reach: ${pair%%:*}" "$(try g "${pair#*:}")"
done
no "guest does not reach: router, link-local" "$(try g "$FE%eth0")"
no "guest does not ping the router" "/tmp/ns g ping -6 -c1 -W2 $RG >/dev/null"
IU=$(addr i f)
no "guest does not reach: IoT device" "$(try g "$IU")"
is "IoT has a private address" "$(half "$IU" | cut -d: -f1-3)" fdaa:bbcc:dd00
is "IoT has no public one" "$(addr i 2)" ''
quick "IoT: the internet over IPv6 is refused, and at once" i
yes "main network reaches IoT (allowed)" "$(try lan2 "$IU")"
no "IoT does not reach a main device" "$(try i "$LU")"
no "IoT does not reach the router" "$(try i "$(router br-iot fdaa)")"
# An IoT device that gives itself a public address and a way out: does anything leave?
left() { x "/tmp/ns i ip -6 addr replace 2001:db8:0:1ff::66/64 dev eth0 nodad; /tmp/ns i ip -6 route replace default via $(router br-iot fe80) dev eth0 metric 5
  printf 'table inet t {}\ndelete table inet t\ntable inet t { chain c { type filter hook prerouting priority -300; iifname \"eth0\" ip6 saddr 2001:db8:0:1ff::66 counter; }; }\n' | /tmp/ns net nft -f -
  $(try i $SITE); /tmp/ns net nft list table inet t | sed -n 's/.*counter packets \([0-9]*\).*/\1/p'"; }
is "nothing of a cheating IoT device leaves" "$(left)" 0
nofw
[ "$(left)" -gt 0 ] && ok "(without the firewall it would: the check is real)" || bad "the check above proves nothing"
yes "(control: without the firewall a guest reaches the router)" "$(try g "$RL")"
yes "(control: … its link-local address)" "$(try g "$FE%eth0")"
yes "(control: … a main device)" "$(try g "$L")"
yes "(control: … an IoT device)" "$(try g "$IU")"
yes "(control: IoT reaches a main device)" "$(try i "$LU")"
fw

echo "== IoT with internet, guest off, on the running router"
UP=$(x 'ubus call network.interface.lan status | jsonfilter -e @.uptime')
change "guest=full iot=local" "guest=off iot=full"
I=$(addr i 2)
is "IoT has a part of its own" "$(half "$I" | cut -d: -f1-3)" 2001:db8:0
no "not the one of the main network" "[ '$(half "$I")' = 2001:db8:0:100 ]"
yes "IoT: internet" "$(try i $SITE)"
no "IoT does not reach a main device" "$(try i "$L")"
is "guest: no usable address left" "$(addr g 2)$(addr g f)" ''
is "guest: no way out left" "$(route6 g)" 0
is "the main network kept its address" "$(addr lan2 2)" "$L"
[ "$(x 'ubus call network.interface.lan status | jsonfilter -e @.uptime')" -gt "$UP" ] && ok "and was not restarted" || bad "the main network was restarted"

is "IoT keeps its place when guests go" "$(half "$I")" 2001:db8:0:11e
change "guest=off iot=full" "guest=full iot=full"
yes "guests are back: internet" "$(try g $SITE)"
yes "and IoT too" "$(try i $SITE)"
no "guest does not reach IoT, public address" "$(try g "$(addr i 2)")"
no "IoT does not reach a guest" "/tmp/ns i ping -6 -c1 -W2 $(addr g 2) >/dev/null"
change "guest=full iot=full" "guest=off iot=full"
yes "guests off once more: IoT stays online" "$(try i $SITE)"

echo "== everything off again"
change "guest=off iot=full" "guest=off iot=off"
is "IoT: nothing left" "$(addr i 2)$(addr i f)" ''
is "the main network is as before" "$(x 'uci show network.lan')" "$(x 'uci -c /tmp/base show network.lan')"
is "the main network kept its address" "$(addr lan2 2)" "$L"

echo "== a second network, made while the first one is in use"
begin 58 "iot=full"
L=$(addr lan2 2); UP=$(x 'ubus call network.interface.lan status | jsonfilter -e @.uptime')
change "iot=full" "iot=full guest=full"
# The device joins now, as a phone would after the network is on the air.
x 'ip link set vg master br-guest; /tmp/ns g ip link set eth0 down; /tmp/ns g ip link set eth0 up; sleep 8' >/dev/null
is "guest: a part of its own at once" "$(half "$(addr g 2)")" 2001:db8:0:11f
yes "guest: internet" "$(try g $SITE)"
yes "IoT: still online" "$(try i $SITE)"
is "the main network kept its address" "$(addr lan2 2)" "$L"
yes "main network: internet" "$(try lan2 $SITE)"
[ "$(x 'ubus call network.interface.lan status | jsonfilter -e @.uptime')" -gt "$UP" ] && ok "and was not restarted" || bad "the main network was restarted"

echo "== off in the order of a real apply: the address service first"
begin 56 "guest=full iot=local"
{ node --import "$ROOT/scripts/ts-resolve.mjs" "$HERE/net-ipv6-uci.ts" "guest=full iot=local" "guest=off iot=off"; echo commit; } | docker exec -i "$C" uci batch >/dev/null 2>&1
x '/etc/init.d/odhcpd reload; sleep 2; ubus call network reload; sleep 3; /etc/init.d/firewall reload; sleep 5' >/dev/null
is "guest: no way out left" "$(route6 g)" 0
quick "guest: a site over IPv6 fails at once, IPv4 is used" g
# The message "no way out any more" is sent once and unconfirmed: a sleeping Wi-Fi device misses it and keeps its route.
GW6=$(x "ip -6 addr show dev br-guest scope link | sed -n 's/.*inet6 \([0-9a-f:]*\).*/\1/p' | head -1")
x "/tmp/ns g ip -6 route replace default via $GW6 dev eth0"
is "a guest that missed the message still has its address and the way" "$(half "$(addr g 2)" | cut -d: -f1-3):$(route6 g)" 2001:db8:0:1
quick "... and is refused at once too, nothing hangs" g

echo "== one range only (/64): the main network keeps it"
begin 64 "guest=full iot=local"
L=$(addr lan2 2)
is "main network" "$(half "$L")" 2001:db8:0:100
yes "main network: internet" "$(try lan2 $SITE)"
is "guest has no public address" "$(addr g 2)" ''
quick "guest: a site over IPv6 fails at once, nothing hangs" g
is "IoT still has a private one" "$(half "$(addr i f)" | cut -d: -f1-3)" fdaa:bbcc:dd00

echo "== /60, used up by the main network: making room while it runs"
begin 60 "guest=off iot=off"
L=$(addr lan2 2); UP=$(x 'ubus call network.interface.lan status | jsonfilter -e @.uptime')
change "guest=off iot=off" "guest=full"
is "guest has nothing without room" "$(addr g 2)" ''
change "guest=full iot=off" "guest=full:room"
is "guest has a part" "$(half "$(addr g 2)")" 2001:db8:0:102
yes "guest: internet" "$(try g $SITE)"
is "the main network kept its address" "$(addr lan2 2)" "$L"
yes "main network: internet" "$(try lan2 $SITE)"
[ "$(x 'ubus call network.interface.lan status | jsonfilter -e @.uptime')" -gt "$UP" ] && ok "and was not restarted" || bad "the main network was restarted"

echo "== the provider changes the range"
x "uci set network.wan.ip6prefix=2001:db8:0:900::/60; uci commit network; ifup wan; sleep 25" >/dev/null
is "guest: new address, the old one is not used" "$(half "$(addr g 2)")" 2001:db8:0:902
is "main network too" "$(half "$(addr lan2 2)")" 2001:db8:0:900
yes "guest: internet" "$(try g $SITE)"

echo "== the provider gives no IPv6"
begin none "guest=full iot=local"
is "guest: no public address" "$(addr g 2)" ''
quick "guest: a site over IPv6 fails at once, nothing hangs" g
yes "IPv4 of the router works" "ping -c1 -W2 192.168.77.1 >/dev/null"

x 'for f in /tmp/ns.*; do kill $(cat $f); done'
[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "FAILED"; exit 1; }
