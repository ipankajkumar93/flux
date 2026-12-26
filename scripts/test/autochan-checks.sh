#!/bin/sh
# usage: scripts/test/autochan-checks.sh <throw-away-openwrt-container>
# The automatic channel helper on a real 25.12 rootfs. A stand-in `ubus` answers for the radios (their
# busy counters, a scan, the allowed channels); `wifi reload` moves the stand-in radio to the channel in
# UCI, or not when /tmp/ac/stuck exists. UCI, ucode and the clock rules are the real ones.
# e.g.: docker run -d --name fx-ac ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
C=${1:?container}
fail=0
ok() { echo "  PASS  $1"; }
bad() { echo "  FAIL  $1"; fail=1; }
x() { docker exec -i "$C" sh -c "$1"; }
is() { [ "$2" = "$3" ] && ok "$1" || bad "$1 (got '$2', want '$3')"; }

docker cp "$HERE/../../openwrt/files/usr/libexec/flux/auto-channel.uc" "$C:/tmp/auto-channel.uc" >/dev/null
docker cp "$HERE/../../tests/fixtures/channel-pick.json" "$C:/tmp/channel-pick.json" >/dev/null

echo "--- shared channel rules"
x 'cat > /tmp/cases.uc <<"EOF"
import { readfile, writefile, popen } from "fs";
for (let c in json(readfile("/tmp/channel-pick.json"))) {
	writefile("/tmp/case.json", sprintf("%J", c.in));
	let p = popen("ucode /tmp/auto-channel.uc pick < /tmp/case.json", "r"), got = json(p.read("all"));
	p.close();
	print((got?.ch == c.ch ? "  PASS  " : "  FAIL  ") + c.name + (got?.ch == c.ch ? "" : sprintf(" (got %J)", got)) + "\n");
}
EOF
ucode /tmp/cases.uc' > /tmp/fx-ac-cases.$$ 2>&1 || true
cat /tmp/fx-ac-cases.$$
grep -q PASS /tmp/fx-ac-cases.$$ || fail=1
grep -qE 'FAIL|rror' /tmp/fx-ac-cases.$$ && fail=1
rm -f /tmp/fx-ac-cases.$$

x 'rm -rf /tmp/ac; mkdir -p /tmp/ac/bin /tmp/ac/uci /tmp/ac/save; cd /tmp/ac
cat > uci/wireless <<EOF
config wifi-device radio0
	option channel 1
	option htmode HE20
config wifi-device radio1
	option channel 149
	option htmode HE80
config wifi-iface default_radio0
	option device radio0
	option mode ap
	option ssid Home
EOF
printf "config autochan autochan\n\toption mode suggest\n" > uci/flux
echo 1 > ch0
cat > bin/ubus <<"EOF"
#!/bin/sh
cd /tmp/ac
case "$*" in
*"network.wireless status"*) cat status.json ;;
*"iwinfo survey"*phy0*) cat survey0.json ;;
*"iwinfo survey"*) cat survey1.json ;;
*"iwinfo info"*phy0*) c=$(cat ch0); [ -n "$c" ] || { echo "{}"; exit 0; }
	echo "{\"channel\":$c,\"frequency\":$((2407 + 5 * c)),\"htmode\":\"HE20\",\"country\":\"IN\"}" ;;
*"iwinfo info"*) echo "{\"channel\":153,\"frequency\":5765,\"htmode\":\"HE80\",\"country\":\"IN\"}" ;;
*"iwinfo scan"*) echo scan >> scans; [ -e noscan ] && exit 1; cat scan.json ;;
*"iwinfo freqlist"*) echo "{\"results\":[{\"channel\":1,\"mhz\":2412},{\"channel\":6,\"mhz\":2437},{\"channel\":11,\"mhz\":2462}]}" ;;
esac
EOF
cat > bin/wifi <<"EOF"
#!/bin/sh
cd /tmp/ac; echo reload >> reloads
[ -e stuck ] && { rm stuck; echo 1 > ch0; exit 0; }
uci -c /tmp/ac/uci get wireless.radio0.channel > ch0
EOF
printf "#!/bin/sh\necho \"\$*\" >> /tmp/ac/log\n" > bin/logger
chmod +x bin/*
cat > scan.json <<EOF
{"results":[{"ssid":"a","channel":1,"signal":-35},{"ssid":"b","channel":1,"signal":-45},{"ssid":"c","channel":6,"signal":-40},{"ssid":"d","channel":11,"signal":-85}]}
EOF
cat > status.json <<EOF
{"radio0":{"up":true,"config":{"htmode":"HE20"},"interfaces":[{"ifname":"phy0-ap0","config":{"mode":"ap","ssid":"Home"}}]},
 "radio1":{"up":true,"config":{"htmode":"HE80"},"interfaces":[{"ifname":"phy1-sta0","config":{"mode":"sta","ssid":"Up"}},{"ifname":"phy1-ap0","config":{"mode":"ap","ssid":"Home"}}]}}
EOF'
T0=1767225600 # 2026-01-01 00:00 UTC
n=0
# tick <epoch> <busy % of the last 15 min> <own sending %>
tick() {
	n=$((n + 1))
	x "cd /tmp/ac; b=\$(cat busy 2>/dev/null || echo 0); t=\$(cat tx 2>/dev/null || echo 0); b=\$((b + $2 * 9000)); t=\$((t + $3 * 9000)); echo \$b > busy; echo \$t > tx
f=\$((2407 + 5 * \$(cat ch0 | grep . || echo 1)))
echo \"{\\\"results\\\":[{\\\"mhz\\\":\$f,\\\"active_time\\\":$((n * 900000)),\\\"busy_time\\\":\$b,\\\"tx_time\\\":\$t},{\\\"mhz\\\":5765,\\\"active_time\\\":$((n * 900000)),\\\"busy_time\\\":\$b,\\\"tx_time\\\":0}]}\" > survey0.json; cp survey0.json survey1.json
PATH=/tmp/ac/bin:\$PATH FLUX_AC_STATE=/tmp/ac/state.json FLUX_AC_UCI=/tmp/ac/uci FLUX_AC_UCI_SAVE=/tmp/ac/save FLUX_AC_SNAPSHOT='/tmp/ac/snapshot*/*' FLUX_AC_JITTER=0 FLUX_AC_STEP=0 FLUX_AC_NOW=$1 ucode /tmp/auto-channel.uc"
}
st() { x "jsonfilter -i /tmp/ac/state.json -e '@.radios.$1' 2>/dev/null"; }
scans() { x 'cat /tmp/ac/scans 2>/dev/null | wc -l' | tr -d ' \r'; }
chan() { x 'uci -c /tmp/ac/uci get wireless.radio0.channel' | tr -d '\r'; }
hour() { # hour <start> <busy> <tx>: first reading + 4 measurements
	for i in 0 1 2 3 4; do tick $(($1 + i * 900)) "$2" "$3"; done
}

