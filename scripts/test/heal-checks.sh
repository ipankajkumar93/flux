#!/bin/sh
# usage: scripts/test/heal-checks.sh <throw-away-openwrt-container-with-internet>
# Post-upgrade heal (U-TD7c2) on a real 25.12 rootfs, simulating sysupgrade's hook call and the first
# boot of a new image. Needs internet in the container (apk feeds), nothing else. Checks:
# - the hook lists installed packages with apk 3 (`apk query ... '*'`), writes the stash and the
#   one-shot trigger, and adds the trigger to the kept files; it does nothing for `sysupgrade -b`;
# - first boot without Flux in the image: the stash is unpacked; with Flux: the image's files win;
# - heal reinstalls a missing package unpinned, keeps a pinned Flux entry that the feed lacks as
#   missing (report "partial"), keeps the manifest for a retry, and a second run while the first one
#   holds the lock does nothing; when all is installed the manifest goes away.
# Never run it against a real router.
set -u
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
C=${1:?container}
fail=0
ok() { echo "  PASS  $1"; }
bad() { echo "  FAIL  $1"; fail=1; }
x() { docker exec -i "$C" sh -c "$1"; }
[ "$(docker exec "$C" readlink /proc/1/ns/net)" != "$(readlink /proc/1/ns/net 2>/dev/null)" ] || { echo "refusing: container shares the host network namespace"; exit 1; }
F="$HERE/../../openwrt/files"

x 'rm -rf /etc/flux /www/flux /usr/libexec/flux /usr/share/flux /etc/uci-defaults/95-flux-heal /var/lock/flux-heal.lock; apk del umdns >/dev/null 2>&1; mkdir -p /usr/libexec/flux /usr/share/flux /lib/upgrade /www/flux'
docker cp "$F/lib/upgrade/flux.sh" "$C:/lib/upgrade/flux.sh"
docker cp "$F/usr/share/flux/heal-trigger" "$C:/usr/share/flux/heal-trigger"
docker cp "$F/usr/libexec/flux/heal" "$C:/usr/libexec/flux/heal"
x 'chmod +x /usr/share/flux/heal-trigger /usr/libexec/flux/heal; echo "<p>flux v-old</p>" > /www/flux/index.html; apk add umdns >/dev/null 2>&1'

echo "--- sysupgrade hook"
x '. /lib/upgrade/flux.sh; : > /tmp/cf; CONF_BACKUP=/tmp/b.tgz IMAGE=x flux_add_program_files /tmp/cf'
x '[ ! -e /etc/flux/heal-manifest.json ] && [ ! -s /tmp/cf ]' && ok "nothing for a config backup (sysupgrade -b)" || bad "hook ran for -b"
x '. /lib/upgrade/flux.sh; : > /tmp/cf; IMAGE=/tmp/fw.bin flux_add_program_files /tmp/cf'
x 'grep -q "\"name\": \"umdns\"" /etc/flux/heal-manifest.json' && ok "manifest lists installed packages (apk 3 query)" || bad "manifest: $(x 'cat /etc/flux/heal-manifest.json 2>&1')"
x 'tar -tzf /etc/flux/heal-stash.tar.gz | grep -q "^www/flux/index.html"' && ok "stash holds the Flux program files" || bad "stash"
x 'grep -qx /etc/uci-defaults/95-flux-heal /tmp/cf && [ -x /etc/uci-defaults/95-flux-heal ]' && ok "trigger written and kept" || bad "trigger"

echo "--- first boot, image without Flux"
x 'cat /etc/flux/heal-manifest.json > /tmp/manifest.keep; rm -rf /www/flux; printf "{\"schema\":1,\"created\":1,\"packages\":[]}" > /etc/flux/heal-manifest.json; sh /etc/uci-defaults/95-flux-heal; sleep 1'
x 'grep -q v-old /www/flux/index.html' && ok "stash unpacked: UI available at once" || bad "stash not unpacked"
x '[ ! -e /etc/flux/heal-stash.tar.gz ]' && ok "stash removed after use" || bad "stash left"

echo "--- first boot, image that ships Flux"
x '. /lib/upgrade/flux.sh; IMAGE=x flux_add_program_files /tmp/cf; echo "<p>flux v-new</p>" > /www/flux/index.html
   mkdir -p /lib/apk/packages; printf "#!/bin/sh\n[ \"\$1\" = info ] && [ \"\$2\" = -e ] && [ \"\$3\" = flux ] && exit 0\nexec /usr/bin/apk.real \"\$@\"\n" > /tmp/apkwrap
   cp /usr/bin/apk /usr/bin/apk.real; cp /tmp/apkwrap /usr/bin/apk; chmod +x /usr/bin/apk
   printf "{\"schema\":1,\"created\":1,\"packages\":[]}" > /etc/flux/heal-manifest.json; sh /usr/share/flux/heal-trigger; sleep 1
   cp /usr/bin/apk.real /usr/bin/apk; rm -f /usr/bin/apk.real'
x 'grep -q v-new /www/flux/index.html && [ ! -e /etc/flux/heal-stash.tar.gz ]' && ok "image files win; stash discarded" || bad "image files overwritten"

echo "--- heal"
x 'apk del umdns >/dev/null 2>&1; printf "{\"schema\":1,\"created\":5,\"packages\":[{\"name\":\"umdns\",\"version\":\"0.0-old\"},{\"name\":\"flux-mesh\",\"version\":\"9.9.9-r1\"},{\"name\":\"bad;name\",\"version\":\"1\"}]}" > /etc/flux/heal-manifest.json'
x 'mkdir -p /var/lock/flux-heal.lock; /usr/libexec/flux/heal; rc=$?; rmdir /var/lock/flux-heal.lock; [ $rc = 0 ] && ! apk info -e umdns >/dev/null 2>&1' && ok "second run while locked does nothing" || bad "lock ignored"
x '/usr/libexec/flux/heal' >/dev/null 2>&1
r=$(x 'cat /etc/flux/heal-report.json')
x 'apk info -e umdns >/dev/null' && ok "missing package reinstalled (unpinned: old version ignored)" || bad "umdns not installed: $r"
case "$r" in *'"status": "partial"'*'flux-mesh=9.9.9-r1'*) ok "unavailable Flux pin reported as missing, status partial" ;; *) bad "report: $r" ;; esac
case "$r" in *bad*) bad "invalid package name reached apk" ;; *) ok "invalid package name skipped" ;; esac
x '[ -f /etc/flux/heal-manifest.json ]' && ok "manifest kept for a retry" || bad "manifest removed too early"
x 'printf "{\"schema\":1,\"created\":5,\"packages\":[{\"name\":\"umdns\",\"version\":\"x\"}]}" > /etc/flux/heal-manifest.json; /usr/libexec/flux/heal'
x '[ ! -e /etc/flux/heal-manifest.json ] && grep -q "\"status\": \"ok\"" /etc/flux/heal-report.json' && ok "all present: status ok, manifest removed (no re-run)" || bad "done marker"

x 'rm -rf /etc/flux /www/flux /usr/libexec/flux /usr/share/flux /lib/upgrade/flux.sh /etc/uci-defaults/95-flux-heal'
[ "$fail" = 0 ] && echo "ALL PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
