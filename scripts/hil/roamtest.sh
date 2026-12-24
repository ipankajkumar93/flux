#!/bin/bash
# Real roaming test (approved plan): laptop wlp4s0 on FluxHIL-24 (2.4 GHz, both routers), move it R1 <-> R2 by
# lowering the serving AP's txpower at runtime (iw, no UCI change). Measures: L2 events (iw event -t), ping gap to
# the internet (out only over Wi-Fi), router logs (hostapd FT auth, usteer). Always restores on exit.
set -u
OUT=${1:?outdir}; mkdir -p "$OUT"
K=(-o BatchMode=yes -o ConnectTimeout=6 -i "$HOME/.ssh/flux_hil_ed25519")
R1=192.168.1.1; R2=192.168.1.2
CON=FluxHIL-roam; HOME_CON="Restricted AirSpace"; IF=wlp4s0
r() { ssh "${K[@]}" "root@$1" "$2"; }
B1=$(r $R1 "iw dev phy0-ap0 info | awk '/addr/{print \$2}'"); B2=$(r $R2 "iw dev phy0-ap0 info | awk '/addr/{print \$2}'")
restore() {
  r $R1 'iw dev phy0-ap0 set txpower auto' 2>/dev/null; r $R2 'iw dev phy0-ap0 set txpower auto' 2>/dev/null
  kill "${EVPID:-0}" "${PINGPID:-0}" 2>/dev/null
  nmcli con down "$CON" >/dev/null 2>&1; nmcli con delete "$CON" >/dev/null 2>&1
  nmcli con up "$HOME_CON" >/dev/null 2>&1 || nmcli con up "$HOME_CON" >/dev/null 2>&1
  echo "RESTORE: txpower $(r $R1 "iw dev phy0-ap0 info | awk '/txpower/{print \$2}'")/$(r $R2 "iw dev phy0-ap0 info | awk '/txpower/{print \$2}'") dBm; laptop on: $(nmcli -t -f DEVICE,CONNECTION dev | grep "^$IF:")"
}
trap restore EXIT
bss() { iw dev $IF link | awk '/Connected to/{print $3}'; }
name() { [ "$1" = "$B1" ] && echo R1 || { [ "$1" = "$B2" ] && echo R2 || echo "?($1)"; }; }

KEY=$(r $R1 'uci -q get wireless.default_radio0.key')
T0=$(r $R1 'date +%s')
nmcli con add type wifi ifname $IF con-name "$CON" ssid FluxHIL-24 autoconnect no \
  802-11-wireless.band bg wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$KEY" ipv4.method auto ipv6.method disabled >/dev/null
unset KEY
nmcli con up "$CON" >/dev/null || { echo "JOIN FAILED"; exit 1; }
sleep 4
MAC=$(cat /sys/class/net/$IF/address)
echo "joined: bssid $(bss) = $(name "$(bss)"); laptop $MAC $(ip -4 -o addr show $IF | awk '{print $4}'); $(iw dev $IF link | grep -E 'signal|freq' | tr -s ' \t' ' ')"
echo "R1 sees: $(r $R1 "iw dev phy0-ap0 station get $MAC 2>/dev/null | grep -E 'signal:' | head -1 | tr -s ' \t' ' '")"
# Setup only (not measured): start on R1, since R2 (wpad-basic, no 802.11v) cannot send a transition request.
if [ "$(bss)" = "$B2" ]; then
  r $R2 "ubus call hostapd.phy0-ap0 del_client '{\"addr\":\"$MAC\",\"reason\":5,\"deauth\":false,\"ban_time\":15000}'"
  for i in $(seq 1 60); do [ "$(bss)" = "$B1" ] && break; sleep 0.5; done
  echo "setup: moved to $(name "$(bss)") (R2 released it with a 15 s ban)"; sleep 20
fi
iw event -t > "$OUT/iw-events.txt" 2>&1 & EVPID=$!
ping -D -i 0.2 -W 1 -I $IF 1.1.1.1 > "$OUT/ping.txt" 2>&1 & PINGPID=$!
sleep 5

move() { # the serving AP asks the laptop to move (802.11v BSS transition, as usteer does), naming the other AP
  local from; from=$(bss); local fip=$R1 tip=$R2; [ "$from" = "$B2" ] && { fip=$R2; tip=$R1; }
  local nr; nr=$(r $tip "ubus call hostapd.phy0-ap0 rrm_nr_get_own | jsonfilter -e '@.value[2]'")
  local t=$(date +%s.%N); echo "MOVE $(name "$from") -> $( [ $tip = $R1 ] && echo R1 || echo R2 ): BSS transition request at $t"
  r $fip "ubus call hostapd.phy0-ap0 bss_transition_request '{\"addr\":\"$MAC\",\"disassociation_imminent\":true,\"disassociation_timer\":100,\"validity_period\":100,\"abridged\":true,\"neighbors\":[\"$nr\"]}' 2>&1; echo \"  btm rc=\$? nr=${nr:0:12}\""
  local end=$((SECONDS+60)) now
  while [ $SECONDS -lt $end ]; do
    now=$(bss)
    if [ -n "$now" ] && [ "$now" != "$from" ]; then echo "  moved to $(name "$now") after $(echo "$(date +%s.%N) - $t" | bc | cut -c1-5)s"; break; fi
    sleep 0.2
  done
  [ "$(bss)" = "$from" ] && echo "  NOT MOVED in 60s (still on $(name "$from"))"
  sleep 12
}
move
sleep 3
kill $PINGPID $EVPID 2>/dev/null; wait $PINGPID $EVPID 2>/dev/null
echo "--- ping: $(tail -2 "$OUT/ping.txt" | head -1)"
# Largest gap between consecutive replies (ping -D timestamps).
awk -F'[][]' '/bytes from/{ if (p) { g=$2-p; if (g>m) {m=g; at=$2} } p=$2 } END { printf "--- largest reply gap %.2fs (ending %s)\n", m, at }' "$OUT/ping.txt"
echo "--- laptop L2 events:"; grep -vE "scan (started|aborted)|new scan results|regulatory" "$OUT/iw-events.txt" | head -30
for ip in $R1 $R2; do
  echo "--- $ip hostapd/usteer for $MAC:"
  r $ip "logread | awk -v t0=$T0 '1' | grep -iE '$MAC|usteer.*(steer|kick|roam|transition)' | grep -vE 'Found nl80211|Connecting to local' | tail -12"
done
