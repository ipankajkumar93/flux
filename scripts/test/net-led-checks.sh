#!/bin/sh
# usage: scripts/test/net-led-checks.sh <throw-away-openwrt-container>
# The internet status light (net-led.uc, /etc/init.d/flux-netled) on a real 25.12 rootfs. The LEDs, the routes and
# ping are stand-ins; procd, uci and the service are real.
# e.g.: docker run -d --name fx-netled ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
set -u
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
C=${1:?container}
D=$(command -v docker || command -v podman)
fail=0
x() { $D exec -i "$C" sh -c "$1" 2>/dev/null; }
is() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1 (got '$2', want '$3')"; fail=1; fi; }

x 'mkdir -p /usr/libexec/flux /t; [ -e /t/led.real ] || cp /etc/init.d/led /t/led.real'
$D cp "$ROOT/openwrt/files/usr/libexec/flux/net-led.uc" "$C:/usr/libexec/flux/net-led.uc" >/dev/null 2>&1
$D cp "$ROOT/openwrt/files/etc/init.d/flux-netled" "$C:/etc/init.d/flux-netled" >/dev/null 2>&1
x 'cat > /t/ping' <<'P'
#!/bin/sh
for a; do h=$a; done
grep -qx "$h" /t/answers
P
# The service itself, told to use the stand-ins; OpenWrt's LED service only notes that it was called.
x 'chmod 755 /t/ping /etc/init.d/flux-netled
sed -i "s#procd_set_param command .*#&\n\tprocd_set_param env FLUX_LED_DIR=/t/leds FLUX_LED_PROC=/t/net FLUX_LED_PING=/t/ping FLUX_LED_STEP=100 FLUX_LED_FETCH=/t/fetch FLUX_LED_KEEP=/t/keep FLUX_LED_ASK=1#; s#\"\$PROG\" restore#FLUX_LED_DIR=/t/leds FLUX_LED_STEP=100 \"\$PROG\" restore#" /etc/init.d/flux-netled
printf "#!/bin/sh\necho \$1 >> /t/ledcalls\n" > /etc/init.d/led'

HEAD='Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n'
ARP='IP address       HW type     Flags       HW address            Mask     Device\n'
net() { # online | nonet | noarp | noroute | ppp
	case "$1" in
	online) x "printf '1.1.1.1\n10.0.0.1\n' > /t/answers" ;;
	*) x ': > /t/answers' ;;
	esac
	r='wan\t00000000\t0100000A\t0003\t0\t0\t0\t00000000\t0\t0\t0\n'
	[ "$1" = noroute ] && r=''
	[ "$1" = ppp ] && r='ppp0\t00000000\t00000000\t0001\t0\t0\t0\t00000000\t0\t0\t0\n'
	fl=0x2
	[ "$1" = noarp ] && fl=0x0
	x "mkdir -p /t/net; printf '$HEAD$r' > /t/net/route; printf '${ARP}10.0.0.1  0x1  $fl  02:00:00:00:00:01  *  wan\n' > /t/net/arp; : > /t/net/ipv6_route"
}
led() { x "mkdir -p '/t/leds/$1'; cd '/t/leds/$1'; printf 'none timer netdev [$2]\n' > trigger; echo $3 > brightness; echo 255 > max_brightness; echo > delay_on; echo > delay_off"; }
b() { x "cat '/t/leds/$1/brightness'"; }
t() { x "cat '/t/leds/$1/trigger'"; }
slow() { echo "$(t "$1") $(x "echo \$(cat '/t/leds/$1/delay_on') \$(cat '/t/leds/$1/delay_off')")"; }
rgb() { echo "$(b red:status)/$(b green:status)/$(b blue:status)"; }
state() { x 'jsonfilter -i /tmp/flux-netled.json -e @.state'; }
set_cfg() { x "touch /etc/config/flux; uci -q delete flux.netled; uci set flux.netled=netled; $1 uci commit flux"; }
apply() { x '/sbin/reload_config'; sleep 3; }
LIGHT="uci set flux.netled.style=colour; uci set flux.netled.main=green:status; for l in red:status green:status blue:status; do uci add_list flux.netled.leds=\$l; done;"
COLOUR="$LIGHT uci set flux.netled.colour_nonet=yellow;"
ON='uci set flux.netled.enabled=1;'
fresh() {
	x '/etc/init.d/flux-netled stop; rm -rf /t/leds /t/ledcalls; rm -f /tmp/flux-netled.json'
	led red:status none 0; led green:status none 0; led blue:status default-on 255
	x 'uci -q delete flux.netled; uci -q delete flux.mesh; uci set flux.netled=netled; uci set flux.netled.enabled=0; uci commit flux; /sbin/reload_config; /etc/init.d/flux-netled start'; sleep 2
}

