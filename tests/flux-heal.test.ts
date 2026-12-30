// U-TD7c2: heal-after-upgrade hook, manifest, heal runner, and stale asset pruning.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('sysupgrade hook only runs on real upgrades, never on backups or -l lists', () => {
  const sh = readFileSync('openwrt/files/lib/upgrade/flux.sh', 'utf8');
  const code = sh.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.match(code, /sysupgrade_init_conffiles=.*flux_add_program_files/);
  assert.match(code, /\[ -n "\$\{IMAGE:-\}" \] \|\| return 0/);
  assert.match(code, /\[ -z "\$\{CONF_BACKUP:-\}" \] \|\| return 0/);
  assert.match(code, /\[ "\$\{CONF_BACKUP_LIST:-0\}" -eq 0 \]/);
  // apk 3.0.5 prints nothing without a pattern (verified on 25.12.6, scripts/test/heal-checks.sh).
  assert.match(code, /apk query --fields name,version --installed '\*'/);
  assert.doesNotMatch(code, /--allow-untrusted/);
  // The one-shot trigger is written at upgrade time (the packaged copy is gone after its first run).
  assert.match(code, /cp \/usr\/share\/flux\/heal-trigger \/etc\/uci-defaults\/95-flux-heal/);
  assert.match(code, /echo \/etc\/uci-defaults\/95-flux-heal >> "\$conffiles"/);
  // Program files travel as a stash, unpacked only when the new image has no Flux of its own.
  assert.match(code, /heal-stash\.tar\.gz/);
  assert.doesNotMatch(code, /echo "\$p" >> "\$conffiles"/, 'old program files never overwrite the image');
});

test('heal runner validates names/versions, never uses --allow-untrusted, and writes report atomically', () => {
  const heal = readFileSync('openwrt/files/usr/libexec/flux/heal', 'utf8');
  const code = heal.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /--allow-untrusted/);
  assert.match(code, /apk add "\$entry"/);
  assert.match(code, /match\(n, \/\^\[a-zA-Z0-9\]\[a-zA-Z0-9\+._-\]\{0,63\}\$\/\)/);
  assert.match(code, /match\(v, \/\^\[a-zA-Z0-9.\+:~_-\]\{1,64\}\$\/\)/);
  assert.match(code, /mv "\$REPORT\.tmp" "\$REPORT"/);

  assert.match(code, /mkdir "\$LOCK"/, 'one run at a time');
  assert.match(code, /case "\$pkg" in flux\|flux-\*\) ;; \*\) ver="" ;; esac/, 'only Flux packages are pinned');
  assert.equal((code.match(/rm -f "\$MANIFEST"/g) ?? []).length, 2, 'manifest removed only when everything is back');

  const trigger = readFileSync('openwrt/files/usr/share/flux/heal-trigger', 'utf8');
  assert.match(trigger, /if apk info -e flux/);
  assert.match(trigger, /\/usr\/libexec\/flux\/heal --wait .*&/);
  const mk = readFileSync('openwrt/Makefile', 'utf8');
  assert.match(mk, /usr\/share\/flux\/heal-trigger/);
  assert.doesNotMatch(mk, /uci-defaults\/95-flux-heal \$\(1\)/, 'not installed as a uci-default');
  assert.match(mk, /lib\/upgrade\/flux\.sh/);
  assert.match(readFileSync('openwrt/files/etc/hotplug.d/iface/99-flux-wan', 'utf8'), /heal-manifest\.json.*\n.*\/usr\/libexec\/flux\/heal /, 'retried on WAN up');
});

test('90-flux stale asset cleanup checks html, js, and css before deleting', () => {
  const s = readFileSync('openwrt/files/etc/uci-defaults/90-flux', 'utf8');
  assert.match(s, /\/www\/flux\/assets\/\*\.css/);
  assert.match(s, /grep -qF -- "\$orig"/);
});

test('every service, hotplug script, helper and permission file of flux and flux-mesh travels with a firmware upgrade', () => {
  const mk = readFileSync('openwrt/Makefile', 'utf8');
  const stash = readFileSync('openwrt/files/lib/upgrade/flux.sh', 'utf8');
  const listed = [...stash.matchAll(/^\t\t(\/[^ ;]+)/gm)].map((m) => m[1]!);
  const installed = [...mk.matchAll(/\.\/files(?:-mesh)?\/\S+ \$\(1\)(\/(?:etc\/(?:init|hotplug)\.d|usr\/libexec|usr\/share\/rpcd)\/\S+)/g)].map((m) => m[1]!);
  assert.ok(installed.length > 15, 'the Makefile was read');
  const missing = installed.filter((f) => !listed.some((p) => f === p || f.startsWith(`${p}/`)));
  assert.deepEqual(missing, []);
});

test('first boot after an upgrade enables the unpacked services and starts the wireless link; newer package files win', () => {
  const trigger = readFileSync('openwrt/files/usr/share/flux/heal-trigger', 'utf8');
  assert.match(trigger, /for s in flux-usage flux-netled flux-fw flux-backhaul flux-roam; do/);
  assert.match(trigger, /ubus -t 300 wait_for network\.interface && \/etc\/init\.d\/flux-backhaul start/);
  // Behaviour on a real rootfs: scripts/test/heal-checks.sh.
  assert.match(readFileSync('openwrt/files/usr/libexec/flux/heal', 'utf8'), /mv -f "\$f" "\$\{f%\.apk-new\}"/);
});
