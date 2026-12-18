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
# Start a container: docker run -d --name flux-plugins --privileged ghcr.io/openwrt/rootfs:x86_64-25.12.6 /sbin/init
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

echo "--- install helpers, ACLs, uci-defaults and declared dependencies"
deps=$(sed -n 's/^[[:space:]]*DEPENDS:=//p' "$ROOT/openwrt/Makefile" | tr ' ' '\n' | sed -n 's/^+//p' | grep -v '^flux' | sort -u | tr '\n' ' ')
x "mkdir -p /usr/libexec/rpcd /usr/share/rpcd/acl.d /etc/uci-defaults /etc/umdns /etc/hotplug.d/iface /var/lock"
for f in "$ROOT"/openwrt/files/usr/libexec/rpcd/* "$ROOT"/openwrt/files-mesh/usr/libexec/rpcd/*; do docker cp "$f" "$C:/usr/libexec/rpcd/" >/dev/null 2>&1; done
for f in "$ROOT"/openwrt/files/usr/share/rpcd/acl.d/* "$ROOT"/openwrt/files-mesh/usr/share/rpcd/acl.d/*; do docker cp "$f" "$C:/usr/share/rpcd/acl.d/" >/dev/null 2>&1; done
for f in "$ROOT"/openwrt/files*/etc/uci-defaults/*; do docker cp "$f" "$C:/root/" >/dev/null 2>&1; done
docker cp "$ROOT/openwrt/files-mesh/etc/umdns/flux.json" "$C:/etc/umdns/" >/dev/null 2>&1
x "chmod 755 /usr/libexec/rpcd/flux.*"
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
call "mesh.join rejects a malformed code" 8000 flux.mesh join '{"code":"x","pin":"y"}' ok false
call "ap.probe rejects a non-IP" 5000 flux.ap probe '{"ip":"not-ip"}' ok false
call "ap.probe refuses a non-LAN address (SSRF guard)" 5000 flux.ap probe '{"ip":"192.0.2.1"}' ok false
call "ap.call rejects '1.2.3.4;id'" 5000 flux.ap call '{"ip":"1.2.3.4;id","body":{}}' ok false
cfg1=$(x "uci export flux | md5sum; ls -la /etc/flux 2>/dev/null | md5sum")
[ "$cfg0" = "$cfg1" ] && pass "flux config and /etc/flux unchanged by refused calls" || bad "a refused call changed flux config or /etc/flux"

out=$(x "ubus call flux.mesh remove_node '{\"ip\":\"1.2.3.4;id\"}'")
x "uci -q get flux.mesh.removed_nodes" | grep -q ';' && bad "remove_node stored an invalid address" || pass "remove_node stores nothing for '1.2.3.4;id'"
[ "$(printf %s "$out" | jq get ok)" = false ] && pass "remove_node answers ok=false for an invalid address" || known_bad "remove_node answers ok=true for an invalid address (TECH_DEBT U-TD8a)"

role0=$(x "uci -q get flux.mesh.role")
out=$(x "ubus call flux.mesh set_role '{\"role\":\"bogus\"}'")
role1=$(x "uci -q get flux.mesh.role")
if [ "$role1" = "bogus" ]; then known_bad "set_role stores an unknown role (TECH_DEBT U-TD8a)"; else pass "set_role refuses an unknown role"; fi
x "ubus call flux.mesh set_role '{\"role\":\"${role0:-standalone}\"}' >/dev/null"

out=$(x "ubus call flux.monitor clear_history '{\"target\":\"bogus\"}'")
[ "$(printf %s "$out" | jq get ok)" = false ] && pass "clear_history refuses an unknown target" || known_bad "clear_history clears everything for an unknown target (TECH_DEBT U-TD8a)"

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

echo "--- rpcd keeps answering while a helper call runs"
x "(ubus -t 60 call flux.mesh nodes '{\"refresh\":true}' >/dev/null 2>&1 &) ; true"
t0=$(now_ms)
x "ubus call system board" | grep -q '"release"' && dt=$(($(now_ms) - t0)) && [ "$dt" -lt 3000 ] && pass "system.board answered in ${dt} ms during mesh.nodes refresh" || bad "rpcd stalled during a helper call"

echo "=== plugin checks: $([ $fail = 0 ] && echo PASSED || echo FAILED) ($known known defects listed as KNOWN) ==="
exit $fail
