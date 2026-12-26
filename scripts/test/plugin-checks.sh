#!/bin/sh
# usage: scripts/test/plugin-checks.sh <running-openwrt-container>
# Router-plugin contract suite (TO_DO item 8, U-TD8a). Installs Flux's rpcd helpers, ACL files and
# uci-defaults from this tree into a throwaway OpenWrt 25.12+ rootfs container, plus the packages the
# Makefile declares as DEPENDS, then checks with the real ubusd + rpcd:
#   - every helper answers `list` with JSON and registers exactly those methods on ubus;
#   - every registered method is granted by some ACL file, and no ACL grants a method that does not exist;
#   - read methods answer a JSON object within their time limit; bad input is refused without side effects;
#   - rpcd keeps answering other calls while a helper call is running;
#   - the uci-defaults scripts are idempotent (a second run changes no UCI config).
# Never run it against a real router: it installs packages and changes config.
# Start a container: docker run -d --name flux-plugins --privileged ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$HERE/../.." && pwd)
C=${1:?container name or id}
fail=0
known=0

pass() { echo "  PASS  $*"; }
bad() { echo "  FAIL  $*"; fail=1; }
# A check that fails on today's code because of a recorded defect (AUDIT/TECH_DEBT.md, found during U-TD8a).
# It turns into FAIL once the defect is fixed, so the expectation gets flipped in the same change.
known_bad() { echo "  KNOWN $*"; known=$((known + 1)); }
x() { docker exec "$C" sh -c "$1" 2>/dev/null; }
# JSON reader run inside the router (ucode ships with every 25.12 image):
#   jq keys      -> top-level keys of the object on stdin, one per line (exit 1 if not an object)
#   jq get <key> -> that top-level value as JSON (exit 1 if not an object)
JQ='import { stdin } from "fs"; let o = json(stdin.read("all") || "null"); if (type(o) != "object") exit(1);
if (ARGV[0] == "keys") print(join("\n", sort(keys(o))), "\n"); else print(sprintf("%J", o[ARGV[1]]), "\n");'
now_ms() { echo $(($(date +%s%N) / 1000000)); }

# Never a real router: this suite breaks the network on purpose.
docker inspect "$C" >/dev/null 2>&1 || { echo "no such container: $C"; exit 2; }

