#!/bin/sh
# usage: scripts/test/alerts-checks.sh <sender-container> <echo-container>
# Alerts (U-TD6a) on a real 25.12 rootfs, two throw-away containers on their own podman/docker
# network (as for adopt-checks.sh). The echo container's uhttpd serves a CGI that records each
# request, standing in for ntfy and the Telegram API (no internet traffic). Checks:
# set_secret validates before writing and stores 0600; get never returns the topic or tokens;
# test reports not_configured; ntfy + Telegram deliver with the token in the header/body only, and
# the token never appears on any process command line; an ntfy token over plain HTTP is refused;
# nothing is sent while alerts are off; a channel that is switched off gets nothing; rate limit and quiet hours; a WAN-down alert that cannot be sent is delivered with the next WAN-up;
# check_mesh alerts once on the online→offline transition (peers cache keyed by IP) and once on return.
# Never run it against a real router or a container sharing the host's network namespace.
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
S=${1:?sender container}
E=${2:?echo container}
fail=0
ok() { echo "  PASS  $1"; }
bad() { echo "  FAIL  $1"; fail=1; }
xs() { docker exec -i "$S" sh -c "$1"; }
xe() { docker exec -i "$E" sh -c "$1"; }

for c in "$S" "$E"; do
	[ "$(docker exec "$c" readlink /proc/1/ns/net)" != "$(readlink /proc/1/ns/net 2>/dev/null)" ] || { echo "refusing: $c shares the host network namespace"; exit 1; }
done
EIP=$(xe "ip -4 -o addr show dev eth0 | sed -n 's#.* inet \([0-9.]*\)/.*#\1#p'")
[ -n "$EIP" ] || { echo "no echo IP"; exit 1; }

# Echo CGI: appends "method path auth body" per request; sleeps so argv can be sampled meanwhile.
xe 'mkdir -p /www/cgi-bin; rm -f /tmp/echo.log; cat > /www/cgi-bin/rec <<"EOF"
#!/bin/sh
b=$(cat)
printf "%s %s auth=[%s] body=[%s]\n" "$REQUEST_METHOD" "$PATH_INFO" "$HTTP_AUTHORIZATION" "$b" >> /tmp/echo.log
[ -f /tmp/echo.slow ] && sleep 3
[ -f /tmp/echo.fail ] && { printf "Status: 500 Oops\r\n\r\n"; exit 0; }
printf "Status: 200 OK\r\nContent-Type: application/json\r\n\r\n{\"ok\":true}"
EOF
chmod +x /www/cgi-bin/rec; rm -f /tmp/echo.slow /tmp/echo.fail; /etc/init.d/uhttpd restart >/dev/null 2>&1; sleep 1'

docker cp "$HERE/../../openwrt/files/usr/libexec/flux/notify" "$S:/usr/libexec/flux-notify"
docker cp "$HERE/../../openwrt/files/usr/libexec/rpcd/flux.alerts" "$S:/tmp/flux.alerts"
xs 'chmod +x /usr/libexec/flux-notify /tmp/flux.alerts; rm -rf /tmp/al; mkdir -p /tmp/al
    touch /etc/config/flux; uci -q delete flux.alerts; uci set flux.alerts=alerts; uci set flux.alerts.enabled=1
    uci set flux.alerts.ev_wan=1; uci set flux.alerts.ev_mesh_offline=1; uci commit flux'
ENV="FLUX_ALERTS_SECRET=/tmp/al/secret FLUX_ALERTS_RL_DIR=/tmp/al/rl FLUX_ALERTS_NOTIFY=/usr/libexec/flux-notify FLUX_ALERTS_MESH_STATE=/tmp/al/mesh.json FLUX_ALERTS_TG_API=http://$EIP/cgi-bin/rec"
rpc() { xs "export $ENV; echo '$2' | /tmp/flux.alerts call $1"; }
notify() { xs "export $ENV; /usr/libexec/flux-notify $1 '$2'"; }
log() { xe 'cat /tmp/echo.log 2>/dev/null'; }
TOKEN='123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ'