echo "--- lights from LED names (the same cases as the app)"
$D cp "$ROOT/tests/fixtures/net-led-lights.json" "$C:/t/lights.json" >/dev/null 2>&1
is "every case" "$(x 'cat > /t/cases.uc <<"U"
import { readfile, writefile, popen } from "fs";
let bad = 0, n = 0;
let clean = (o) => { let r = {}; for (let k in sort(keys(o))) if (o[k] != null) r[k] = o[k]; return r; };
for (let c in json(readfile("/t/lights.json"))) {
	writefile("/t/q", sprintf("%J", c));
	let r = json(popen("/usr/libexec/flux/net-led.uc lights < /t/q").read("all"));
	if (sprintf("%J", map(r.lights, clean)) != sprintf("%J", map(c.lights, clean)) || r.auto != c.auto) { bad++; print(c.what, ": ", r, " "); }
	n++;
}
print(bad ? "" : (n > 5 ? "ok" : "none"));
U
ucode /t/cases.uc')" ok
echo "--- turned off"
x "touch /etc/config/flux"; net online; fresh; x '/etc/init.d/flux-netled enable'
is "nothing runs, lights untouched" "$(state)$(rgb)" "0/0/255"
echo "--- on by default, with nothing saved"
x 'uci -q delete flux.netled; uci commit flux'; apply
is "picks the status light by itself" "$(state) $(rgb)" "online 0/255/0"
x 'uci set system.r=led; uci set system.r.sysfs=blue:status; uci set system.r.trigger=default-on; uci commit system'; sleep 2
is "that light gets an LED rule: given back" "$(rgb) '$(x 'jsonfilter -i /tmp/flux-netled.json -e @.shows')'" "0/0/255 ''"
x 'uci -q delete system.r; uci commit system; rm -f /t/ledcalls'
echo "--- colours; saving the setting starts it (config.change)"
led red:status none 0; led green:status none 0 # a stand-in forgets what it can do once it is written to
set_cfg "$ON $COLOUR"; apply
is "internet works: green, blue off" "$(state) $(rgb)" "online 0/255/0"
is "green blinks slowly" "$(slow green:status)" "timer 700 700"
net nonet; sleep 2
is "no internet, router in front answers: red + green" "$(state) $(rgb)" "nonet 255/255/0"
is "both blink slowly" "$(slow red:status) $(slow green:status)" "timer 700 700 timer 700 700"
x 'echo 0 > /t/leds/red:status/brightness; sleep 1'
is "taking turns instead of together: put right" "$(rgb)" "255/255/0"
net noarp; sleep 2
is "route there, but nothing answers behind the cable: red" "$(state) $(rgb)" "down 255/0/0"
is "red blinks slowly, green does not blink any more" "$(slow red:status) $(t green:status)" "timer 700 700 none"
net ppp; sleep 2
is "direct line without internet: yellow" "$(state)" "nonet"
net noroute; sleep 2
is "no route: red" "$(state) $(rgb)" "down 255/0/0"
net online; sleep 2
is "back: green" "$(state) $(rgb)" "online 0/255/0"
x 'echo none > /t/leds/green:status/trigger; echo 9 > /t/leds/blue:status/brightness'; sleep 2
is "something else changed the light: put right" "$(rgb) $(slow green:status)" "0/255/0 timer 700 700"
echo "--- chosen colours"
net nonet; set_cfg "$ON $LIGHT"; apply; sleep 1
is "nothing chosen: no internet is blue" "$(state) $(rgb)" "nonet 0/0/255"
set_cfg "$ON $LIGHT uci set flux.netled.colour_nonet=purple; uci set flux.netled.colour_online=white;"; apply
is "purple" "$(rgb) $(x 'jsonfilter -i /tmp/flux-netled.json -e @.colours.nonet')" "255/0/255 purple"
net online; sleep 2
is "white: all three" "$(rgb)" "255/255/255"
set_cfg "$ON $LIGHT uci set flux.netled.colour_online='a;b';"; apply
is "a colour that does not exist: as if nothing was chosen" "$(rgb)" "0/255/0"
led amber:status none 0; net nonet; set_cfg "$ON $LIGHT uci add_list flux.netled.leds=amber:status;"; apply; sleep 1
is "a real yellow LED is used alone" "$(rgb) $(b amber:status)" "0/0/0 255"
x 'rm -rf /t/leds/amber:status'; net online; set_cfg "$ON $COLOUR"; apply; sleep 1
echo "--- steady: the same colours, always on"
still() { echo "$(rgb) $(t red:status) $(t green:status) $(t blue:status)"; }
net online; set_cfg "$ON $COLOUR uci set flux.netled.style=steady;"; apply
is "online: green stays on" "$(still) $(x 'jsonfilter -i /tmp/flux-netled.json -e @.shows -e @.style' | tr '\n' ' ')" "0/255/0 none none none steady steady "
net nonet; sleep 2
is "no internet: red + green stay on" "$(state) $(still)" "nonet 255/255/0 none none none"
net noroute; sleep 2
is "no connection: red stays on" "$(state) $(still)" "down 255/0/0 none none none"
x 'uci set flux.netled.dark=1; uci commit flux'; apply
is "all LEDs off: dark" "$(rgb)" "0/0/0"
x 'uci -q delete flux.netled.dark; uci commit flux'; apply
is "on again: still steady" "$(still)" "255/0/0 none none none"
fix() { x '/etc/init.d/flux-netled stop'; led red:status none 0; led green:status none 0; led blue:status default-on 255; } # a stand-in forgets what it can do
net online; fix; set_cfg "$ON $COLOUR"; x '/etc/init.d/flux-netled start'; sleep 2
is "blinking again" "$(rgb) $(slow green:status)" "0/255/0 timer 700 700"
fix; set_cfg "$ON $COLOUR uci set flux.netled.style=blink;"; x '/etc/init.d/flux-netled start'; sleep 2
is "One colour, saved by Flux 0.4.2: blinks in the colours" "$(rgb) $(slow green:status) $(x 'jsonfilter -i /tmp/flux-netled.json -e @.style')" "0/255/0 timer 700 700 colour"
fix; set_cfg "$ON $COLOUR"; x '/etc/init.d/flux-netled start'; sleep 2
echo "--- one failed check changes nothing"
x 'rm -f /t/once; cat > /t/ping' <<'P'
#!/bin/sh
for a; do h=$a; done
[ "$(cat /t/skip 2>/dev/null || echo 0)" -gt 0 ] && { echo $(( $(cat /t/skip) - 1 )) > /t/skip; exit 1; }
grep -qx "$h" /t/answers
P
since=$(x 'jsonfilter -i /tmp/flux-netled.json -e @.since'); x 'echo 3 > /t/skip'; sleep 3
is "still online since the same moment" "$(state) $(x 'jsonfilter -i /tmp/flux-netled.json -e @.since')" "online $since"
echo "--- another Flux setting leaves it alone"
pid=$(x 'pgrep -f "[n]et-led.uc run"'); x 'uci set flux.other=x; uci commit flux'; apply
is "same process" "$(x 'pgrep -f "[n]et-led.uc run"')" "$pid"
echo "--- all LEDs off"
x 'uci set flux.netled.dark=1; uci commit flux'; apply
is "dark" "$(rgb)" "0/0/0"
x 'uci -q delete flux.netled.dark; uci commit flux; uci set system.@system[-1].leds_off=1; uci commit system'; apply; sleep 1
is "OpenWrt's own leds_off counts too" "$(rgb)" "0/0/0"
x 'uci -q delete system.@system[-1].leds_off; uci commit system'; sleep 2
is "on again" "$(rgb)" "0/255/0"
echo "--- turned off: the lights come back as they were"
x 'uci set flux.netled.enabled=0; uci commit flux'; apply
is "as before" "$(rgb) $(t blue:status)" "0/0/255 default-on"
is "no state, no process" "$(state)$(x 'pgrep -f "[n]et-led.uc run"')" ""
is "OpenWrt's LED service not needed" "$(x 'grep restart /t/ledcalls')" ""
echo "--- a light with one colour blinks, also with steady; its LED has its own rule"
fresh; x 'uci set system.r=led; uci set system.r.sysfs=green:status; uci set system.r.trigger=netdev; uci commit system'
led green:status netdev 0; net online
set_cfg "$ON uci set flux.netled.style=steady; uci set flux.netled.main=green:status;"; apply
is "online: steady" "$(b green:status) $(t green:status)" "255 none"
net nonet; sleep 2
is "no internet: slow" "$(t green:status) $(x 'cat /t/leds/green:status/delay_on')" "timer 700"
net noroute; sleep 2
is "no connection: fast" "$(t green:status) $(x 'cat /t/leds/green:status/delay_on')" "timer 150"
x '/etc/init.d/flux-netled stop'
is "stopped: the rule's trigger is back" "$(t green:status)" "netdev"
is "and OpenWrt reads its rules again" "$(x 'grep restart /t/ledcalls')" "restart"
x 'uci -q delete system.r; uci commit system'
echo "--- one LED with every colour inside"
fresh; led rgb:status none 0; x 'echo "red green blue" > /t/leds/rgb:status/multi_index; echo "0 0 9" > /t/leds/rgb:status/multi_intensity'
net nonet; set_cfg "$ON uci set flux.netled.style=colour; uci set flux.netled.main=rgb:status;"; apply
is "blue, slowly" "$(x 'cat /t/leds/rgb:status/multi_intensity') $(slow rgb:status)" "0 0 255 timer 700 700"
set_cfg "$ON uci set flux.netled.style=steady; uci set flux.netled.main=rgb:status;"; apply
is "blue, steady" "$(x 'cat /t/leds/rgb:status/multi_intensity') $(t rgb:status) $(b rgb:status)" "0 0 255 none 255"
x '/etc/init.d/flux-netled stop'
is "colour given back" "$(x 'cat /t/leds/rgb:status/multi_intensity')" "0 0 9"
echo "--- colours on LEDs that cannot blink"
fresh; for l in red green; do x "echo 'none netdev' > /t/leds/$l:status/trigger"; done; net nonet; set_cfg "$ON $COLOUR"; apply
is "stay on" "$(rgb) $(t red:status)" "255/255/0 none"
echo "--- bad names and LEDs this router does not have"
net online; fresh; set_cfg "$ON uci set flux.netled.main=../../etc; uci add_list flux.netled.leds='a;reboot'; uci add_list flux.netled.leds=gone:led;"; apply
is "runs, touches nothing, says so" "$(state) '$(x 'jsonfilter -i /tmp/flux-netled.json -e @.shows')' $(rgb)" "checking '' 0/0/255"
echo "--- test: three states, then the real one"
fresh; set_cfg "$ON $COLOUR"; apply
E='FLUX_LED_DIR=/t/leds'
x 'echo "none [timer] netdev" > /t/leds/green:status/trigger; echo "[none] timer netdev" > /t/leds/red:status/trigger' # as the kernel lists it: green blinks
is "answers at once" "$(x "$E /usr/libexec/flux/net-led.uc test; echo \$?")" 0
sleep 1; a=$(rgb); as=$(slow green:status); sleep 4; m=$(rgb); ms=$(slow red:status); sleep 4; c=$(rgb); sleep 5
is "green, yellow, red, green" "$a $m $c $(rgb)" "0/255/0 255/255/0 255/0/0 0/255/0"
is "and they blink; green just goes on" "$as $ms" "none [timer] netdev 700 700 timer 700 700"
x '/etc/init.d/flux-netled stop'
is "not running: refused" "$(x "$E /usr/libexec/flux/net-led.uc test; echo \$?")" 1

