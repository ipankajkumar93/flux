#!/bin/sh
# usage: scripts/test/roam-names-checks.sh <throw-away-openwrt-container>
# roam-names.uc on a real 25.12 rootfs, with stand-ins for usteer and hostapd on ubus: the roaming service is
# restarted when it has no name for a running access point, and only then. The real thing: matrix row RN1.
# e.g.: docker run -d --cap-add=NET_ADMIN --name fx-rn ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
# Needs network for `apk add ucode-mod-uloop ucode-mod-ubus`.
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
C=${1:?container}
fail=0
ok() { echo "  PASS  $1"; }
bad() { echo "  FAIL  $1"; fail=1; }
x() { docker exec -i "$C" sh -c "$1"; }
# stop /tmp/<name>.uc (this rootfs has no pkill)
end() { x "for p in /proc/[0-9]*; do tr '\\0' ' ' < \$p/cmdline 2>/dev/null | grep -q '^ucode /tmp/$1.uc' && kill \${p#/proc/}; done; sleep 1; true"; }
run() { x "setsid ucode /tmp/$1.uc >/dev/null 2>&1 </dev/null & sleep 1"; }
is() { [ "$2" = "$3" ] && ok "$1" || bad "$1 (got '$2', want '$3')"; }

x '[ -f /usr/lib/ucode/uloop.so ] && [ -f /usr/lib/ucode/ubus.so ] || { apk update; apk add ucode-mod-uloop ucode-mod-ubus; }; mkdir -p /usr/libexec/flux' >/dev/null 2>&1
docker cp "$ROOT/openwrt/files-mesh/usr/libexec/flux/roam-names.uc" "$C:/usr/libexec/flux/roam-names.uc" >/dev/null
docker cp "$ROOT/openwrt/files-mesh/etc/init.d/flux-roam" "$C:/etc/init.d/flux-roam" >/dev/null
# usteer: reads the name of the access point once, when it starts (or never: /tmp/rn.never).
x 'cat > /tmp/usteer.uc' <<'EOF'
import * as ubus from 'ubus'; import * as uloop from 'uloop'; import { access } from 'fs';
uloop.init(); let c = ubus.connect(); let name = '';
let st = c.call('hostapd.phy1-ap0', 'get_status');
if (st?.status == 'ENABLED' && !access('/tmp/rn.never')) name = st.ssid;
c.publish('usteer', { local_info: { call: (r) => r.reply({ 'hostapd.phy1-ap0': { ssid: name } }), args: {} } });
uloop.run();
EOF
# hostapd: starts broadcasting when /tmp/rn.up exists.
x 'cat > /tmp/hostapd.uc' <<'EOF'
import * as ubus from 'ubus'; import * as uloop from 'uloop'; import { access } from 'fs';
uloop.init(); let c = ubus.connect();
c.publish('hostapd.phy1-ap0', { get_status: { call: (r) => r.reply(access('/tmp/rn.up') ? { status: 'ENABLED', ssid: 'Home' } : { status: 'DFS', ssid: 'Home' }), args: {} } });
uloop.run();
EOF
x 'cat > /etc/init.d/usteer' <<'EOF'
#!/bin/sh
case "$1" in
restart)
	echo r >> /tmp/rn.count
	for p in /proc/[0-9]*; do tr '\0' ' ' < $p/cmdline 2>/dev/null | grep -q '^ucode /tmp/usteer.uc' && kill ${p#/proc/}; done
	sleep 1
	setsid ucode /tmp/usteer.uc >/dev/null 2>&1 </dev/null &
	;;
esac
EOF
x 'chmod +x /etc/init.d/usteer /etc/init.d/flux-roam'
count() { x 'cat /tmp/rn.count 2>/dev/null | wc -l' | tr -d ' '; }
name() { x 'ubus call usteer local_info | jsonfilter -e "@[\"hostapd.phy1-ap0\"].ssid"'; }
begin() { # <state files that exist: up never>
  x '/etc/init.d/flux-roam stop >/dev/null 2>&1; true'; end usteer; end hostapd
  x "rm -f /tmp/rn.*; for f in $1; do touch /tmp/rn.\$f; done"
  run hostapd; run usteer
  x '/etc/init.d/flux-roam start >/dev/null 2>&1'
}

echo "== it runs under procd"
begin up
is "running" "$(x 'ubus call service list "{\"name\":\"flux-roam\"}" | jsonfilter -e "@[\"flux-roam\"].instances.*.running"')" true
echo "== name known: left alone"
sleep 10
is "no restart" "$(count)" 0

echo "== the access point starts late (Wi-Fi uplink, DFS)"
begin ''
sleep 14
is "not started yet: no restart" "$(count)" 0
is "the name is missing" "$(name)" ''
x 'touch /tmp/rn.up'
sleep 16
is "one restart" "$(count)" 1
is "the name is there" "$(name)" Home
sleep 10
is "and no more" "$(count)" 1

echo "== a new access point on a running router"
x 'rm /tmp/rn.up'; end hostapd; run hostapd; end usteer; run usteer; x 'touch /tmp/rn.up'
sleep 18
is "restarted once more" "$(count)" 2
is "the name is there" "$(name)" Home

echo "== off the air after a Wi-Fi reload, hostapd says ENABLED (HW-134)"
if x 'ip link add phy1-ap0 type veth peer name rn-peer 2>/dev/null && ip link set phy1-ap0 up'; then
	# busybox ip ignores the name of the other end
	peer=$(x 'ls /sys/class/net | grep -E "^(veth|rn-peer)" | head -1')
	begin 'up never'
	sleep 25
	is "no restart is spent while it has no carrier" "$(count)" 0
	x "rm /tmp/rn.never; ip link set $peer up"
	sleep 16
	is "one restart once it is on the air" "$(count)" 1
	is "the name is there" "$(name)" Home
	x 'ip link del phy1-ap0'
else
	bad "needs a container with --cap-add=NET_ADMIN"
fi

echo "== the name never comes: it gives up"
begin 'up never'
sleep 55
is "three restarts" "$(count)" 3

echo "== usteer is not running: nothing to do"
begin up
end usteer; x 'rm -f /tmp/rn.count'
sleep 10
is "not started by Flux" "$(count)" 0

end usteer; end hostapd
x '/etc/init.d/flux-roam stop; rm -f /tmp/rn.* /etc/init.d/usteer /etc/init.d/flux-roam; true' >/dev/null 2>&1
[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "FAILED"; exit 1; }