echo "--- install helpers, ACLs, uci-defaults and declared dependencies"
deps=$(sed -n 's/^[[:space:]]*DEPENDS:=//p' "$ROOT/openwrt/Makefile" | tr ' ' '\n' | sed -n 's/^+//p' | grep -v '^flux' | sort -u | tr '\n' ' ')
x "mkdir -p /usr/libexec/rpcd /usr/share/rpcd/acl.d /etc/uci-defaults /etc/umdns /etc/hotplug.d/iface /var/lock"
for f in "$ROOT"/openwrt/files/usr/libexec/rpcd/* "$ROOT"/openwrt/files-mesh/usr/libexec/rpcd/*; do docker cp "$f" "$C:/usr/libexec/rpcd/" >/dev/null 2>&1; done
for f in "$ROOT"/openwrt/files/usr/share/rpcd/acl.d/* "$ROOT"/openwrt/files-mesh/usr/share/rpcd/acl.d/*; do docker cp "$f" "$C:/usr/share/rpcd/acl.d/" >/dev/null 2>&1; done
for f in "$ROOT"/openwrt/files*/etc/uci-defaults/*; do docker cp "$f" "$C:/root/" >/dev/null 2>&1; done
docker cp "$ROOT/openwrt/files-mesh/etc/umdns/flux.json" "$C:/etc/umdns/" >/dev/null 2>&1
x "mkdir -p /usr/libexec/flux"
docker cp "$ROOT/openwrt/files-mesh/usr/libexec/flux/mesh-guard" "$C:/usr/libexec/flux/" >/dev/null 2>&1
docker cp "$ROOT/openwrt/files-mesh/etc/hotplug.d/iface/98-flux-mesh-guard" "$C:/etc/hotplug.d/iface/" >/dev/null 2>&1
x "chmod 755 /usr/libexec/rpcd/flux.* /usr/libexec/flux/mesh-guard"
printf '%s\n' "$JQ" | docker exec -i "$C" sh -c 'cat > /root/jq.uc'
jq() { docker exec -i "$C" ucode /root/jq.uc "$@" 2>/dev/null; }
if x "apk update >/dev/null 2>&1 && apk add $deps >/dev/null 2>&1"; then pass "apk add DEPENDS: $deps"; else bad "apk add DEPENDS failed (needs network): $deps"; fi
x "/etc/init.d/rpcd restart; sleep 2"

echo "--- uci-defaults: first run applies, second run changes nothing"
for s in 90-flux 91-flux-https 92-flux-mesh; do x "sh /root/$s >/dev/null 2>&1"; done
x "sleep 2"
before=$(x "uci export 2>/dev/null | md5sum")
for s in 90-flux 91-flux-https 92-flux-mesh; do x "sh /root/$s >/dev/null 2>&1"; done
x "sleep 2"
after=$(x "uci export 2>/dev/null | md5sum")
[ -n "$before" ] && [ "$before" = "$after" ] && pass "uci-defaults idempotent" || bad "uci-defaults second run changed UCI ($before vs $after)"

echo "--- registration: list output == ubus methods, and every method granted by an ACL"
acl_methods=$(x "cat /usr/share/rpcd/acl.d/flux*.json" | tr -d ' \n\t' | grep -o '"flux\.[a-z]*":\[[^]]*\]' | sed 's/"\(flux\.[a-z]*\)":\[\(.*\)\]/\1 \2/' | while read -r obj ms; do
  printf '%s\n' "$ms" | tr ',' '\n' | tr -d '"' | sed "s/^/$obj./"; done | sort -u)
for h in $(x "ls /usr/libexec/rpcd/ | grep '^flux\\.'"); do
  keys=$(x "/usr/libexec/rpcd/$h list" | jq keys)
  [ -n "$keys" ] && pass "$h list is a JSON object ($(echo $keys | wc -w) methods)" || bad "$h list is not a JSON object"
  reg=$(x "ubus -v list $h" | sed -n 's/^[[:space:]]*"\([a-z_]*\)":.*/\1/p' | sort -u)
  [ "$keys" = "$reg" ] && pass "$h: ubus registered every listed method" || bad "$h: listed [$(echo $keys)] vs registered [$(echo $reg)]"
  for m in $reg; do
    printf '%s\n' "$acl_methods" | grep -qx "$h.$m" || bad "$h.$m is not granted by any ACL file"
  done
