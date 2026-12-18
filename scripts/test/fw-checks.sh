#!/bin/sh
# usage: scripts/test/fw-checks.sh <running-openwrt-container>
# Firewall packet test (TO_DO item 8, U-TD8b). Inside a throwaway OpenWrt 25.12+ rootfs container:
# one network namespace per test device, joined to the container's root namespace (the "router") by
# a veth pair; fw4 loads scripts/test/fw-fixture.uci; netcat TCP probes from each device check every
# line of scripts/test/fw-expect.txt. tests/access-map-packets.test.ts runs the Access Map model on the
# same two files, so model and packets must agree. The container shares the host's kernel: nftables
# kernel features are the host's, the fw4/nft userspace is OpenWrt's.
# Never run it against a real router: it replaces the firewall config.
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
C=${1:?container name or id}
fail=0
FAILF=$(mktemp)
x() { docker exec "$C" sh -c "$1" 2>/dev/null; }

echo "--- packages and topology"
# nsenter, not `ip netns exec`/`ip -n`: those remount /sys, which a rootless container refuses.
x "apk add ip-full netcat nsenter >/dev/null 2>&1" || { echo "  FAIL  apk add ip-full netcat nsenter (needs network)"; exit 1; }
docker cp "$HERE/fw-fixture.uci" "$C:/root/fw-fixture.uci" >/dev/null 2>&1
# ns  router-if  router-addr     host-addr       host-mac
x '
set -e
sysctl -qw net.ipv4.ip_forward=1
for row in "lan fl-lan 10.71.1.1 10.71.1.10 02:71:00:00:01:10" "kid fl-kid 10.71.4.1 10.71.4.20 02:71:00:00:04:14" \
           "guest fl-guest 10.71.2.1 10.71.2.10 02:71:00:00:02:10" "iot fl-iot 10.71.3.1 10.71.3.10 02:71:00:00:03:10" \
           "net fl-wan 10.71.9.1 10.71.9.10 02:71:00:00:09:10"; do
  set -- $row
  ns="flt$1"   # prefixed: never collides with a namespace something else created
  ip netns del "$ns" 2>/dev/null || true; ip link del "$2" 2>/dev/null || true
  ip netns add "$ns"
  ip link add "$2" type veth peer name eth0 netns "$ns"
  ip addr add "$3/24" dev "$2"; ip link set "$2" up
  in="nsenter --net=/var/run/netns/$ns"
  $in ip link set lo up
  $in ip link set eth0 address "$5"
  $in ip addr add "$4/24" dev eth0; $in ip link set eth0 up
  $in ip route add default via "$3"
done
' && echo "  PASS  5 test devices up" || { echo "  FAIL  topology"; exit 1; }

echo "--- load the fixture with fw4"
x "cp /etc/config/firewall /root/firewall.before 2>/dev/null; uci import firewall < /root/fw-fixture.uci && uci commit firewall && fw4 reload >/dev/null 2>&1" \
  && echo "  PASS  fw4 loaded the fixture" || { echo "  FAIL  fw4 reload"; exit 1; }

echo "--- listeners"
# Every probe target listens on the ports the table uses (a closed port would look like BLOCK).
ports=$(grep -v '^#' "$HERE/fw-expect.txt" | awk 'NF {print $3}' | sort -u | tr '\n' ' ')
x "pkill -f 'nc -l -p' 2>/dev/null; true"
for ns in root lan kid guest iot net; do
  run=$([ $ns = root ] && echo "" || echo "nsenter --net=/var/run/netns/flt$ns")
  for p in $ports 443; do
    x "setsid sh -c 'while :; do $run nc -l -p $p >/dev/null 2>&1 </dev/null; done' >/dev/null 2>&1 </dev/null &"
  done
done
sleep 1

echo "--- probes"
grep -v '^#' "$HERE/fw-expect.txt" | while read -r from ip port want mfrom mto check; do
  [ -n "$from" ] || continue
  if x "nsenter --net=/var/run/netns/flt$from nc -z -w 2 $ip $port </dev/null"; then got=ALLOW; else got=BLOCK; fi
  if [ "$got" = "$want" ]; then echo "  PASS  $from -> $ip:$port $got"; else echo "  FAIL  $from -> $ip:$port: got $got, want $want ($check)"; echo "$from $ip $port" >> "$FAILF"; fi
done
[ -s "$FAILF" ] && fail=1
rm -f "$FAILF"

echo "--- control: with no ruleset, every BLOCK line connects (so each block above came from the firewall)"
x "nft flush ruleset"
grep -v '^#' "$HERE/fw-expect.txt" | while read -r from ip port want rest; do
  [ "$want" = BLOCK ] || continue
  if x "nsenter --net=/var/run/netns/flt$from nc -z -w 2 $ip $port </dev/null"; then echo "  PASS  control $from -> $ip:$port reachable"; else echo "  FAIL  control $from -> $ip:$port unreachable without a firewall: listener or route missing"; echo x >> "$FAILF"; fi
done
[ -s "$FAILF" ] && fail=1
rm -f "$FAILF"

echo "--- nft time matches used by people pause/bedtime (U-TD10)"
x "nft -c -f - <<'EOT'
table inet flux_probe {
  chain f { type filter hook forward priority -1;
    meta hour \"22:00\"-\"07:00\" ether saddr 02:71:00:00:04:14 drop
    meta day { \"Saturday\", \"Sunday\" } ether saddr 02:71:00:00:04:14 drop
    meta time < \"2030-01-01 00:00\" ether saddr 02:71:00:00:04:14 drop
  }
}
EOT" && echo "  PASS  nft accepts meta hour/day/time (syntax check)" || { echo "  FAIL  nft rejects meta hour/day/time"; fail=1; }

echo "--- clean up"
x "pkill -f 'nc -l -p' 2>/dev/null; for n in lan kid guest iot net; do ip netns del flt\$n 2>/dev/null; ip link del fl-\$n 2>/dev/null; done; ip link del fl-wan 2>/dev/null; cp /root/firewall.before /etc/config/firewall 2>/dev/null; fw4 reload >/dev/null 2>&1; true"
echo "=== firewall packet checks: $([ $fail = 0 ] && echo PASSED || echo FAILED) ==="
exit $fail