echo "--- secrets"
r=$(rpc test '{}'); case "$r" in *not_configured*) ok "test without a channel: not_configured" ;; *) bad "test unconfigured: $r" ;; esac
r=$(rpc set_secret '{"ntfy_url":"http://evil host","ntfy_topic":"t"}'); case "$r" in *invalid_ntfy_url*) ok "bad ntfy URL refused" ;; *) bad "bad url: $r" ;; esac
[ "$(xs 'ls /tmp/al/secret 2>/dev/null')" = "" ] && ok "nothing written after a refused call" || bad "secret written after refusal"
r=$(rpc set_secret '{"ntfy_url":"http://x.example","ntfy_topic":"t","ntfy_token":"tk_abc"}'); case "$r" in *ntfy_token_needs_https*) ok "ntfy token over plain HTTP refused" ;; *) bad "http token: $r" ;; esac
r=$(rpc set_secret "{\"ntfy_url\":\"http://$EIP/\",\"ntfy_topic\":\"cgi-bin/rec\"}"); case "$r" in *invalid_ntfy_topic*) ok "topic with a slash refused" ;; *) bad "topic: $r" ;; esac
xe 'ln -sf /www/cgi-bin/rec /www/cgi-bin/alerts' # ntfy server http://EIP/cgi-bin (a path) + topic "alerts"
r=$(rpc set_secret "{\"ntfy_url\":\"http://$EIP/cgi-bin\",\"ntfy_topic\":\"alerts\",\"tg_token\":\"$TOKEN\",\"tg_chat_id\":\"-100123\"}")
case "$r" in *'"ok": true'*) ok "set_secret accepted" ;; *) bad "set_secret: $r" ;; esac
perm=$(xs 'ls -l /tmp/al/secret | cut -c1-10'); [ "$perm" = "-rw-------" ] && ok "secret file is 0600" || bad "secret perms $perm"
g=$(rpc get '{}'); case "$g" in *alerts*|*"$TOKEN"*|*-100123*) bad "get leaks topic/token/chat: $g" ;; *tg_configured*true*) ok "get reports state only" ;; *) bad "get: $g" ;; esac

echo "--- delivery"
xe 'rm -f /tmp/echo.log; touch /tmp/echo.slow'
xs "export $ENV; /usr/libexec/flux-notify test 'hello from test' > /tmp/al/out & sleep 1; cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\0' ' ' > /tmp/al/ps; wait"
xe 'rm -f /tmp/echo.slow'
if xs "grep -q '$TOKEN\|-100123' /tmp/al/ps"; then bad "token visible in a process command line"; else ok "no secret on any command line during send"; fi
out=$(xs 'cat /tmp/al/out'); case "$out" in *'"ntfy": "ok"'*'"telegram": "ok"'*) ok "both channels report ok" ;; *) bad "notify out: $out" ;; esac
l=$(log)
echo "$l" | grep -q '^POST  auth=\[\] body=\[hello from test\]' && ok "ntfy body delivered" || bad "ntfy log: $l"
echo "$l" | grep -q "^POST /bot$TOKEN/sendMessage .*\"chat_id\": *\"-100123\".*hello from test" && ok "telegram JSON delivered" || bad "tg log: $l"

echo "--- channel switches"
xe 'rm -f /tmp/echo.log'
xs 'uci set flux.alerts.ntfy_enabled=0; uci commit flux'
r=$(rpc test '{}'); case "$r" in *'"ok": true'*'"ntfy": "off"'*'"telegram": "ok"'*) ok "ntfy off: only Telegram reports ok" ;; *) bad "ntfy off: $r" ;; esac
notify mesh_online 'switch one' >/dev/null
[ "$(log | grep -c '^POST /bot')" = 2 ] && [ "$(log | grep -c '^POST ')" = 2 ] && ok "ntfy off: nothing sent to ntfy" || bad "ntfy off log: $(log)"
xe 'rm -f /tmp/echo.log'; xs 'uci set flux.alerts.ntfy_enabled=1; uci set flux.alerts.tg_enabled=0; uci commit flux; rm -rf /tmp/al/rl'
notify mesh_online 'switch two' >/dev/null
[ "$(log | grep -c '^POST ')" = 1 ] && ! log | grep -q '/bot' && ok "Telegram off: only ntfy gets the alert" || bad "tg off log: $(log)"
xe 'rm -f /tmp/echo.log'; xs 'uci set flux.alerts.ntfy_enabled=0; uci commit flux; rm -rf /tmp/al/rl'
r=$(rpc test '{}'); case "$r" in *not_configured*) ok "both off: test says so" ;; *) bad "both off: $r" ;; esac
notify wan_down 'nobody' >/dev/null
[ -z "$(log)" ] && xs '[ ! -f /tmp/al/rl/wan_down.pending ]' && ok "both off: nothing sent or kept" || bad "both off sent or kept: $(log)"
xs 'uci delete flux.alerts.ntfy_enabled; uci delete flux.alerts.tg_enabled; uci commit flux; rm -rf /tmp/al/rl'