done
for am in $acl_methods; do
  obj=${am%.*}; m=${am##*.}
  x "ubus -v list $obj" | grep -q "\"$m\":" || bad "ACL grants $am, which the helper does not register"
done
[ $fail = 0 ] && pass "ACL grants match the registered methods"

# call <label> <limit-ms> <object> <method> <json> <key> [expected]: the answer must be a JSON object,
# arrive within the limit, have <key> (any value, or exactly [expected] as JSON, e.g. false).
call() {
  t0=$(now_ms)
  out=$(x "ubus -t 60 call $3 $4 '$5'")
  rc=$?
  dt=$(($(now_ms) - t0))
  if [ $rc != 0 ]; then bad "$1: ubus exit $rc"; return; fi
  if [ "$dt" -gt "$2" ]; then bad "$1: took ${dt} ms (limit $2)"; return; fi
  got=$(printf %s "$out" | jq get "$6")
  if [ $? != 0 ] || [ "$got" = "null" ] || { [ -n "$7" ] && [ "$got" != "$7" ]; }; then
    bad "$1: $6 = ${got:-<not an object>}${7:+ (want $7)}: $(printf %s "$out" | tr -d '\n\t' | cut -c1-140)"
    return
  fi
  pass "$1 (${dt} ms)"
}

echo "--- read methods answer a JSON object in time"
call "clients.get" 5000 flux.clients get '{}' available true
call "monitor.status" 5000 flux.monitor status '{}' available
call "monitor.downtime_log" 5000 flux.monitor downtime_log '{}' events
call "monitor.speed_history" 5000 flux.monitor speed_history '{}' results
call "monitor.speed_job" 5000 flux.monitor speed_job '{}' running
call "monitor.capabilities" 5000 flux.monitor capabilities '{}' tools
call "monitor.thermal" 5000 flux.monitor thermal '{}' sensors
call "mesh.info" 5000 flux.mesh info '{}' engine
call "mesh.status" 5000 flux.mesh status '{}' role
call "mesh.identity" 5000 flux.mesh identity '{}' role
call "mesh.check_gateway" 5000 flux.mesh check_gateway '{}' state
call "mesh.nodes (no refresh)" 8000 flux.mesh nodes '{"refresh":false}' nodes

echo "--- bad input is refused and changes nothing"
cfg0=$(x "uci export flux | md5sum; ls -la /etc/flux 2>/dev/null | md5sum")
call "monitor.run_speedtest rejects backend 'x;id'" 5000 flux.monitor run_speedtest '{"backend":"x;id"}' ok false
call "mesh.join rejects a malformed code" 8000 flux.mesh join '{"code":"x","key":"y"}' ok false
call "ap.probe rejects a non-IP" 5000 flux.ap probe '{"ip":"not-ip"}' ok false
call "ap.probe refuses a non-LAN address (SSRF guard)" 5000 flux.ap probe '{"ip":"192.0.2.1"}' ok false
call "ap.call rejects '1.2.3.4;id'" 5000 flux.ap call '{"ip":"1.2.3.4;id","body":{}}' ok false
cfg1=$(x "uci export flux | md5sum; ls -la /etc/flux 2>/dev/null | md5sum")
[ "$cfg0" = "$cfg1" ] && pass "flux config and /etc/flux unchanged by refused calls" || bad "a refused call changed flux config or /etc/flux"

out=$(x "ubus call flux.mesh remove_node '{\"ip\":\"1.2.3.4;id\"}'")
x "uci -q get flux.mesh.removed_nodes" | grep -q ';' && bad "remove_node stored an invalid address" || pass "remove_node stores nothing for '1.2.3.4;id'"
[ "$(printf %s "$out" | jq get ok)" = false ] && pass "remove_node answers ok=false for an invalid address" || bad "remove_node answers ok=true for an invalid address"

role0=$(x "uci -q get flux.mesh.role")
out=$(x "ubus call flux.mesh set_role '{\"role\":\"bogus\"}'")
role1=$(x "uci -q get flux.mesh.role")
if [ "$role1" = "bogus" ]; then bad "set_role stores an unknown role"; else pass "set_role refuses an unknown role"; fi
x "ubus call flux.mesh set_role '{\"role\":\"${role0:-standalone}\"}' >/dev/null"

out=$(x "ubus call flux.monitor clear_history '{\"target\":\"bogus\"}'")
[ "$(printf %s "$out" | jq get ok)" = false ] && pass "clear_history refuses an unknown target" || bad "clear_history clears everything for an unknown target"

x "rm -f /tmp/flux-version"
v1=$(x "ubus call flux.mesh identity '{}'" | jq get ver); v2=$(x "ubus call flux.mesh identity '{}'" | jq get ver)
[ "$v1" = "$v2" ] && pass "identity gives the same Flux version twice (${v1:-none installed})" || bad "identity version changed: '$v1' then '$v2'"

echo "--- flux.history (U-TD2): begin/record/list/get, outside-Flux edits, refusals, file modes"
x "rm -rf /etc/flux/history /var/run/flux-history"
hn0=$(x "uci -q get system.@system[0].hostname")
x "ubus call flux.history begin '{\"configs\":[\"system\",\"dhcp\"]}' >/dev/null; uci set system.@system[0].hostname=hist-a; uci commit system"
id=$(x "ubus call flux.history record '{\"page\":\"Admin <x>\"}'" | jq get id | tr -d '"')
[ -n "$id" ] && [ "$id" != null ] && pass "record after a change returns an id ($id)" || bad "record returned no id"
lst=$(x "ubus call flux.history list" | tr -d ' \n\t')
printf %s "$lst" | grep -q '"configs":\["system"\]' && pass "entry lists only the changed config (system, not dhcp)" || bad "entry configs wrong: $lst"
printf %s "$lst" | grep -q '"page":"Adminx"' && pass "page text is sanitised" || bad "page not sanitised"
g=$(x "ubus call flux.history get '{\"id\":\"$id\"}'")
printf %s "$g" | grep -q "hist-a" && pass "get returns the after-text" || bad "get missing after-text"
x "ubus call flux.history begin '{\"configs\":[\"system\"]}' >/dev/null"
out=$(x "ubus call flux.history record '{}'")
[ "$(printf %s "$out" | jq get id)" = null ] && pass "no change → no entry" || bad "entry recorded without a change"
x "uci set system.@system[0].hostname=hist-luci; uci commit system"
out=$(x "ubus call flux.history begin '{\"configs\":[\"system\"]}'"); x "ubus call flux.history record '{}' >/dev/null"
[ "$(printf %s "$out" | jq get outside)" = 1 ] && pass "an edit outside Flux becomes its own entry" || bad "outside edit not detected: $out"
out=$(x "ubus call flux.history record '{}'")
[ "$(printf %s "$out" | jq get ok)" = false ] && pass "record with nothing pending is refused" || bad "record without begin accepted"
out=$(x "ubus call flux.history begin '{\"configs\":[\"../../etc/shadow\"]}'")
[ "$(printf %s "$out" | jq get ok)" = false ] && pass "begin refuses a path-like config name" || bad "begin accepted a path"
out=$(x "ubus call flux.history get '{\"id\":\"1;id\"}'")
[ "$(printf %s "$out" | jq get ok)" = false ] && pass "get refuses a malformed id" || bad "get accepted a malformed id"
m=$(x "ls -ld /etc/flux/history /etc/flux/history/index.json /var/run/flux-history" | cut -c1-10 | tr '\n' ' ')
[ "$m" = "drwx------ -rw------- drwx------ " ] && pass "history files 0600 in 0700 folders" || bad "history modes: $m"
x "i=0; while [ \$i -lt 105 ]; do ubus call flux.history begin '{\"configs\":[\"system\"]}' >/dev/null; uci set system.@system[0].hostname=cap\$i; uci commit system; ubus call flux.history record '{}' >/dev/null; i=\$((i+1)); done"
n=$(x "ubus call flux.history list" | tr -d ' \n\t' | grep -o '"id":' | wc -l)
[ "$n" = 100 ] && pass "entry cap: 100 kept after 105 changes" || bad "entry cap: $n entries"
refs=$(x "ucode -e 'import {readfile} from \"fs\"; let j=json(readfile(\"/etc/flux/history/index.json\")); let u={}; for (let k,v in j.last) u[v]=1; for (let e in j.entries) for (let c in e.configs) { u[c.before]=1; u[c.after]=1; } print(length(keys(u)))'")
blobs=$(x "ls /etc/flux/history/blobs | wc -l")
[ -n "$refs" ] && [ "$blobs" = "$refs" ] && pass "blob GC: $blobs blobs, all referenced" || bad "blob GC: $blobs blobs vs $refs referenced"
x "uci set system.@system[0].hostname='${hn0:-OpenWrt}'; uci commit system"

echo "--- join codes: one-time key, nothing stored, old and unusable codes refused"
# Made by src/lib/meshCrypto.ts from fixed input (tests/join-v3-timesync.test.ts): opening it far enough to say
# "expired" proves that browser and router use the same algorithm.
JOIN_VECTOR='FM5.eyJzYWx0IjoiMDAxMTIyMzM0NDU1NjY3Nzg4OTlhYWJiY2NkZGVlZmYiLCJjdCI6InV3WW92eTNiR1JlYzBZdU95aFRuZVBtQjZCcFRHS1NwV3FhTU8rTXBrdGdsT0lDTjRzQ1hsd1RtWjlqNUdwK0llMGp3MHhTdEgrdHFBd1AzeTZ6bS9nbnUxVzh4clAyWGNkb0M2am84NnFFdTFZS01pTzZXeUJqOTdnMy9ZWjJEZDZDaDB0MEwvMzFvM2M2RmVCU3JocVV4cmpuUWdoTUJvMmJxZDZINDZaNEZjemVWaGtmZ0NCYVVKY1U0MGJNYmhtN2x0TlBGclViZWdWbXJmcmtmZDVoVGVwZ2sxWklCcGNKNGoyalpndm1CamIxaVAxQTh2dE9SS3NtbHEzL20zU0RzajZaUU5Gb2xZeU1VZmsvTjk0YXhzUnMya3Z1NDVXRlM3OWhqTmhSUjJnMERtQU0zL3J6YWEyQ0RBbi8yaFpuTlZ5RCt6a1YzUVVYdTcwKzZobUlReVJPdzFoYk04d1hEK1kxcXBOcFdIZUFiVEQ1QTRBNk5HanNrVUsvdWlhb05UL1Y2bGllNzBQMU03ODh4ZkNuRFZ0OTFDcXdwMUZBdkx4YjBNSFlmN3gwaWtnK2I0RFpQTnIrdGNYTURYUWJtSTRwdm0zd1F6WGdmRVJyT1A2SDNvV0hwUFd6L3hoN09MdzU1eEFBZXR4bWtTSWM0RWdobzgzcTNjVC9yK1JhVEU2eWRqNzZHeWcrMkZRVVU2a0F2MmpzeGd3VTBjQUhNdGEySDcyNWNBTDgvQ3hIV0NPWUUvdXpsVHIxZWRqVlMrbmpVQ2lCR3hUZm9QOHdsQks5ME9hOXgvei8yTE56MDZuMmFCYVk1TWRLMWtHTUM1MzdRaUIxUWE5Nm9OUXdTNGZCNG4rd1Z6ankvOTVkZ3k1THh6T3pCb3R1TzZwK2giLCJ0YWciOiJjZmNkNTRlZjk5Nzk0ZGE2YTk4OTI1NTUzODc2MmU1NjEwYjI0ZTQ2OWY1NDJiMGQ2ODlmZDU4Njc2NDcwMmM1In0='
x "touch /etc/config/wireless; uci set wireless.radio0=wifi-device; uci set wireless.radio0.band=5g
   uci set wireless.t=wifi-iface; uci set wireless.t.device=radio0; uci set wireless.t.network=lan; uci set wireless.t.mode=ap
   uci set wireless.t.ssid=PairTest; uci set wireless.t.encryption=sae-mixed; uci set wireless.t.key=pair-test-key; uci commit wireless
   uci set flux.mesh=mesh; uci set flux.mesh.role=standalone; uci commit flux"
field() { printf '%s' "$1" | jq get "$2" | tr -d '"'; }
newcode() { x "ubus call flux.mesh new_join_code"; }
preview() { x "ubus call flux.mesh preview_join '{\"code\":\"$1\",\"key\":\"$2\"}'"; }
says() { case "$(field "$2" message)" in *"$3"*) pass "$1" ;; *) bad "$1: $2" ;; esac; }
out=$(newcode); [ "$(field "$out" ok)" = false ] && pass "only a Gateway makes join codes" || bad "new_join_code on a standalone router: $out"
x "uci set flux.mesh.role=controller; uci commit flux"
out=$(newcode); code=$(field "$out" code); key=$(field "$out" key); key2=$(field "$(newcode)" key)
printf '%s' "$key" | grep -qE '^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){4}$' && pass "a 20-character key comes with the code" || bad "key format: '$key' ($out)"
[ -n "$key2" ] && [ "$key" != "$key2" ] && pass "every code gets a new key" || bad "same key twice"
if x "ubus call flux.mesh status; cat /etc/config/flux /etc/umdns/flux.json; find /tmp /etc/flux -type f -exec cat {} +" | grep -qF -e "$key" -e "$code"; then bad "the key or code is stored or in status"; else pass "neither key nor code is stored or shown by status"; fi
out=$(preview "$code" "$key"); [ "$(field "$out" ok)" = 1 ] && [ "$(field "$out" ssid_names | tr -d ' ')" = '[PairTest]' ] && pass "the code opens with its key" || bad "preview: $out"
[ "$(field "$(preview "$code" "$(printf '%s' "$key" | tr 'A-Z' 'a-z' | tr -d '-')")" ok)" = 1 ] && pass "the key may be typed in lower case without dashes" || bad "lower case key refused"
says "another key does not open it" "$(preview "$code" "$key2")" "Wrong"
says "a PIN is not accepted as key" "$(preview "$code" 48291037)" "20-character"
says "a code made by the browser code opens here (and is expired)" "$(preview "$JOIN_VECTOR" K7QM-2XPA-9RTD-4WNB-HC3E)" "expired"
for old in FM3.abc FM3P.abc FM4P.abc; do says "${old%.*} codes are refused" "$(preview "$old" "$key")" "older Flux"; done
tz0=$(x "uci -q get system.@system[0].zonename")
x "uci set system.@system[0].zonename='UTC;id'; uci commit system"
out=$(newcode); says "a value that must not reach UCI is refused" "$(preview "$(field "$out" code)" "$(field "$out" key)")" "cannot use"
x "uci set system.@system[0].zonename='${tz0:-UTC}'; uci commit system; uci set flux.mesh.role=standalone; uci commit flux"
out=$(x "ubus -t 60 call flux.mesh join '{\"code\":\"$code\",\"key\":\"$key\",\"monitor\":true,\"ntp_sync\":false,\"country_sync\":false}'")
[ "$(field "$out" ok)" = true ] && [ "$(x "uci -q get flux.mesh.role; uci -q get flux.mesh.mode" | tr '\n' ' ')" = "agent monitor " ] &&
  x "uci -q get flux.mesh.join_id" | grep -qE '^[0-9a-f]{16}$' && pass "joining with code and key works" || bad "join: $out"