echo "--- an Adopted AP does what its Gateway does"
x 'cat > /t/fetch; chmod 755 /t/fetch' <<'P'
#!/bin/sh
echo "$*" >> /t/asked
[ -e /t/gwoff ] && exit 4
echo "{\"result\":[0,{\"role\":\"$(cat /t/gwrole)\",\"mesh_id\":\"flux\",\"light\":\"$(cat /t/gwlight)\"}]}"
P
net online; fresh; x 'rm -rf /t/keep; echo controller > /t/gwrole; echo colour > /t/gwlight; uci set flux.mesh=mesh; uci set flux.mesh.role=agent; uci set flux.mesh.mode=adopt; uci set flux.mesh.gateway_ip=10.0.0.1; uci commit flux'; apply
is "Gateway on: on, although it was off here" "$(state) $(rgb)" "online 0/255/0"
is "asks the Gateway without a password" "$(x 'head -1 /t/asked | grep -c "\"00000000000000000000000000000000\",\"flux.mesh\",\"identity\".*https://10.0.0.1/ubus"')" 1
x 'echo off > /t/gwlight'; sleep 5
is "Gateway off: the lights are given back" "$(rgb) $(x 'jsonfilter -i /tmp/flux-netled.json -e @.shows')" "0/0/255 off"
x 'touch /t/gwoff; /etc/init.d/flux-netled restart'; sleep 2
is "Gateway away after a restart: still off" "$(rgb)" "0/0/255"
fix; x 'rm /t/gwoff; echo blink > /t/gwlight'; net nonet; x '/etc/init.d/flux-netled start'; sleep 2
is "Gateway with Flux 0.4.2 and One colour: blinks in this router's own colours" "$(rgb) $(slow blue:status)" "0/0/255 timer 700 700"
fix; x 'echo steady:cyan,purple,red > /t/gwlight; : > /t/asked; /etc/init.d/flux-netled start'; sleep 2
is "Gateway steady: its colours, always on; asked for" "$(rgb) $(t red:status) $(t blue:status) $(x 'tail -1 /t/asked | grep -c "\"steady\": *true"')" "255/0/255 none none 1"
x 'mv /t/fetch /t/fetch.new; cat > /t/fetch; chmod 755 /t/fetch' <<'P'
#!/bin/sh
case "$*" in *steady*) echo '{"result":[2]}' ;; *) exec /t/fetch.new "$@" ;; esac
P
fix; x 'echo colour:purple,cyan,red > /t/gwlight; : > /t/asked; /etc/init.d/flux-netled start'; sleep 2
is "a Gateway that does not know steady is asked for its colours only" "$(rgb) $(x 'tail -1 /t/asked | grep -c "\"colours\": *true"')" "0/255/255 1"
x 'mv /t/fetch.new /t/fetch'
x '/etc/init.d/flux-netled stop'; led red:status none 0; led green:status none 0; led blue:status default-on 255; x 'echo colour:cyan,purple,red > /t/gwlight; /etc/init.d/flux-netled start'; sleep 2
is "Gateway's colours, asked for" "$(rgb) $(x 'tail -1 /t/asked | grep -c "\"colours\": *true"')" "255/0/255 1"
x 'echo "colour:no,such,thing" > /t/gwlight'; sleep 3
is "colours this router cannot show: its own" "$(rgb)" "0/0/255"
x '/etc/init.d/flux-netled stop'; led red:status none 0; led green:status none 0; led blue:status default-on 255; x 'echo blink > /t/gwlight; /etc/init.d/flux-netled start'; sleep 2
x 'echo agent > /t/gwrole; echo off > /t/gwlight'; sleep 3
is "an answer that is not from a Gateway is ignored" "$(t blue:status)" "timer"
# Paired (U-PAIR): only an answer its own Gateway signed counts. The real helper; the Gateway's keys are in /t/gwkeys.
$D cp "$ROOT/openwrt/files-mesh/usr/libexec/flux/mesh-pair.uc" "$C:/usr/libexec/flux/mesh-pair.uc" >/dev/null 2>&1
x 'apk update >/dev/null; apk add ucode-mod-digest >/dev/null; FLUX_PAIR_DIR=/t/gwkeys ucode /usr/libexec/flux/mesh-pair.uc new | ucode /usr/libexec/flux/mesh-pair.uc accept; echo controller > /t/gwrole; echo off > /t/gwlight'; sleep 4
is "paired: an unsigned answer is ignored" "$(t blue:status)" "timer"
x 'cat > /t/fetch; chmod 755 /t/fetch' <<'P'
#!/bin/sh
q=$(echo "$*" | sed -n 's/.*"nonce": *"\([0-9a-f]*\)", *"kid": *"\([0-9a-f]*\)".*/"nonce":"\1","kid":"\2"/p')
b="\"role\":\"controller\",\"mesh_id\":\"flux\",\"light\":\"$(cat /t/gwlight)\""
a=$(echo "{$q,$b}" | FLUX_PAIR_DIR=/t/gwkeys ucode /usr/libexec/flux/mesh-pair.uc answer)
echo "{\"result\":[0,{$b,${a#?}]}"
P
sleep 4
is "paired: a signed answer counts" "$(rgb) $(x 'jsonfilter -i /tmp/flux-netled.json -e @.shows')" "0/0/255 off"
x 'uci set flux.mesh.mode=monitor; uci commit flux'; apply
is "a Monitored AP keeps its own setting (off)" "$(rgb)$(state)" "0/0/255"
if [ -f "$ROOT/openwrt/files-mesh/usr/libexec/rpcd/flux.mesh" ]; then
	$D cp "$ROOT/openwrt/files-mesh/usr/libexec/rpcd/flux.mesh" "$C:/t/mesh" >/dev/null 2>&1
	says() { x "uci set flux.mesh.role=$1; uci -q delete flux.netled; uci set flux.netled=netled; $2 uci commit flux; echo '{}' | sh /t/mesh call identity | jsonfilter -e @.light"; }
	is "Gateway says: default, off, steady to an older Flux that does not ask for it; an AP says nothing" "$(says controller '') $(says controller 'uci set flux.netled.enabled=0;') $(says controller 'uci set flux.netled.style=steady;') '$(says agent '')'" "colour off colour ''"
	asks() { x "echo '{\"state\":\"online\",\"colours\":{\"online\":\"green\",\"nonet\":\"purple\",\"down\":\"red\"}}' > /tmp/flux-netled.json; uci set flux.mesh.role=controller; uci -q delete flux.netled.enabled; uci -q delete flux.netled.style; uci commit flux; echo '$1' | sh /t/mesh call identity | jsonfilter -e @.light"; }
	is "Gateway says its colours only to one that asks" "$(asks '{"colours":true}') $(asks '{}')" "colour:green,purple,red colour"
	x 'uci set flux.netled.style=steady; uci commit flux'
	said() { x "echo '$1' | sh /t/mesh call identity | jsonfilter -e @.light"; }
	is "and steady only to one that knows it" "$(said '{"colours":true,"steady":true}') $(said '{"steady":true}') $(said '{"colours":true}')" "steady:green,purple,red steady colour:green,purple,red"
fi

x '/etc/init.d/flux-netled disable; cp /t/led.real /etc/init.d/led; rm -rf /t /etc/init.d/flux-netled /usr/libexec/flux/net-led.uc; uci -q delete flux.netled; uci -q delete flux.mesh; uci commit flux'
[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "FAILED"; exit 1; }
