#!/bin/sh
# usage: scripts/test/adopt-checks.sh
# "Ready to adopt" (TO_DO 13, U-TD13) against two real OpenWrt 25.12 rootfs containers on a private
# network: fx-gw (Gateway) and fx-ap (standalone router with a root password). Checks the scan, every
# refusal, a full Monitored-AP adoption read back on the AP, that no secret ever appears in a process
# command line on the Gateway, and that no pairing secret is stored there. Never touches a real router.
# Adopted-AP mode is only checked up to the "not_prepared" refusal: inside a container `sysntpd restart`
# and `network reload` each block for 30 s, so the AP's own join outlives rpcd's limit (HIL row instead).
# Needs network for `apk add ucode-mod-digest`. Leaves the containers running; remove with
# `docker rm -f fx-gw fx-ap; docker network rm fluxadopt`.
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
IMG=${IMG:-ghcr.io/openwrt/rootfs:x86_64-25.12.7}
fail=0
ok() { echo "  PASS  $1"; }
bad() { echo "  FAIL  $1"; fail=1; }
G() { docker exec -i fx-gw sh -c "$1"; }
A() { docker exec -i fx-ap sh -c "$1"; }

docker network create fluxadopt >/dev/null 2>&1 || true
for c in fx-gw fx-ap; do
  docker rm -f "$c" >/dev/null 2>&1
  docker run -d --name "$c" --network fluxadopt "$IMG" /sbin/init >/dev/null || { echo "cannot start $c"; exit 1; }
done
sleep 8
GW_IP=$(G "ip -4 -o addr show dev eth0 | awk '{print \$4}' | cut -d/ -f1")
AP_IP=$(A "ip -4 -o addr show dev eth0 | awk '{print \$4}' | cut -d/ -f1")
for c in fx-gw fx-ap; do
  docker exec "$c" sh -c 'apk update >/dev/null 2>&1; apk add ucode-mod-digest >/dev/null 2>&1; mkdir -p /usr/libexec/rpcd'
  docker cp "$ROOT/openwrt/files-mesh/usr/libexec/rpcd/flux.mesh" "$c:/usr/libexec/rpcd/flux.mesh"
  docker cp "$ROOT/openwrt/files-mesh/usr/share/rpcd/acl.d/flux-mesh-public.json" "$c:/usr/share/rpcd/acl.d/"
  docker cp "$ROOT/openwrt/files/usr/share/rpcd/acl.d/flux.json" "$c:/usr/share/rpcd/acl.d/"
  docker exec "$c" sh -c 'chmod +x /usr/libexec/rpcd/flux.mesh; touch /etc/config/flux; uci set flux.mesh=mesh; uci set flux.mesh.mesh_id=flux; uci set network.lan.netmask=255.255.255.0; uci commit'
done
G "uci set flux.mesh.role=controller; uci set network.lan.ipaddr=$GW_IP; touch /etc/config/wireless
   uci set wireless.radio0=wifi-device; uci set wireless.radio0.band=5g
   uci set wireless.t=wifi-iface; uci set wireless.t.device=radio0; uci set wireless.t.network=lan; uci set wireless.t.mode=ap
   uci set wireless.t.ssid=AdoptTest; uci set wireless.t.encryption=sae-mixed; uci set wireless.t.key=adopt-test-key
   uci commit; /etc/init.d/rpcd restart"
A "uci set flux.mesh.role=standalone; uci set flux.mesh.mode=standalone; uci set network.lan.ipaddr=$AP_IP
   uci set network.lan.gateway=$GW_IP; uci set dhcp.lan.ignore=1; uci -q delete network.wan; uci commit
   printf 'adopt-pw\nadopt-pw\n' | passwd root >/dev/null 2>&1; /etc/init.d/rpcd restart"
sleep 2
adopt() { printf '%s' "$1" > /tmp/fx-adopt.json; docker cp /tmp/fx-adopt.json fx-gw:/tmp/req.json; rm -f /tmp/fx-adopt.json; G '/usr/libexec/rpcd/flux.mesh call adopt < /tmp/req.json'; }
expect() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1: $2" ;; esac; }

echo "--- refusals"
expect "outside the LAN" "$(adopt '{"ip":"8.8.8.8","password":"x"}')" '"invalid_lan_ip"'
expect "the Gateway itself" "$(adopt "{\"ip\":\"$GW_IP\",\"password\":\"x\"}")" '"invalid_lan_ip"'
expect "bad octet" "$(adopt '{"ip":"10.89.0.300","password":"x"}')" '"invalid_lan_ip"'
expect "nobody there" "$(adopt "{\"ip\":\"${GW_IP%.*}.250\",\"password\":\"x\"}")" '"unreachable"'
expect "wrong password" "$(adopt "{\"ip\":\"$AP_IP\",\"password\":\"nope\"}")" '"auth_failed"'
A "uci set dhcp.lan.ignore=0; uci commit dhcp"
expect "not prepared as AP" "$(adopt "{\"ip\":\"$AP_IP\",\"password\":\"adopt-pw\",\"mode\":\"adopt\"}")" '"not_prepared"'
A "uci set dhcp.lan.ignore=1; uci commit dhcp"