echo "--- suggest only"
A=$((T0 + 43200))
hour $A 30 5
is "a quiet channel is never scanned" "$(scans)" 0
is "busy share leaves out own sending" "$(st radio0.busy)" 25
hour $((A + 4500)) 90 50
is "own traffic is not congestion" "$(scans)" 0
hour $((A + 9000)) 80 5
is "busy for an hour: one scan" "$(scans)" 1
is "the better channel is remembered" "$(st radio0.better.ch)" 11
is "the radio with the internet connection is kept" "$(st radio1.fixed)" uplink
is "and gets no suggestion" "$(st radio1.better.ch)" ""
hour $((A + 13500)) 80 5
is "no second scan the same day" "$(scans)" 1
tick $((T0 + 86400 + 11700)) 80 5
is "suggest only never moves" "$(chan)" 1

echo "--- switch automatically"
x 'uci -c /tmp/ac/uci set flux.autochan.mode=auto; uci -c /tmp/ac/uci commit flux'
tick $((T0 + 86400 + 7200)) 80 5
is "not before 03:00" "$(chan)" 1
x 'uci -c /tmp/ac/uci -t /tmp/ac/save set wireless.radio0.txpower=10'
tick $((T0 + 86400 + 12000)) 80 5
is "waits while someone has unsaved changes" "$(chan)" 1
x 'rm -f /tmp/ac/save/*; mkdir -p /tmp/ac/snapshot-files; echo > /tmp/ac/snapshot-files/wireless'
tick $((T0 + 86400 + 12100)) 80 5
is "waits while a change can still be undone" "$(chan)" 1
# rpcd leaves these files behind after every apply: an old one must not stop the move for good.
x 'touch -d "2020-01-01 00:00:00" /tmp/ac/snapshot-files/wireless; touch /tmp/ac/stuck'
tick $((T0 + 86400 + 12200)) 80 5
is "a channel that does not start is undone" "$(chan)" 1
is "and reported" "$(st radio0.moved.ok)" false
tick $((T0 + 86400 + 13000)) 80 5
is "one try per night" "$(x 'wc -l < /tmp/ac/reloads' | tr -d ' ')" 2

x 'rm -f /tmp/ac/state.json'
D=$((T0 + 2 * 86400))
hour $((D + 72000)) 80 5
tick $((D + 86400 + 10800)) 20 5
is "moves at night although it is quiet then" "$(chan)" 11
is "the move is kept in the state" "$(st radio0.moved.to)" 11
case "$(x 'cat /tmp/ac/log')" in *"channel 1 stayed busy, moved to 11"*) ok "logged" ;; *) bad "not logged" ;; esac
hour $((D + 86400 + 72000)) 90 5
is "never back to the channel it just left" "$(st radio0.better.ch)" ""

echo "--- Wi-Fi schedule turned the network off"
x 'cd /tmp/ac; rm -f state.json; echo 1 > ch0; uci -c /tmp/ac/uci set wireless.radio0.channel=1; uci -c /tmp/ac/uci commit wireless'
E=$((T0 + 5 * 86400))
hour $((E + 72000)) 80 5
x 'cd /tmp/ac; : > ch0; touch noscan'
tick $((E + 86400 + 10800)) 0 0
is "still moves with the channel found by day" "$(chan)" 11
x 'rm -f /tmp/ac/noscan'

echo "--- off"
x 'uci -c /tmp/ac/uci set flux.autochan.mode=off; uci -c /tmp/ac/uci commit flux'
tick $((E + 2 * 86400)) 90 5
x '[ ! -e /tmp/ac/state.json ]' && ok "nothing is measured or kept" || bad "state left behind"
[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "FAILED"; exit 1; }
