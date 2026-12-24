// HW-60 (HIL X3 on R2, Medium): after a keep-settings upgrade the heal left apk world as
// `flux=0.2.3-r1 flux-full=0.2.3-r1 flux-mesh=0.2.3-r1 usteer umdns etherwake`: Flux pinned to the old version
// (later Flux updates never install) and Flux's dependencies marked as owner-installed. The hook now records
// which healable packages were in world (manifest schema 2); after a full heal, world is put back: those are
// re-added unpinned, the rest are dropped from world only when `apk del --simulate` removes nothing.
// Runs the real hook + heal under ucode in the OpenWrt 25.12.7 rootfs (podman) with a recording apk stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('HW-60: hook records world; heal restores it without removing anything (source)', () => {
  const hook = readFileSync('openwrt/files/lib/upgrade/flux.sh', 'utf8');
  assert.match(hook, /readfile\("\/etc\/apk\/world"\)/);
  assert.match(hook, /schema: 2, created: time\(\), packages: pkgs, world: world/);
  const heal = readFileSync('openwrt/files/usr/libexec/flux/heal', 'utf8');
  assert.match(heal, /apk del --simulate "\$name"/);
  assert.match(heal, /Purging\|Removing\|Deleting/);
  assert.match(heal, /restore_world\n\twrite_report "ok" "\$REINSTALLED"/, 'only after a complete heal');
  assert.doesNotMatch(heal, /apk del "\$name" --force|--force-broken-world/);
});

const IMAGE = 'ghcr.io/openwrt/rootfs:x86_64-25.12.7';
const podman = spawnSync('podman', ['image', 'exists', IMAGE]).status === 0;

/** apk stub: installed set + world in files, every call logged. `del --simulate X` purges only X in PURGEABLE. */
const STUB = `#!/bin/sh
D=/tmp/apkstub; echo "$*" >> $D/log
case "$1" in
  query) for p in $(cat $D/installed); do printf 'Name: %s\\nVersion: 1.0\\n\\n' "$p"; done ;;
  info) grep -qx "$3" $D/installed; exit $? ;;
  update) : ;;
  add) n="\${2%%=*}"; grep -qx "$n" $D/installed || echo "$n" >> $D/installed
       grep -v -e "^$n\\$" -e "^$n=" /etc/apk/world > $D/w; echo "$2" >> $D/w; mv $D/w /etc/apk/world ;;
  del) if [ "$2" = --simulate ]; then grep -qx "$3" $D/purgeable && echo "(1/1) Purging $3 (1.0)"; echo OK; exit 0; fi
       grep -v -e "^$2\\$" -e "^$2=" /etc/apk/world > $D/w; mv $D/w /etc/apk/world ;;
esac
exit 0
`;

test(
  'HW-60: upgrade then heal on 25.12.7: world after == world before, nothing purged',
  { skip: !podman && 'podman + OpenWrt rootfs image not available' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw60-'));
    copyFileSync('openwrt/files/lib/upgrade/flux.sh', join(dir, 'flux.sh'));
    copyFileSync('openwrt/files/usr/libexec/flux/heal', join(dir, 'heal'));
    writeFileSync(join(dir, 'apk'), STUB);
    writeFileSync(
      join(dir, 'run.sh'),
      `set -e
D=/tmp/apkstub; mkdir -p $D /tmp/bin /etc/flux /usr/share/flux
cp /w/apk /tmp/bin/apk; chmod 755 /tmp/bin/apk; export PATH=/tmp/bin:$PATH
printf 'flux\\nflux-full\\nflux-mesh\\nusteer\\numdns\\netherwake\\n' > $D/installed
printf 'base-files\\nflux-full\\nflux-mesh\\nluci\\n' > /etc/apk/world
echo nothing > $D/purgeable
cp /etc/apk/world /tmp/world.before
touch /usr/share/flux/heal-trigger; chmod 755 /usr/share/flux/heal-trigger
. /lib/functions.sh; . /lib/upgrade/common.sh; . /w/flux.sh
IMAGE=/tmp/x.img CONF_BACKUP='' CONF_BACKUP_LIST=0 flux_add_program_files /tmp/conffiles
cat /etc/flux/heal-manifest.json
# --- the new image: none of the healable packages installed, world = image default + kept world ---
printf 'base-files\\nflux-full\\nflux-mesh\\nluci\\n' > /etc/apk/world; : > $D/installed; : > $D/log
FLUX_HEAL_LOCK=/tmp/heal.lock sh /w/heal
echo "WORLD-AFTER:"; cat /etc/apk/world; echo "LOG:"; cat $D/log; echo REPORT:; cat /etc/flux/heal-report.json
sort /etc/apk/world > /tmp/wa; sort /tmp/world.before > /tmp/wb; cmp -s /tmp/wa /tmp/wb && echo WORLD-SAME || true
`
    );
    const out = execFileSync('podman', ['run', '--rm', '-v', `${dir}:/w:Z`, IMAGE, 'sh', '/w/run.sh'], { encoding: 'utf8', timeout: 120_000 });
    assert.match(out, /"schema": 2/);
    assert.match(out, /"world": \[\s*"flux-full",\s*"flux-mesh"\s*\]/, 'only the owner-requested healable packages');
    assert.match(out, /add flux-full=1\.0/, 'Flux reinstalled pinned first');
    assert.match(out, /WORLD-SAME/, `world restored exactly:\n${out}`);
    assert.doesNotMatch(out.split("LOG:")[1] ?? "", /^del flux-(full|mesh)$/m, "owner packages never deleted");
    assert.match(out, /"status": "ok"/);
  }
);

test(
  'HW-60: a reinstalled package that apk would purge stays in world',
  { skip: !podman && 'podman + OpenWrt rootfs image not available' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw60b-'));
    copyFileSync('openwrt/files/usr/libexec/flux/heal', join(dir, 'heal'));
    writeFileSync(join(dir, 'apk'), STUB);
    writeFileSync(
      join(dir, 'run.sh'),
      `set -e
D=/tmp/apkstub; mkdir -p $D /tmp/bin /etc/flux
cp /w/apk /tmp/bin/apk; chmod 755 /tmp/bin/apk; export PATH=/tmp/bin:$PATH
: > $D/installed; echo usteer > $D/purgeable; printf 'base-files\\n' > /etc/apk/world
echo '{"schema":2,"created":1,"packages":[{"name":"usteer","version":"1"}],"world":[]}' > /etc/flux/heal-manifest.json
FLUX_HEAL_LOCK=/tmp/heal.lock sh /w/heal
echo WORLD:; cat /etc/apk/world; echo LOG:; cat $D/log
`
    );
    const out = execFileSync('podman', ['run', '--rm', '-v', `${dir}:/w:Z`, IMAGE, 'sh', '/w/run.sh'], { encoding: 'utf8', timeout: 120_000 });
    assert.match(out, /del --simulate usteer/);
    assert.doesNotMatch(out, /^del usteer$/m, 'not deleted when apk would purge it');
    assert.match(out.split('LOG:')[0], /^usteer$/m, 'still in world');
  }
);
