#!/bin/sh
# usage: scripts/test/ap-roaming-checks.sh <running-openwrt-container>   (container: see uplink-bw-checks.sh)
# Runs ap-revive.uc and the event 96-flux-ap-roaming (HW-157, HW-30) for real, with made-up network devices and a
# `ubus` that plays netifd. Never run it against a real router: it replaces /bin/ubus and the wireless config.
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
C=${1:?container name or id}
D=$(command -v docker || command -v podman)
fail=0
x() { $D exec "$C" sh -c "$1" 2>/dev/null; }
is() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; else echo "  FAIL  $1 (got '$2', want '$3')"; fail=1; fi; }
R=/usr/libexec/flux/ap-revive.uc
EV=/etc/hotplug.d/iface/96-flux-ap-roaming

x "rm -rf /t/roam; mkdir -p /usr/libexec/flux /etc/hotplug.d/iface /t/roam /var/lock; cp /etc/config/wireless /t/roam/wireless.keep"
for f in $R $EV; do $D cp "$ROOT/openwrt/files$f" "$C:$f" >/dev/null 2>&1; x "chmod 755 $f"; done
x "[ -e /t/ubus.real ] || cp /bin/ubus /t/ubus.real; rm -f /bin/ubus; cat > /bin/ubus <<'U'
#!/bin/sh
case \"\$2 \$3\" in
	'network.wireless status') cat /t/roam/wifi ;;
	'network.wireless down') echo \"down \$4\" >> /t/roam/did ;;
	'network.wireless up') echo \"up \$4\" >> /t/roam/did; [ -e /t/roam/broken ] || echo 90 > /t/roam/net/ap0/ifindex; [ ! -e /t/roam/dark ] || echo 0 > /t/roam/net/ap0/carrier ;;
	*) exit 4 ;;
esac
U
chmod 755 /bin/ubus"
# name, ifindex, flags, carrier; bridge = br (ifindex 50)
net() { x "mkdir -p /t/roam/net/br /t/roam/net/$1; echo 50 > /t/roam/net/br/ifindex; echo $2 > /t/roam/net/$1/ifindex; echo $3 > /t/roam/net/$1/flags; echo $4 > /t/roam/net/$1/carrier; ln -sfn ../br /t/roam/net/$1/master"; }
wifi() { x "echo '{\"radio0\":{\"interfaces\":[{\"ifname\":\"ap0\",\"config\":{\"mode\":\"${2:-ap}\",\"ieee80211r\":$1}}]},\"radio1\":{\"interfaces\":[{\"ifname\":\"ap1\",\"config\":{\"mode\":\"ap\",\"ieee80211r\":true}}]}}' > /t/roam/wifi"; }
go() { x "rm -f /t/roam/did /t/roam/stamp; FLUX_SYSNET=/t/roam/net FLUX_AP_REVIVE_STAMP=/t/roam/stamp FLUX_AP_REVIVE_WAIT=0 ucode $R $1"; }
did() { x "tr -d ' \"{}' < /t/roam/did | tr '\n' ' '"; }
reset() { x "rm -f /t/roam/stamp* /t/roam/broken"; net ap0 "${1:-20}" 0x1003 1; net ap1 60 0x1003 1; }

echo "--- which radio lost fast roaming"
reset; wifi true
is "older than its bridge: found, the other one is fine" "$(go check)" '{ "dark": [ ], "deaf": [ "radio0" ] }'
wifi '"1"'; is "the setting written as text" "$(go check)" '{ "dark": [ ], "deaf": [ "radio0" ] }'
wifi false; is "without fast roaming: left alone" "$(go check)" '{ "dark": [ ], "deaf": [ ] }'
wifi true sta; is "a Wi-Fi client: left alone" "$(go check)" '{ "dark": [ ], "deaf": [ ] }'
wifi true; net ap0 20 0x1002 0; is "switched off by the schedule: left alone" "$(go check)" '{ "dark": [ ], "deaf": [ ] }'
reset; x "rm /t/roam/net/ap0/master"; is "in no bridge: left alone" "$(go check)" '{ "dark": [ ], "deaf": [ ] }'
reset 70; is "newer than its bridge: fine" "$(go check)" '{ "dark": [ ], "deaf": [ ] }'

echo "--- the repair"
for m in watch settle; do
	reset; is "$m: this radio is restarted once" "$(go $m)|$(did)" '{ "revived": [ "radio0" ] }|downdevice:radio0 updevice:radio0 '
	is "$m: afterwards nothing is left to do" "$(go $m)|$(did)" '{ "revived": [ ] }|'
