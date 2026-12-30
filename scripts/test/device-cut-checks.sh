#!/bin/sh
# usage: scripts/test/device-cut-checks.sh <running-openwrt-container>
# e.g.: docker run -d --name fx-cut --cap-add NET_ADMIN --cap-add SYS_ADMIN --cap-add NET_RAW \
#         --sysctl net.ipv4.ip_forward=1 ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
# HW-75: Pause / Block / Schedule must end connections that are already open. Runs fw-rules.uc for real between a
# device (netns dev) and a server (netns srv), behind a chain that accepts established traffic first, as fw4 does,
# and optionally offloads it. Never run it against a real router: it replaces its firewall.
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
C=${1:?container name or id}
D=$(command -v docker || command -v podman)
fail=0
x() { $D exec "$C" sh -c "$1" 2>/dev/null; }
is() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1 (got '$2', want '$3')"; fail=1; fi; }

x "mkdir -p /usr/libexec/flux /t; /etc/init.d/firewall stop; /etc/init.d/firewall disable; nft flush ruleset"
$D cp "$ROOT/openwrt/files/usr/libexec/flux/fw-rules.uc" "$C:/usr/libexec/flux/fw-rules.uc" >/dev/null 2>&1
x "[ -x /usr/libexec/ip-full ] && command -v tc && command -v nsenter || { apk update; apk add ip-full tc-tiny nsenter; }" >/dev/null
x "chmod 755 /usr/libexec/flux/fw-rules.uc
for n in dev srv; do ip netns del \$n; ip link del r-\$n; ip netns add \$n; ip link add r-\$n type veth peer name eth0 netns \$n; done
nsenter --net=/var/run/netns/dev ip link set eth0 address 02:71:00:00:01:10
ip addr add 10.71.1.1/24 dev r-dev; ip addr add 10.71.2.1/24 dev r-srv; ip link set r-dev up; ip link set r-srv up
nsenter --net=/var/run/netns/dev ip addr add 10.71.1.10/24 dev eth0; nsenter --net=/var/run/netns/dev ip link set eth0 up; nsenter --net=/var/run/netns/dev ip route add default via 10.71.1.1
nsenter --net=/var/run/netns/srv ip addr add 10.71.2.10/24 dev eth0; nsenter --net=/var/run/netns/srv ip link set eth0 up; nsenter --net=/var/run/netns/srv ip route add default via 10.71.2.1
echo '{\"zones\":[{\"name\":\"wan\",\"match_devices\":[\"r-srv\"]}]}' > /t/state
printf 'x' > /t/x; mkdir -p /t/www; dd if=/dev/zero of=/t/www/big bs=1M count=300"
is "the device reaches the server" "$(x "nsenter --net=/var/run/netns/dev ping -c1 -W2 10.71.2.10 >/dev/null && echo yes")" "yes"

