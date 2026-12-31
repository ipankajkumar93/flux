#!/bin/sh
# usage: scripts/test/roam-leftover-checks.sh <throw-away-openwrt-container>
# roam-leftover.uc (HW-158, HW-162) on a real 25.12 rootfs: a real bridge that learns from real frames, the kernel's own messages,
# and a stand-in for hostapd on ubus that notes what it is asked to forget. The real thing: matrix row MESH-14.
# Container: see ap-nets-checks.sh (privileged). Needs network for `apk add socat ip-full ucode-mod-nl80211 ucode-mod-socket`.
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
C=${1:?container name or id}
D=$(command -v docker || command -v podman)
fail=0
x() { $D exec -i "$C" sh -c "$1" 2>/dev/null; }
is() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1 (got '$2', want '$3')"; fail=1; fi; }
R=/usr/libexec/flux/roam-leftover.uc

x 'apk info -e socat ip-full ucode-mod-nl80211 ucode-mod-socket ucode-mod-rtnl ucode-mod-uloop ucode-mod-ubus || { apk update; apk add socat ip-full ucode-mod-nl80211 ucode-mod-socket ucode-mod-rtnl ucode-mod-uloop ucode-mod-ubus; }; mkdir -p /t/lo /usr/libexec/flux' >/dev/null
$D cp "$ROOT/openwrt/files-mesh$R" "$C:$R" >/dev/null 2>&1
end() { x 'for p in /proc/[0-9]*; do tr "\0" " " < $p/cmdline | grep -qE "^(/usr/bin/)?ucode (/t/lo/hostapd|/usr/libexec/flux/roam-leftover)" && kill ${p#/proc/}; done'; }
end
x 'cat > /t/lo/hostapd.uc' <<'U'
import * as ubus from 'ubus'; import * as uloop from 'uloop'; import { readfile, open } from 'fs';
uloop.init(); let c = ubus.connect();
const make = (dev) => c.publish('hostapd.' + dev, {
	get_clients: { call: (r) => r.reply({ clients: json(readfile('/t/lo/' + dev) || '{}') }), args: {} },
	del_client: { call: (r) => { let f = open('/t/lo/did', 'a'), a = r.args; f.write(`${dev} ${a.addr} ${a.reason} ${a.deauth} ${a.ban_time}\n`); f.close(); r.reply({}); }, args: { addr: '', reason: 0, deauth: true, ban_time: 0 } }
});
let a = make('loap0'), b = make('loap1');
uloop.run();
U
x 'for l in loap0 loap1 locab brlo; do ip link del $l; done; ip link add brlo type bridge; ip link set brlo up
for l in loap0 loap1 locab; do ip link add $l type veth peer name p$l; ip link set $l master brlo; ip link set $l up; ip link set p$l up; done
setsid ucode /t/lo/hostapd.uc >/dev/null 2>&1 </dev/null &
sleep 1; FLUX_LEFTOVER_WIFI="loap0 loap1 loguest" FLUX_LEFTOVER_STATIONS=/t/lo/silent setsid ucode '$R' >/t/lo/out 2>&1 </dev/null & sleep 1'
M=02:00:00:00:aa
# A frame of device <n> (0 to 7: an octal digit) comes in at this port.
from() { x "printf '\\377\\377\\377\\377\\377\\377\\002\\000\\000\\000\\252\\00$2\\210\\265 a frame of sixty bytes, so that nothing on the way calls it short' | socat -u - INTERFACE:p$1"; }
# What hostapd has on <port>: device <n> with these flags, silent for <ms>.
has() { x "echo '{\"$M:0$2\":{\"assoc\":true,\"mfp\":${3:-true},\"wds\":${4:-false}}}' > /t/lo/$1; echo '{\"$1 $M:0$2\":${5:-5000}}' > /t/lo/silent"; }
clean() { x 'rm -f /t/lo/loap0 /t/lo/loap1 /t/lo/did'; }
did() { sleep 2; x 'cat /t/lo/did; rm -f /t/lo/did'; }

