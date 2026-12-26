#!/bin/sh
# usage: scripts/acl-probe.sh <running-openwrt-container>
# Probes the rpcd ACL in openwrt/files/usr/share/rpcd/acl.d/flux.json against a real
# OpenWrt 25.12+ rootfs (docker run -d --privileged -e CMD_ENV=/sbin/init ghcr.io/openwrt/rootfs:x86_64-25.12.7).
# Installs the ACL + two test logins (ut=admin, ro=readonly), then calls ubus with the session id,
# which is exactly how rpcd enforces file/uci grants. Expects every UI command to be allowed and
# every escape attempt to be denied.
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
C=$1; fail=0
docker cp "$REPO_ROOT/openwrt/files/usr/share/rpcd/acl.d/flux.json" "$C:/usr/share/rpcd/acl.d/flux.json"
docker exec $C mkdir -p /usr/libexec/flux
docker cp "$REPO_ROOT/openwrt/files/usr/libexec/flux/run" "$C:/usr/libexec/flux/run"
docker exec $C sh -c '
uci -q delete rpcd.ut; uci -q delete rpcd.ro
uci set rpcd.ut=login; uci set rpcd.ut.username=ut; uci set rpcd.ut.password="\$p\$root"; uci add_list rpcd.ut.read=flux; uci add_list rpcd.ut.write=flux
uci set rpcd.ro=login; uci set rpcd.ro.username=ro; uci set rpcd.ro.password="\$p\$root"; uci add_list rpcd.ro.read=flux-readonly; uci add_list rpcd.ro.write=flux-readonly
uci commit rpcd; /etc/init.d/rpcd restart; sleep 1
mkdir -p /etc/crontabs /etc/openvpn; echo "# flux acl test" > /etc/crontabs/root' >/dev/null
rpc() { # rpc <sid> <obj> <method> <json-params>  -> runs inside the container; rpcd enforces the file ACL from ubus_rpc_session
  p=$(printf %s "$4" | sed "s/^{/{\"ubus_rpc_session\":\"$1\",/")
  docker exec $C ubus call "$2" "$3" "$p" 2>&1
}
login() { docker exec $C ubus call session login "{\"username\":\"$1\",\"password\":\"\"}" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["ubus_rpc_session"])'; }
reason() { # normalise the ubus CLI's failure wording across versions
  r=$(printf %s "$1" | grep -o "Command failed: .*" | head -1); r=${r#Command failed: }
  case "$r" in *"("*")") r=${r##*(}; r=${r%)};; esac; printf %s "$r"
}
expect() { # expect <ALLOW|DENY> <label> <sid> <obj> <method> <params>
  out=$(rpc "$3" "$4" "$5" "$6"); r=$(reason "$out")
  case "$1:$r" in
    "ALLOW:"|"ALLOW:Not found"|"ALLOW:Unknown error") echo "  PASS  $1  $2 ${r:+($r)}";;
    "DENY:Access denied"|"DENY:Permission denied") echo "  PASS  $1  $2";;
    *) echo "  FAIL  $1  $2 -> ${r:-exit 0: $(printf %s "$out" | tr -d '\n' | cut -c1-120)}"; fail=1;;
  esac
}
has() { docker exec $C sh -c "command -v $1 >/dev/null 2>&1"; }
# ubus-level object/method gate (what uhttpd-mod-ubus enforces before forwarding)
expect_ubus() { # expect_ubus <ALLOW|DENY> <sid> <obj> <method>
  r=$(docker exec $C ubus call session access "{\"ubus_rpc_session\":\"$2\",\"scope\":\"ubus\",\"object\":\"$3\",\"function\":\"$4\"}" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["access"])')
  case "$1:$r" in ALLOW:True|DENY:False) echo "  PASS  $1  ubus-gate $3.$4";; *) echo "  FAIL  $1  ubus-gate $3.$4 = $r"; fail=1;; esac
}
SID=$(login ut); RO=$(login ro); echo "admin sid=$SID  readonly sid=$RO"
echo "[admin: things the UI does]"
expect ALLOW "exec /etc/init.d/cron restart"            $SID file exec '{"command":"/etc/init.d/cron","params":["restart"]}'
expect ALLOW "exec /etc/init.d/samba4 reload (absent -> NOT_FOUND ok)" $SID file exec '{"command":"/etc/init.d/samba4","params":["reload"]}'
expect ALLOW "uci revert (discard a failed save)"       $SID uci revert '{"config":"system"}'
expect ALLOW "read /etc/apk/repositories"     $SID file read '{"path":"/etc/apk/repositories"}'
expect ALLOW "read /etc/apk/repositories.d/flux.list" $SID file read '{"path":"/etc/apk/repositories.d/flux.list"}'
has apk  && expect ALLOW "exec apk list-upgradable (self-update)" $SID file exec '{"command":"apk","params":["list","--upgradable"]}'
expect ALLOW "exec bare sysupgrade -b (PATH lookup)"     $SID file exec '{"command":"sysupgrade","params":["-b","/tmp/flux-backup.tar.gz"]}'
expect ALLOW "exec rm -f backup"                         $SID file exec '{"command":"rm","params":["-f","/tmp/flux-backup.tar.gz"]}'
expect ALLOW "exec ping through the helper"              $SID file exec '{"command":"/usr/libexec/flux/run","params":["ping","-c","3","-w","5","127.0.0.1"]}'
expect ALLOW "exec etherwake through the helper"         $SID file exec '{"command":"/usr/libexec/flux/run","params":["etherwake","-i","br-lan","00:11:22:33:44:55"]}'
expect ALLOW "file stat /bin/ping (symlink->busybox)"    $SID file stat '{"path":"/bin/ping"}'
expect ALLOW "file stat /bin/busybox"                    $SID file stat '{"path":"/bin/busybox"}'
expect ALLOW "file stat /www/cgi-bin/luci (absent ok)"   $SID file stat '{"path":"/www/cgi-bin/luci"}'
expect DENY  "file stat /bin/sh (not in ACL)"            $SID file stat '{"path":"/bin/sh"}'
expect ALLOW "read /etc/crontabs/root"                   $SID file read '{"path":"/etc/crontabs/root"}'
expect ALLOW "read /proc/mounts"                         $SID file read '{"path":"/proc/mounts"}'
expect ALLOW "read /proc/stat"                           $SID file read '{"path":"/proc/stat"}'
expect ALLOW "write /etc/crontabs/root"                  $SID file write '{"path":"/etc/crontabs/root","data":"# flux test\n","mode":384}'
expect ALLOW "write /etc/openvpn/x.ovpn"                 $SID file write '{"path":"/etc/openvpn/x.ovpn","data":"client\n","mode":384}'
expect ALLOW "uci get dhcp"                              $SID uci get '{"config":"dhcp"}'
expect ALLOW "uci get network"                           $SID uci get '{"config":"network"}'
expect DENY  "uci get rpcd (login hashes; not in Flux list)" $SID uci get '{"config":"rpcd"}'
expect DENY  "uci set rpcd (no ACL self-escalation)"     $SID uci set '{"config":"rpcd","section":"ut","values":{"read":"*"}}'
expect DENY  "uci get luci (LuCI config untouched)"      $SID uci get '{"config":"luci"}'
expect ALLOW "file stat libustream (HTTPS precheck)"     $SID file stat '{"path":"/lib/libustream-ssl.so"}'
expect ALLOW "luci getLEDs"                                $SID luci getLEDs '{}'
echo "[admin: things an attacker would try]"
expect DENY  "exec /bin/sh -c id"                        $SID file exec '{"command":"/bin/sh","params":["-c","id"]}'
expect DENY  "exec sh via PATH"                          $SID file exec '{"command":"sh","params":["-c","id"]}'
expect DENY  "exec /etc/init.d/cron stop (not granted)"       $SID file exec '{"command":"/etc/init.d/cron","params":["stop"]}'
expect DENY  "exec /etc/init.d/dropbear stop"            $SID file exec '{"command":"/etc/init.d/dropbear","params":["stop"]}'
expect DENY  "exec /sbin/sysupgrade -n /tmp/evil.bin"    $SID file exec '{"command":"sysupgrade","params":["-n","/tmp/evil.bin"]}'
expect DENY  "exec ping with flag-injection target"      $SID file exec '{"command":"ping","params":["-c","3","-w","5","-f"]}'
expect DENY  "exec ping directly"                        $SID file exec '{"command":"ping","params":["-c","3","-w","5","127.0.0.1"]}'
has apk  && expect DENY "exec apk add directly"          $SID file exec '{"command":"apk","params":["add","htop"]}'
has apk  && expect DENY "exec apk del of several packages" $SID file exec '{"command":"apk","params":["del","dnsmasq","dropbear"]}'
refused() { # refused <label> <params>: rpcd starts the helper, the helper refuses (exit 64)
  out=$(rpc "$SID" file exec "{\"command\":\"/usr/libexec/flux/run\",\"params\":$2}")
  case "$out" in *'"code": 64'*) echo "  PASS  REFUSE  $1";; *) echo "  FAIL  REFUSE  $1 -> $(printf %s "$out" | tr -d '\n' | cut -c1-120)"; fail=1;; esac
}
refused "helper: apk add with an extra option"  '["apk","add","htop","--allow-untrusted"]'
refused "helper: apk del of several packages"   '["apk","del","dnsmasq","dropbear"]'
refused "helper: ping flood"                    '["ping","-c","3","-w","5","-f"]'
refused "helper: etherwake with an extra option" '["etherwake","-i","br-lan","00:11:22:33:44:55","-D"]'
refused "helper: tailscale set --ssh"           '["tailscale","set","--accept-routes","--ssh"]'
refused "helper: any other program"             '["sh","-c","id"]'
has apk  && expect DENY "exec apk add --upgrade of another package" $SID file exec '{"command":"apk","params":["add","--upgrade","dropbear"]}'
has apk  && expect DENY "exec apk add --allow-untrusted"          $SID file exec '{"command":"apk","params":["add","--allow-untrusted","--upgrade","flux"]}'
has apk  && expect ALLOW "exec apk list --installed"      $SID file exec '{"command":"apk","params":["list","--installed"]}'
expect DENY  "exec /etc/init.d/../../bin/sh traversal"   $SID file exec '{"command":"/etc/init.d/../../bin/sh","params":["-c","id"]}'
expect DENY  "read /etc/shadow"                          $SID file read '{"path":"/etc/shadow"}'
expect DENY  "read /etc/config/wireless via file"        $SID file read '{"path":"/etc/config/wireless"}'
expect DENY  "read traversal /etc/crontabs/../shadow"    $SID file read '{"path":"/etc/crontabs/../shadow"}'
expect DENY  "write /etc/passwd"                         $SID file write '{"path":"/etc/passwd","data":"x"}'
expect DENY  "write /etc/openvpn/../rc.local"            $SID file write '{"path":"/etc/openvpn/../rc.local","data":"x"}'
expect DENY  "write /etc/openvpn/x.sh (not .ovpn)"       $SID file write '{"path":"/etc/openvpn/x.sh","data":"x"}'
expect DENY  "file list /"                               $SID file list '{"path":"/"}'
expect DENY  "file remove /etc/rc.local (outside grants)" $SID file remove '{"path":"/etc/rc.local"}'
echo "[cgi-io scopes]"
for q in '"cgi-io","upload","write"' '"cgi-io","download","read"' '"file","/tmp/firmware.bin","write"' '"file","/tmp/flux-backup.tar.gz","read"'; do
  set -- $(echo $q | tr -d '"' | tr ',' ' ')
  r=$(docker exec $C ubus call session access "{\"ubus_rpc_session\":\"$SID\",\"scope\":\"$1\",\"object\":\"$2\",\"function\":\"$3\"}" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["access"])')
  [ "$r" = True ] && echo "  PASS  access $1 $2 $3 = $r" || { echo "  FAIL  access $1 $2 $3 = $r"; fail=1; }
