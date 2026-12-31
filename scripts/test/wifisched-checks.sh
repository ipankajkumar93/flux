#!/bin/sh
# usage: scripts/test/wifisched-checks.sh <privileged-openwrt-container-with-its-own-netns>
# Wi-Fi schedule helper (U-TD5B) on a real 25.12 rootfs: dummy interfaces stand in for AP vifs and a
# saved `network.wireless status` reply stands in for the radios (FLUX_WIFI_STATUS_FILE). Checks:
# an SSID in its quiet window goes down; another SSID and a WDS backhaul BSS with the same SSID stay
# up; a `wifi` reload that brings it back up is undone on the next run; a failed down is not recorded;
# disabling the schedule brings it back up, clears the state, and removes only Flux's cron line.
# Never run it against a real router or a container sharing the host's network namespace
# (e.g.: docker run -d --privileged --name fx-ws ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init).
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
C=${1:?container}
fail=0
ok() { echo "  PASS  $1"; }
bad() { echo "  FAIL  $1"; fail=1; }
x() { docker exec -i "$C" sh -c "$1"; }

[ "$(x 'readlink /proc/1/ns/net')" != "$(readlink /proc/1/ns/net 2>/dev/null)" ] || { echo "refusing: container shares the host network namespace"; exit 1; }
docker cp "$HERE/../../openwrt/files/usr/libexec/flux/wifi-sched.uc" "$C:/tmp/wifi-sched.uc"
x 'for i in fxs0 fxs1 fxs2; do ip link del $i 2>/dev/null; ip link add $i type dummy && ip link set $i up; done
   mkdir -p /tmp/ws && cd /tmp/ws && rm -f state crontab cron.update
   printf "0 4 * * * /sbin/reboot # flux-reboot\n* * * * * /usr/libexec/flux/wifi-sched.uc # flux-wifisched\n5 5 * * * echo user-job\n" > crontab
   cat > status.json <<EOF
{ "radio0": { "interfaces": [
  { "ifname": "fxs0", "config": { "mode": "ap", "ssid": "Kids" } },
  { "ifname": "fxs1", "config": { "mode": "ap", "ssid": "Home" } },
  { "ifname": "fxs2", "config": { "mode": "ap", "ssid": "Kids", "wds": true } },
  { "ifname": "fxs9", "config": { "mode": "ap", "ssid": "Kids" } },
  { "ifname": "sta0", "config": { "mode": "sta", "ssid": "Kids" } } ] } }
EOF
   d=$(ucode -e "print([\"\",\"mon\",\"tue\",\"wed\",\"thu\",\"fri\",\"sat\",\"sun\"][localtime().wday])")
   h=$(date +%H | sed "s/^0//"); from=$(printf "%02d:00" $(( (h + 23) % 24 ))); to=$(printf "%02d:59" $h)
   [ "$from" \< "$to" ] || from=00:00
   printf "config wifisched kids\n\toption ssid Kids\n\toption enabled 1\n\tlist days %s\n\toption off_from %s\n\toption off_to %s\n" "$d" "$from" "$to" > flux'
run() { x 'cd /tmp/ws && FLUX_UCI_FILE=flux FLUX_WIFISCHED_STATE=state FLUX_CRONTAB=/tmp/ws/crontab FLUX_WIFI_STATUS_FILE=status.json ucode /tmp/wifi-sched.uc'; }
flag() { x "cat /sys/class/net/$1/flags"; }
isup() { [ $(( $(flag "$1") & 1 )) = 1 ]; }

echo "--- quiet window"
run
isup fxs0 && bad "Kids AP still up" || ok "Kids AP down in its quiet window"
isup fxs1 && ok "Home AP untouched" || bad "Home AP went down"
isup fxs2 && ok "WDS backhaul with the same SSID untouched" || bad "WDS backhaul went down"
st=$(x 'cat /tmp/ws/state')
case "$st" in *fxs0*) ok "state records fxs0" ;; *) bad "state: $st" ;; esac
case "$st" in *fxs9*) bad "failed down recorded: $st" ;; *) ok "failed down (missing iface) not recorded" ;; esac