echo "--- main switch off (both channels set up and on)"
xe 'rm -f /tmp/echo.log'
for v in 0 ''; do # '' = option missing
	xs "uci -q delete flux.alerts.enabled; [ -z '$v' ] || uci set flux.alerts.enabled=$v; uci set flux.alerts.ev_new_device=1; uci commit flux; rm -rf /tmp/al/rl"
	for ev in wan_down wan_up new_device mesh_offline mesh_online; do notify $ev "main off" >/dev/null; done
done
[ -z "$(log)" ] && xs '[ ! -f /tmp/al/rl/wan_down.pending ]' && ok "no event is sent or kept" || bad "sent while off: $(log)"
xs 'uci set flux.alerts.enabled=1; uci delete flux.alerts.ev_new_device; uci commit flux; rm -rf /tmp/al/rl'

echo "--- gating"
xe 'rm -f /tmp/echo.log'
notify wan_up 'up one' >/dev/null; notify wan_up 'up two' >/dev/null
n=$(log | grep -c 'up one\|up two'); [ "$n" = 2 ] && ok "rate limit: second wan_up suppressed (1 per channel)" || bad "rate limit sent $n"
xs 'h=$(date +%H); uci set flux.alerts.quiet_from=$(printf "%02d:00" $h); uci set flux.alerts.quiet_to=$(printf "%02d:59" $h); [ "$h" = 23 ] && uci set flux.alerts.quiet_to=23:59; uci commit flux'
xe 'rm -f /tmp/echo.log'; notify new_device 'quiet test' >/dev/null
xs 'uci set flux.alerts.ev_new_device=1; uci commit flux'; notify new_device 'quiet test' >/dev/null
[ -z "$(log)" ] && ok "quiet hours suppress alerts" || bad "sent in quiet hours"
xs 'uci delete flux.alerts.quiet_from; uci delete flux.alerts.quiet_to; uci commit flux; rm -rf /tmp/al/rl'

echo "--- WAN down while offline"
xe 'touch /tmp/echo.fail; rm -f /tmp/echo.log'
notify wan_down 'Internet (wan) is down' >/dev/null && bad "wan_down reported sent" || ok "wan_down send failed (link down)"
xs '[ -f /tmp/al/rl/wan_down.pending ]' && ok "failed wan_down kept for later" || bad "no pending"
xs '[ ! -f /tmp/al/rl/wan_down ]' && ok "rate stamp not written for a failed send" || bad "stamp written on failure"
xe 'rm -f /tmp/echo.fail /tmp/echo.log'
notify wan_up 'Internet (wan) is up' >/dev/null
log | grep -q 'is down (since [0-9][0-9]:[0-9][0-9]).*is up' && ok "wan_up carries the missed wan_down" || bad "wan_up log: $(log)"
xs '[ ! -f /tmp/al/rl/wan_down.pending ]' && ok "pending cleared after delivery" || bad "pending left"

echo "--- mesh offline"
xs "mkdir -p /etc/flux; printf '{ \"$EIP\": { \"ip\": \"$EIP\", \"name\": \"Hall AP\", \"role\": \"agent\" }, \"10.255.255.1\": { \"ip\": \"10.255.255.1\", \"name\": \"Gone AP\", \"role\": \"agent\" }, \"x\": { \"role\": \"controller\", \"self\": true } }' > /tmp/flux-mesh-peers.json; rm -rf /tmp/al/rl /tmp/al/mesh.json"
xe 'rm -f /tmp/echo.log'
r1=$(rpc check_mesh '{}'); r2=$(rpc check_mesh '{}'); r3=$(rpc check_mesh '{}')
case "$r1" in *'"offline": [ ]'*) ok "one missed check is not offline yet" ;; *) bad "first check: $r1" ;; esac
case "$r2" in *'Gone AP (10.255.255.1)'*) ok "second missed check alerts" ;; *) bad "second check: $r2" ;; esac
case "$r3" in *'"offline": [ ]'*) ok "no repeat alert while still offline" ;; *) bad "third check: $r3" ;; esac
n=$(log | grep -c 'Gone AP'); [ "$n" = 2 ] && ok "offline alert sent once (both channels)" || bad "offline alerts $n"
log | grep -q 'Hall AP' && bad "reachable AP alerted" || ok "reachable AP not alerted"
xs 'rm -f /tmp/flux-mesh-peers.json'

[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