fw4() { # $1 = offload
	x "nft destroy table inet fw4; nft -f - <<N
table inet fw4 {
	$([ "$1" = 1 ] && echo 'flowtable ft { hook ingress priority 0; devices = { r-dev, r-srv }; }')
	chain forward { type filter hook forward priority filter; policy drop;
		$([ "$1" = 1 ] && echo 'meta l4proto { tcp, udp } flow offload @ft')
		ct state established,related accept
		iifname r-dev accept
	}
}
N"
}
RULE="config rule\n\toption name 'NAME'\n\toption src '*'\n\toption dest 'wan'\n\toption src_mac '02:71:00:00:01:10'\n\toption proto 'all'\n\toption target 'REJECT'\n\toption enabled '1'\n"
apply() { # $1 = firewall config
	x "printf \"$1\" > /t/firewall; : > /t/flux; FLUX_UCI_FILE=/t/flux FLUX_FW_UCI_FILE=/t/firewall FLUX_FW4_STATE=/t/state /usr/libexec/flux/fw-rules.uc --apply; echo \$?"
}
bytes() { x "wc -c < /t/got"; }
start() { x "killall uclient-fetch uhttpd; rm -f /t/got; (nsenter --net=/var/run/netns/srv uhttpd -f -p 10.71.2.10:80 -h /t/www >/dev/null 2>&1 &)
nsenter --net=/var/run/netns/srv tc qdisc replace dev eth0 root tbf rate 40mbit burst 64k latency 100ms
sleep 1; (nsenter --net=/var/run/netns/dev uclient-fetch -q -O /t/got http://10.71.2.10/big >/dev/null 2>&1 &) ; sleep 2"; }
running() { a=$(bytes); sleep 1; b=$(bytes); [ "${b:-0}" -gt "${a:-0}" ] && echo yes || echo no; }

for off in 0 1; do
	echo "--- offloading $off"
	fw4 $off
	is "nothing blocked: no table" "$(apply "")$(x "nft list tables | grep -c 'inet flux'")" "00"
	start
	is "the download runs" "$(running)" "yes"
	x "nft insert rule inet fw4 forward position \$(nft -a list chain inet fw4 forward | sed -n 's/.*iifname \"r-dev\" accept # handle //p') ether saddr 02:71:00:00:01:10 reject"
	is "control: fw4's own rule refuses new connections ..." "$(x "nsenter --net=/var/run/netns/dev ping -c1 -W2 10.71.2.10 >/dev/null && echo open || echo refused")" "refused"
	is "control: ... but the download would go on" "$(running)" "yes"
	is "Pause: the rules load" "$(apply "$(echo "$RULE" | sed 's/NAME/Parental Pause: T/')")" "0"
	fw4 $off # a firewall reload renews fw4's table, which ends the offloading
	is "Pause: the running download stops" "$(running)" "no"
	is "Pause: a new connection is refused" "$(x "nsenter --net=/var/run/netns/dev uclient-fetch -q -T 3 -O /dev/null http://10.71.2.10/index && echo open || echo refused")" "refused"
	is "Pause: the router still answers the device" "$(x "nsenter --net=/var/run/netns/dev ping -c1 -W2 10.71.1.1 >/dev/null && echo yes")" "yes"
	is "Resume: the table is gone" "$(apply "")$(x "nft list tables | grep -c 'inet flux'")" "00"
	is "Resume: the device is online" "$(x "nsenter --net=/var/run/netns/dev ping -c1 -W2 10.71.2.10 >/dev/null && echo yes")" "yes"
done

echo "--- packets towards a silent device"
fw4 0
x "nsenter --net=/var/run/netns/dev ping -c1 -W1 10.71.2.10 >/dev/null; nsenter --net=/var/run/netns/srv ping -c1 -W1 10.71.1.10"
apply "$(echo "$RULE" | sed 's/NAME/Block: T/')" >/dev/null
is "its address is known before it sends anything" "$(x "nft list set inet flux cut4_027100000110 | grep -c 10.71.1.10")" "1"

echo "--- schedule"
H=$(x "date +%H"); N=$(printf '%02d' $(((${H#0} + 2) % 24)))
apply "" >/dev/null
timed() { echo "$RULE" | sed "s/NAME/Parental: T/;s/\\\\n\$/\\\\n\\\\toption start_time '$1'\\\\n\\\\toption stop_time '$2'\\\\n/"; }
start
is "the download runs" "$(running)" "yes"
apply "$(timed "$N:00" "$N:30")" >/dev/null
is "outside its hours the download goes on" "$(running)" "yes"
apply "$(timed 00:00:00 23:59:59)" >/dev/null
is "in its hours it stops" "$(running)" "no"
is "a backwards range does not break the table" "$(apply "$(timed 23:00 01:00)")" "0"
is "with offloading the start is noted for the watcher" "$(apply "config defaults\n\toption flow_offloading '1'\n$(timed 21:00 22:00)" >/dev/null; x "head -1 /var/run/flux-fw-rules.starts")" "1 21:00"

x "killall uclient-fetch uhttpd"
[ $fail = 0 ] && echo "ALL PASSED" || echo "FAILED"
exit $fail