echo "--- scan"
expect "AP listed" "$(G 'echo {} | /usr/libexec/rpcd/flux.mesh call ready_nodes')" "\"ip\": \"$AP_IP\""

echo "--- monitored adoption, argv sampled on the Gateway"
printf '%s' "{\"ip\":\"$AP_IP\",\"password\":\"adopt-pw\",\"mode\":\"monitor\"}" > /tmp/fx-adopt.json
docker cp /tmp/fx-adopt.json fx-gw:/tmp/req.json; rm -f /tmp/fx-adopt.json
docker exec -d fx-gw sh -c '/usr/libexec/rpcd/flux.mesh call adopt < /tmp/req.json > /tmp/adopt.out 2>&1'
leak=0
for _ in $(seq 1 60); do
  n=$(G 'for p in /proc/[0-9]*; do c=$(tr "\0" " " < $p/cmdline 2>/dev/null); case "$c" in *for\ p\ in*) ;; *adopt-pw*|*FM5.*|*ubus_rpc_session*) echo x ;; esac; done' 2>/dev/null | wc -l)
  [ "$n" -gt 0 ] && leak=1
  sleep 0.3
done
sleep 5
[ "$leak" = 0 ] && ok "no password, join code or session id in any command line" || bad "secret seen in a command line"
expect "adopt answered ok" "$(G 'cat /tmp/adopt.out')" '"ok": true'
expect "AP is an agent in monitor mode" "$(A 'echo $(uci -q get flux.mesh.role) $(uci -q get flux.mesh.mode)')" 'agent monitor'

echo "--- an AP that changed its address: umdns lists the old one too, as a second \"ipv4\" key"
OLD_IP="${GW_IP%.*}.251"
moved() { # $1, $2: the two addresses in the order umdns prints them -> "ip online mode" of every other router
  printf '#!/bin/sh\ncase "$*" in *"umdns browse"*) cat /tmp/fake/u.json ;; *) exec /bin/ubus "$@" ;; esac\n' > /tmp/fx-ubus
  printf '{ "_flux._tcp": { "fx-ap": { "txt": "role=agent;mesh_id=flux;mode=adopt;name=fx-ap", "ipv4": "%s", "ipv4": "%s" } } }' "$1" "$2" > /tmp/fx-u.json
  G 'mkdir -p /tmp/fake'
  docker cp /tmp/fx-ubus fx-gw:/tmp/fake/ubus; docker cp /tmp/fx-u.json fx-gw:/tmp/fake/u.json; rm -f /tmp/fx-ubus /tmp/fx-u.json
  G "chmod +x /tmp/fake/ubus; echo '{\"$OLD_IP\":{\"ip\":\"$OLD_IP\",\"name\":\"fx-ap\",\"role\":\"agent\",\"mode\":\"adopt\"}}' > /tmp/flux-mesh-peers.json
     echo {} | PATH=/tmp/fake:\$PATH /usr/libexec/rpcd/flux.mesh call nodes" > /tmp/fx-nodes.json
  python3 -I -c 'import json; print(" ".join("%s %s %s" % (n["ip"], n["online"], n["mode"]) for n in json.load(open("/tmp/fx-nodes.json"))["nodes"] if not n["self"]))'
  rm -f /tmp/fx-nodes.json
}
for order in "$AP_IP $OLD_IP" "$OLD_IP $AP_IP"; do
  # shellcheck disable=SC2086
  got="$(moved $order 2>/dev/null)"
  [ "$got" = "$AP_IP True monitor" ] && ok "one online router at its new address ($order)" || bad "moved AP ($order): $got"
done
G 'cat /etc/config/flux' | grep -qiE 'pin|key|FM5' && bad "a pairing secret is stored on the Gateway" || ok "no pairing secret stored on the Gateway"
expect "already in a mesh" "$(adopt "{\"ip\":\"$AP_IP\",\"password\":\"adopt-pw\",\"mode\":\"monitor\"}")" '"not_standalone"'

[ "$fail" = 0 ] && echo "ADOPT CHECKS: ALL PASSED" || echo "ADOPT CHECKS: FAILURES"
exit $fail