x "ubus call flux.mesh leave '{}' >/dev/null"

echo "--- mesh leave: restored settings must give a working LAN, or the router goes back by itself"
# A veth pair is the LAN cable (the container has no eth0 of its own).
x "[ -e /sys/class/net/eth0 ] || ip link add eth0 type veth peer name eth0p; ip link set eth0p up; /etc/init.d/network reload; sleep 6"
lan_addr() { x "ubus call network.interface.lan status" | jq get ipv4-address | sed -n 's/.*"address": "\([0-9.]*\)".*/\1/p'; }
if [ -z "$(lan_addr)" ]; then bad "the container has no working LAN; the restore checks need one"; else
  # Adopted AP with a backup whose LAN is changed by the uci commands in $1.
  adopted_with_backup() {
    x "rm -rf /etc/flux/restore-guard /etc/flux/restore-failed /etc/flux/pre-adopt; mkdir -p /etc/flux/pre-adopt
       uci set flux.mesh=mesh; uci set flux.mesh.role=agent; uci set flux.mesh.mode=adopt; uci set flux.mesh.gateway_ip=192.168.1.254; uci commit flux
       for c in network dhcp firewall wireless system; do [ -f /etc/config/\$c ] && cp /etc/config/\$c /etc/flux/pre-adopt/; done
       cd /etc/flux/pre-adopt && $1"
  }
  sums() { x "cd /etc/config && md5sum network dhcp firewall system | md5sum"; }
  gone() { i=0; while [ $i -lt "$1" ]; do [ "$(x "ls -d /etc/flux/restore-guard 2>/dev/null")" ] || return 0; sleep 3; i=$((i + 3)); done; return 1; }

  ip0=$(lan_addr); was=$(sums)
  adopted_with_backup "echo \"config interface 'lan\" > network"
  out=$(x "ubus call flux.mesh leave '{\"restore_snapshot\":true}'")
  [ "$(printf %s "$out" | jq get restored)" = false ] && [ "$(sums)" = "$was" ] && pass "a damaged backup is not restored: $(printf %s "$out" | jq get note)" || bad "damaged backup: $out"

  adopted_with_backup "uci -c /etc/flux/pre-adopt set network.lan.proto=dhcp && uci -c /etc/flux/pre-adopt delete network.lan.ipaddr && uci -c /etc/flux/pre-adopt commit network"
  was=$(sums)
  out=$(x "ubus call flux.mesh leave '{\"restore_snapshot\":true}'")
  [ "$(printf %s "$out" | jq get restored)" = true ] && [ "$(sums)" != "$was" ] && pass "leave restored the old settings" || bad "leave with restore: $out"
  sleep 20
  [ -z "$(lan_addr)" ] && pass "those settings leave the router without a LAN address" || bad "the broken settings still gave a LAN: $(lan_addr)"
  if gone 200; then
    [ "$(sums)" = "$was" ] && [ "$(lan_addr)" = "$ip0" ] && pass "no LAN: the router went back to $ip0 by itself" || bad "after going back: LAN '$(lan_addr)', configs $(sums) vs $was"
    [ "$(x "uci -q get flux.mesh.role")" = agent ] && [ "$(x "ls /etc/flux/pre-adopt/network")" ] && pass "its mesh role and backup are back too" || bad "mesh role or backup missing after going back"
    [ "$(x "ubus -t 60 call flux.mesh check_gateway" | jq get restore_failed)" = true ] && pass "the UI is told about it" || bad "check_gateway does not report it"
  else bad "the guard did not finish within 200 s"; fi

  adopted_with_backup "uci -c /etc/flux/pre-adopt set network.lan.ipaddr=192.168.1.50/24 && uci -c /etc/flux/pre-adopt commit network"
  x "ubus call flux.mesh leave '{\"restore_snapshot\":true}' >/dev/null"
  if gone 100; then
    [ "$(lan_addr)" = 192.168.1.50 ] && [ "$(x "uci -q get flux.mesh.role")" = standalone ] && [ -z "$(x "ls -d /etc/flux/restore-failed /etc/flux/pre-adopt 2>/dev/null")" ] && pass "working old settings stay" || bad "good restore: LAN '$(lan_addr)'"
  else bad "the guard did not finish within 100 s"; fi
  x "uci set network.lan.ipaddr=$ip0/24; uci commit network; /etc/init.d/network reload"
fi

echo "--- rpcd keeps answering while a helper call runs"
x "(ubus -t 60 call flux.mesh nodes '{\"refresh\":true}' >/dev/null 2>&1 &) ; true"
t0=$(now_ms)
x "ubus call system board" | grep -q '"release"' && dt=$(($(now_ms) - t0)) && [ "$dt" -lt 3000 ] && pass "system.board answered in ${dt} ms during mesh.nodes refresh" || bad "rpcd stalled during a helper call"

echo "=== plugin checks: $([ $fail = 0 ] && echo PASSED || echo FAILED) ($known known defects listed as KNOWN) ==="
exit $fail
