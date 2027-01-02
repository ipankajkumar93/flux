# Flux sysupgrade hook (U-TD7c2). Sourced by /sbin/sysupgrade via `include /lib/upgrade`.
# Only during a real firmware upgrade (never for `sysupgrade -b` backups or `-l` lists):
#  1. /etc/flux/heal-manifest.json: the Flux and optional packages installed now (apk 3 query).
#  2. /etc/flux/heal-stash.tar.gz: Flux's program files, unpacked on first boot ONLY if the new image
#     has no Flux of its own (an image that ships Flux keeps its own, newer files).
#  3. /etc/uci-defaults/95-flux-heal: the one-shot first-boot trigger (/usr/share/flux/heal-trigger).
# /etc/flux/ is kept by /lib/upgrade/keep.d/flux; the trigger is added to the kept files here.

FLUX_HEAL_STASH_MAX=3145728

flux_write_heal_manifest() {
	command -v apk >/dev/null 2>&1 || return 0
	command -v ucode >/dev/null 2>&1 || return 0
	# apk 3.0.5 prints nothing without a package pattern (verified on 25.12.6).
	apk query --fields name,version --installed '*' 2>/dev/null | ucode -e '
		import { stdin, readfile, writefile, rename, unlink } from "fs";
		// Flux packages are pinned to their version on reinstall; the others take the new release.
		const WANTED = {
			"flux": 1, "flux-full": 1, "flux-mesh": 1,
			"usteer": 1, "umdns": 1,
			"sqm-scripts": 1, "ddns-scripts": 1, "miniupnpd-nftables": 1,
			"mwan3": 1, "ksmbd-server": 1, "samba4-server": 1, "minidlna": 1,
			"adblock": 1, "banip": 1, "vnstat2": 1, "nlbwmon": 1, "pbr": 1,
			"wireguard-tools": 1, "tailscale": 1, "etherwake": 1,
			"rpcd-mod-iwinfo": 1, "rpcd-mod-rpcsys": 1, "cgi-io": 1
		};
		let pkgs = [], cur = null;
		for (let line in split(stdin.read("all") || "", "\n")) {
			line = trim(line);
			if (substr(line, 0, 6) == "Name: ") {
				let n = trim(substr(line, 6));
				cur = WANTED[n] ? { name: n, version: "" } : null;
			} else if (substr(line, 0, 9) == "Version: " && cur) {
				cur.version = trim(substr(line, 9));
				push(pkgs, cur);
				cur = null;
			}
		}
		if (!length(pkgs)) exit(1);
		// HW-60: which of them the owner asked for (apk world, constraint stripped). The rest came in as
		// dependencies; after the heal, world is put back to this so Flux is not left pinned to the old version.
		let world = [];
		for (let w in split(readfile("/etc/apk/world") || "", "\n")) {
			let n = match(trim(w), /^([a-zA-Z0-9][a-zA-Z0-9+._-]*)/);
			if (n && WANTED[n[1]]) push(world, n[1]);
		}
		const dest = "/etc/flux/heal-manifest.json";
		if (!writefile(dest + ".tmp", sprintf("%J\n", { schema: 2, created: time(), packages: pkgs, world: world })) || !rename(dest + ".tmp", dest)) {
			unlink(dest + ".tmp");
			exit(1);
		}
	' 2>/dev/null
}

flux_write_heal_stash() {
	local list=/tmp/flux-heal-stash.list p
	: > "$list"
	for p in \
		/www/flux \
		/www/flux-home.html \
		/usr/share/rpcd/acl.d/flux.json \
		/usr/share/rpcd/acl.d/flux-mesh-public.json \
		/usr/libexec/rpcd/flux.clients \
		/usr/libexec/rpcd/flux.monitor \
		/usr/libexec/rpcd/flux.history \
		/usr/libexec/rpcd/flux.snapshot \
		/usr/libexec/rpcd/flux.alerts \
		/usr/libexec/rpcd/flux.config \
		/usr/libexec/rpcd/flux.ddns \
		/usr/libexec/rpcd/flux.mesh \
		/usr/libexec/rpcd/flux.ap \
		/usr/libexec/flux \
		/usr/share/flux \
		/etc/hotplug.d/iface/96-flux-ap-roaming \
		/etc/hotplug.d/iface/97-flux-uplink \
		/etc/hotplug.d/iface/97-flux-route \
		/etc/hotplug.d/iface/98-flux-mesh-guard \
		/etc/hotplug.d/iface/99-flux-wan \
		/etc/hotplug.d/dhcp/99-flux-newdev \
		/etc/init.d/flux-usage \
		/etc/init.d/flux-netled \
		/etc/init.d/flux-fw \
		/etc/init.d/flux-backhaul \
		/etc/init.d/flux-roam \
		/etc/init.d/flux-ap-nets \
		/etc/hotplug.d/iface/97-flux-ap-nets \
		/lib/upgrade/flux.sh \
		/lib/upgrade/keep.d/flux; do
		[ -e "$p" ] && echo "${p#/}" >> "$list"
	done
	rm -f /etc/flux/heal-stash.tar.gz
	if tar -czf /etc/flux/heal-stash.tar.gz -C / -T "$list" 2>/dev/null; then
		# Too big to carry in the upgrade backup: drop it (heal then reinstalls from the feed only).
		[ "$(wc -c < /etc/flux/heal-stash.tar.gz)" -le "$FLUX_HEAL_STASH_MAX" ] || rm -f /etc/flux/heal-stash.tar.gz
	else
		rm -f /etc/flux/heal-stash.tar.gz
	fi
	rm -f "$list"
}

flux_add_program_files() {
	local conffiles="$1"
	[ -n "${IMAGE:-}" ] || return 0
	[ -z "${CONF_BACKUP:-}" ] || return 0
	[ "${CONF_BACKUP_LIST:-0}" -eq 0 ] 2>/dev/null || return 0
	[ -x /usr/share/flux/heal-trigger ] || return 0
	mkdir -p /etc/flux 2>/dev/null || return 0

	# Usage History "Save across reboots": sysupgrade does not run the shutdown scripts, so save now.
	if [ -x /usr/libexec/flux/usage-save ]; then
		/usr/libexec/flux/usage-save save >/dev/null 2>&1
		find /etc/flux/usage -type f 2>/dev/null | while read -r f; do
			grep -qxF "$f" "$conffiles" || echo "$f" >> "$conffiles"
		done
	fi

	flux_write_heal_manifest || return 0
	flux_write_heal_stash
	# HW-59: sysupgrade built the keep list (a file-level find over keep.d) BEFORE this hook ran, so the files
	# written just now are not in it: add them, or the new image boots with a trigger and nothing to heal from.
	echo /etc/flux/heal-manifest.json >> "$conffiles"
	[ -f /etc/flux/heal-stash.tar.gz ] && echo /etc/flux/heal-stash.tar.gz >> "$conffiles"
	cp /usr/share/flux/heal-trigger /etc/uci-defaults/95-flux-heal 2>/dev/null && chmod 755 /etc/uci-defaults/95-flux-heal &&
		echo /etc/uci-defaults/95-flux-heal >> "$conffiles"
}

sysupgrade_init_conffiles="${sysupgrade_init_conffiles:+$sysupgrade_init_conffiles }flux_add_program_files"
