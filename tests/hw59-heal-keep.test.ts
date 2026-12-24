// HW-59 (HIL X3 on R2, High): after a keep-settings firmware upgrade Flux was gone and never healed. OpenWrt's
// sysupgrade builds the keep list FIRST (build_list_of_backup_config_files: a file-level `find` over keep.d,
// written with `>`), then runs Flux's hook, which wrote /etc/flux/heal-manifest.json + heal-stash.tar.gz but
// appended only the first-boot trigger to the list. The new image booted with the trigger and nothing to heal
// from. The hook now appends the two files it creates.
//
// The test runs the real hook after the real list builder, in the order OpenWrt's run_hooks uses, inside the
// OpenWrt 25.12.7 rootfs (podman; the list functions are taken verbatim from that image's /sbin/sysupgrade).
// `apk query` is stubbed (the container has no Flux installed); everything else is the image's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOOK = 'openwrt/files/lib/upgrade/flux.sh';

test('HW-59: the hook adds every file it creates to the sysupgrade keep list (source)', () => {
  const code = readFileSync(HOOK, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.match(code, /echo \/etc\/flux\/heal-manifest\.json >> "\$conffiles"/);
  assert.match(code, /\[ -f \/etc\/flux\/heal-stash\.tar\.gz \] && echo \/etc\/flux\/heal-stash\.tar\.gz >> "\$conffiles"/);
});

const IMAGE = 'ghcr.io/openwrt/rootfs:x86_64-25.12.7';
const podman = spawnSync('podman', ['image', 'exists', IMAGE]).status === 0;

test(
  'HW-59: real sysupgrade order on 25.12.7: manifest, stash and trigger are all in the keep list',
  { skip: !podman && 'podman + OpenWrt rootfs image not available' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw59-'));
    copyFileSync(HOOK, join(dir, 'flux.sh'));
    copyFileSync('openwrt/files/lib/upgrade/keep.d/flux', join(dir, 'keepd'));
    copyFileSync('openwrt/files/usr/share/flux/heal-trigger', join(dir, 'heal-trigger'));
    writeFileSync(
      join(dir, 'run.sh'),
      `set -e
mkdir -p /usr/share/flux /www/flux /etc/flux /lib/upgrade/keep.d /tmp/bin
cp /w/flux.sh /lib/upgrade/flux.sh; cp /w/keepd /lib/upgrade/keep.d/flux
cp /w/heal-trigger /usr/share/flux/heal-trigger; chmod 755 /usr/share/flux/heal-trigger
echo '<html>' > /www/flux/index.html; echo kept > /etc/flux/alerts.secret
printf '#!/bin/sh\\nif [ "$1" = query ]; then printf "Name: flux\\\\nVersion: 0.2.3-r1\\\\n\\\\nName: usteer\\\\nVersion: 1\\\\n"; exit 0; fi\\nexec /usr/bin/apk "$@"\\n' > /tmp/bin/apk
chmod 755 /tmp/bin/apk; export PATH=/tmp/bin:$PATH
. /lib/functions.sh; . /lib/upgrade/common.sh
eval "$(sed -n '/^list_conffiles()/,/^build_list_of_backup_overlay_files()/p' /sbin/sysupgrade | sed '$d')"
find_filter=''; IMAGE=/tmp/x.img; CONF_BACKUP=''; CONF_BACKUP_LIST=0
sysupgrade_init_conffiles=build_list_of_backup_config_files
. /lib/upgrade/flux.sh
run_hooks /tmp/conffiles $sysupgrade_init_conffiles
echo "HOOKS:$sysupgrade_init_conffiles"
cat /tmp/conffiles
`
    );
    const out = execFileSync('podman', ['run', '--rm', '-v', `${dir}:/w:Z`, IMAGE, 'sh', '/w/run.sh'], { encoding: 'utf8', timeout: 120_000 });
    assert.match(out, /HOOKS:build_list_of_backup_config_files flux_add_program_files/, 'the list is built first, then the Flux hook');
    const list = out.split('\n').map((l) => l.trim().replace(/^\//, ''));
    assert.ok(list.includes('etc/flux/alerts.secret'), 'kept /etc/flux data (keep.d)');
    for (const f of ['etc/flux/heal-manifest.json', 'etc/flux/heal-stash.tar.gz', 'etc/uci-defaults/95-flux-heal']) {
      assert.ok(list.includes(f), `${f} travels with the upgrade`);
    }
  }
);