echo "--- wifi reload brings it back"
x 'ip link set fxs0 up'
run
isup fxs0 && bad "not re-asserted after reload" || ok "re-asserted down after reload"

echo "--- schedule disabled"
x "cd /tmp/ws && sed -i 's/option enabled 1/option enabled 0/' flux"
run
isup fxs0 && ok "Kids AP back up" || bad "Kids AP still down"
x '[ ! -e /tmp/ws/state ]' && ok "state cleared" || bad "state left behind"
cron=$(x 'cat /tmp/ws/crontab')
case "$cron" in *flux-wifisched*) bad "cron line kept" ;; *) ok "own cron line removed" ;; esac
case "$cron" in *flux-reboot*user-job*) ok "other cron lines kept" ;; *) bad "other lines lost: $cron" ;; esac
mode=$(x "ls -l /tmp/ws/crontab | cut -c1-10")
[ "$mode" = "-rw-------" ] && ok "crontab mode 0600" || bad "crontab mode $mode"
[ "$(x 'cat /tmp/ws/cron.update')" = crontab ] && ok "crond told to re-read" || bad "no cron.update"

echo "--- HW-118: the radio is silent after its quiet hours"
# Stand-ins: `iw` says no SSID while /tmp/ws/silent exists; `ubus ... up` ends that and starts every network of the radio.
x 'mkdir -p /tmp/ws/bin && cd /tmp/ws/bin
   printf "#!/bin/sh\necho \"Interface \$2\"; [ -e /tmp/ws/silent ] || printf \"\\tssid Kids\\n\"\n" > iw
   printf "#!/bin/sh\necho \"\$*\" >> /tmp/ws/calls\ncase \"\$3\" in up) rm -f /tmp/ws/silent; ip link set fxs1 up;; esac\n" > ubus
   chmod +x iw ubus'
wake() { # $1 = Home is in its quiet hours as well
	x "cd /tmp/ws && rm -f calls && ip link set fxs0 down && ip link set fxs1 down && printf '{\"fxs0\":true,\"fxs1\":true}' > state
	   printf 'config wifisched home\n\toption ssid Home\n\toption enabled $1\n\tlist days mon\n\tlist days tue\n\tlist days wed\n\tlist days thu\n\tlist days fri\n\tlist days sat\n\tlist days sun\n\toption off_from 00:00\n\toption off_to 23:59\n' > flux
	   PATH=/tmp/ws/bin:\$PATH FLUX_UCI_FILE=flux FLUX_WIFISCHED_STATE=state FLUX_CRONTAB=/tmp/ws/crontab FLUX_WIFI_STATUS_FILE=status.json ucode /tmp/wifi-sched.uc"
}
x 'touch /tmp/ws/silent'
wake 1
[ "$(x 'cat /tmp/ws/calls')" = "$(printf 'call network.wireless down { "device": "radio0" }\ncall network.wireless up { "device": "radio0" }')" ] && ok "that radio is restarted once" || bad "calls: $(x 'cat /tmp/ws/calls')"
isup fxs0 && ok "Kids AP up" || bad "Kids AP down"
isup fxs1 && bad "Home AP left on in its quiet hours" || ok "Home AP, still in quiet hours, is off again"
wake 0
[ -z "$(x 'cat /tmp/ws/calls 2>/dev/null')" ] && ok "a network that is on the air: no restart" || bad "restarted without a reason"

x 'for i in fxs0 fxs1 fxs2; do ip link del $i; done; rm -rf /tmp/ws /tmp/wifi-sched.uc'
[ "$fail" = 0 ] && echo "WIFISCHED CHECKS: ALL PASSED" || echo "WIFISCHED CHECKS: FAILURES"
exit $fail