clean; has loap0 1; from loap0 1
is "a device at this access point: nothing happens" "$(did)" ""
from locab 1
is "it shows up behind the cable: forgotten here, without a ban" "$(did)" "loap0 $M:01 8 false 0"
clean; has loap0 2; from loap0 2; from loap1 2
is "it went to the other band of this router: forgotten at the first" "$(did)" "loap0 $M:02 8 false 0"
clean; has loap0 3 true false 200; from loap0 3; from locab 3
is "still heard here a moment ago: left alone" "$(did)" ""
clean; has loap0 0 true false 800; from loap0 0; from locab 0; sleep 1; has loap0 0 true false 1800
is "it confirmed one more frame of the old access point (both on one channel): forgotten at a later look (HW-166)" "$(did)" "loap0 $M:00 8 false 0"
clean; has loap0 7 true false 200; from loap0 7; from locab 7; sleep 7; has loap0 7 true false 5000
is "heard here at every look: the looking ends, left alone" "$(did)" ""
clean; has loap0 6 true false 200; from loap0 6; from locab 6; sleep 1; from loap0 6; has loap0 6 true false 5000
is "between two looks it sends from here again: left alone" "$(did)" ""
clean; has loap0 4; from loap0 4; from locab 4; from loap0 4
is "back here before the look: left alone" "$(did)" ""
clean; has loap0 5 false; from loap0 5; from locab 5
is "without protected frames hostapd clears it itself: left alone" "$(did)" ""
clean; has loap0 6 true true; from loap0 6; from locab 6
is "another router linked over Wi-Fi: never touched" "$(did)" ""
clean; from locab 7
is "a device that was never here: nothing happens" "$(did)" ""
clean; has loap0 1; from loap0 1; from locab 1; did >/dev/null; from loap0 1; sleep 1; from locab 1
is "it had not left (here again at once): not a second time" "$(did)" ""

# A second network on this router (Guest): its own bridge, a Wi-Fi interface and the lane over the cable, both isolated.
x 'ip link add loguest type veth peer name ploguest; ip link add link brlo name brlo.77 type vlan id 77; ip link add brlo2 type bridge; ip link set brlo2 up
for l in loguest brlo.77; do ip link set $l master brlo2; ip link set $l up; echo 1 > /sys/class/net/$l/brport/isolated; done; ip link set ploguest up; ip link add link plocab name plo.77 type vlan id 77; ip link set plo.77 up; sleep 1'
fdb() { x "ucode -e 'import * as r from \"rtnl\"; for (let e in r.request(r.const.RTM_GETNEIGH, r.const.NLM_F_DUMP, {family: 7})) if (e.lladdr == \"$M:0$1\") print(e.dev, \"/\", e.state, \" \");'"; }
heard() { x '(socat -u INTERFACE:plo.77,type=3 - > /t/lo/heard 2>/dev/null </dev/null & echo $! > /t/lo/pid); sleep 1'; from "$1" "$2"; sleep 1; x 'kill $(cat /t/lo/pid); hexdump -v -e "1/1 \"%02x\"" /t/lo/heard' | grep -o "ffffffffffff02000000aa0${2}00060001af810100" | sort -u; }
clean; from locab 5
is "a device known behind the cable" "$(fdb 5)" "locab/2 "
G=$(heard loguest 5)
is "it joins the Guest Wi-Fi here: only the guest bridge knows it now (HW-162)" "$(fdb 5)" "loguest/2 "
is "and the other routers hear of it, over the lane (HW-158)" "$G" "ffffffffffff02000000aa0500060001af810100"
x "ucode -e 'import * as r from \"rtnl\"; r.request(r.const.RTM_NEWNEIGH, r.const.NLM_F_CREATE | r.const.NLM_F_REPLACE, {family: 7, dev: \"locab\", lladdr: \"$M:07\", flags: 4, state: 0x40});'"
from loguest 7; sleep 1
is "a way somebody fixed on purpose stays" "$(fdb 7 | tr ' ' '\n' | sort -u | tr '\n' ' ')" "locab/64 loguest/2 "
x 'echo 0 > /sys/class/net/brlo.77/brport/isolated'
is "without isolation the kernel's own announcement gets through: no second one" "$(heard loguest 6)" ""
from locab 3; from loap0 3; sleep 1
is "within one bridge there is nothing to remove" "$(fdb 3)" "loap0/2 "
is "nothing went wrong on the way" "$(x 'cat /t/lo/out')" ""
end; from locab 2; clean; has loap0 2; from loap0 2; from locab 2; from locab 4; from loguest 4
is "control: without the service nothing is forgotten" "$(did)" ""
is "control: without the service the old way stays" "$(fdb 4 | tr ' ' '\n' | sort | tr '\n' ' ')" "locab/2 loguest/2 "
x 'for l in loap0 loap1 locab loguest brlo2 brlo.77 brlo; do ip link del $l; done; rm -rf /t/lo'
[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "FAILED"; exit 1; }