done
reset; is "the page's own repair does not touch it" "$(go revive)|$(did)" '{ "revived": [ ] }|'
# The restart leaves the network off the air (a radio with a Wi-Fi client, HW-30): looked at once more.
reset; x "sed -i 's/{\"interfaces\":\[/&{\"ifname\":\"sta0\",\"config\":{\"mode\":\"sta\"}},/' /t/roam/wifi; touch /t/roam/dark"
is "off the air after the restart: brought back" "$(go settle >/dev/null; did)" 'downdevice:radio0 updevice:radio0 downdevice:radio0 updevice:radio0 '
x "rm /t/roam/dark"; wifi true
reset 70; is "nothing wrong: nothing happens" "$(go settle)|$(did)" '{ "revived": [ ] }|'
reset; x "touch /t/roam/broken"
n=0; for i in 1 2 3 4 5; do go settle | grep -q radio0 && n=$((n+1)); done
is "it does not help: three times, then no more" "$n" "3"
is "... but a network off the air still comes back" "$(x "echo 0 > /t/roam/net/ap0/carrier; sed -i 's/{\"interfaces\":\[/&{\"ifname\":\"sta0\",\"config\":{\"mode\":\"sta\"}},/' /t/roam/wifi"; go watch)" '{ "revived": [ "radio0" ] }'

echo "--- the event"
x "cp $R /t/roam/keep.uc; printf 'system(\"echo \" + ARGV[0] + \" >> /t/roam/called\");\n' > $R; ip link add br-tev type bridge; ip link add name dum-tev type dummy"
cfg() { x "printf \"config wifi-iface 'a'\n\toption mode 'ap'\n\toption ieee80211r '$1'\n\" > /etc/config/wireless"; }
ev() { x "rm -f /t/roam/called; ACTION=$1 INTERFACE=lan DEVICE=$2 sh $EV; sleep 1; cat /t/roam/called"; }
cfg 1
is "a bridge came up" "$(ev ifup br-tev)" "settle"
is "a VLAN of a bridge came up" "$(ev ifup br-tev.1)" "settle"
is "a device that is no bridge" "$(ev ifup dum-tev)" ""
is "it went down" "$(ev ifdown br-tev)" ""
is "no device" "$(ev ifup '')" ""
cfg 0; is "no fast roaming on this router" "$(ev ifup br-tev)" ""
cfg 1; x "printf 'system(\"echo x >> /t/roam/called; sleep 2\");\n' > $R"
is "five at once: one looks, one waits" "$(x "rm -f /t/roam/called; for i in 1 2 3 4 5; do ACTION=ifup INTERFACE=lan DEVICE=br-tev sh $EV; done; sleep 6; wc -l < /t/roam/called" | tr -d ' ')" "2"

echo "--- after a Wi-Fi change the jobs of other services do not wait (HW-160)"
# procd itself; the made-up ap-revive.uc above takes 2 s, and the other service asks right after it.
x "rm -f /bin/ubus; cp /t/ubus.real /bin/ubus; cp /etc/init.d/flux-fw /t/roam/keep.fw; cat > /etc/init.d/zzq <<'Q'
#!/bin/sh /etc/rc.common
USE_PROCD=1
service_triggers() { procd_add_config_trigger config.change zzq /bin/sh -c 'cut -d. -f1 /proc/uptime > /t/roam/other'; }
start_service() { procd_open_instance; procd_set_param command /bin/sleep 999; procd_close_instance; }
Q
chmod 755 /etc/init.d/zzq"
$D cp "$ROOT/openwrt/files/etc/init.d/flux-fw" "$C:/etc/init.d/flux-fw" >/dev/null 2>&1
x "sed -i 's/sleep 2/sleep 8/' $R; chmod 755 /etc/init.d/flux-fw; /etc/init.d/flux-fw restart; /etc/init.d/zzq restart"
ask() { x "rm -f /t/roam/called /t/roam/other; s=\$(cut -d. -f1 /proc/uptime); for p in wireless zzq; do /t/ubus.real call service event '{\"type\":\"config.change\",\"data\":{\"package\":\"'\$p'\"}}'; sleep 0.2; done; sleep 12
	[ -s /t/roam/called ] && [ -s /t/roam/other ] && { [ \$((\$(cat /t/roam/other) - s)) -le 3 ] && echo 'both, at once' || echo 'both, late'; }"; }
is "the check runs, and the other job at once" "$(ask)" "both, at once"
x "sed -i 's/ &\"$/\"/' /etc/init.d/flux-fw; /etc/init.d/flux-fw restart"
is "control: in the foreground it holds the other job up" "$(ask)" "both, late"
x "/etc/init.d/zzq stop; /etc/init.d/flux-fw stop; rm -f /etc/init.d/zzq /etc/init.d/flux-fw; [ -s /t/roam/keep.fw ] && cp -p /t/roam/keep.fw /etc/init.d/flux-fw"
x "cp /t/roam/keep.uc $R; chmod 755 $R; ip link del br-tev; ip link del dum-tev; cp /t/roam/wireless.keep /etc/config/wireless; rm -f /bin/ubus; cp /t/ubus.real /bin/ubus; rm -rf /t/roam"
[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "FAILED"; exit 1; }