done
echo "[ubus-level gates]"
expect_ubus ALLOW $SID hostapd.phy0-ap0 get_clients; expect_ubus ALLOW $RO hostapd.wlan1 get_clients; expect_ubus ALLOW $SID flux.clients get; expect_ubus ALLOW $RO flux.clients get; expect_ubus ALLOW $SID hostapd.phy0-ap0 del_client; expect_ubus DENY $RO hostapd.phy0-ap0 del_client; expect_ubus ALLOW $SID file exec; expect_ubus ALLOW $SID rpc-sys upgrade_start; expect_ubus DENY $SID rpc-sys factory; expect_ubus ALLOW $SID file list; expect_ubus DENY $SID file remove
expect_ubus DENY $RO file exec; expect_ubus DENY $RO uci set; expect_ubus ALLOW $RO log read
echo "[readonly]"
expect ALLOW "ro: system board"                          $RO system board '{}'
expect ALLOW "ro: uci get system"                        $RO uci get '{"config":"system"}'
expect ALLOW "ro: luci getLEDs"                            $RO luci getLEDs '{}'
expect DENY  "ro: uci get wireless (Wi-Fi keys)"         $RO uci get '{"config":"wireless"}'
expect DENY  "ro: uci get network (PPPoE/WG keys)"       $RO uci get '{"config":"network"}'
expect DENY  "ro: file exec"                             $RO file exec '{"command":"/etc/init.d/cron","params":["restart"]}'
expect DENY  "ro: file read crontab"                     $RO file read '{"path":"/etc/crontabs/root"}'
expect DENY  "ro: uci set"                               $RO uci set '{"config":"system","section":"@system[0]","values":{"hostname":"x"}}'
docker exec $C rm -f /etc/openvpn/x.ovpn
[ $fail = 0 ] && echo "=== ALL ACL CHECKS PASSED on $C ===" || { echo "=== FAILURES on $C ==="; exit 1; }
