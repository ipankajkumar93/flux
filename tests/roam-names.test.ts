// U-ROAM-NAME: usteer misses the name of a network that starts late; flux-roam restarts it then. The behaviour is
// tested by scripts/test/roam-names-checks.sh and HIL row RN1; here: it ships, starts at boot and stays harmless.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(p, 'utf8');

test('flux-roam is installed, enabled on install and upgrade, and carried over a firmware upgrade', () => {
  const mk = read('openwrt/Makefile');
  assert.match(mk, /libexec\/flux\/roam-names\.uc/);
  assert.match(mk, /init\.d\/flux-roam/);
  assert.match(read('openwrt/files-mesh/etc/uci-defaults/92-flux-mesh'), /flux-roam enable/);
  assert.match(read('openwrt/files/lib/upgrade/flux.sh'), /\/etc\/init\.d\/flux-roam/);
  assert.match(read('scripts/hil/deploy.sh'), /flux-roam enable/);
});

test('HW-158: roam-leftover.uc ships with flux-roam, runs without usteer too, and only ever forgets a device', () => {
  const mk = read('openwrt/Makefile');
  assert.match(mk, /files-mesh\/usr\/libexec\/flux\/roam-leftover\.uc \$\(1\)\/usr\/libexec\/flux\/roam-leftover\.uc/);
  assert.match(
    mk,
    /\+usteer .*\+ucode-mod-nl80211 \+ucode-mod-rtnl \+ucode-mod-socket/,
    'what it imports is installed with it'
  );
  assert.match(read('scripts/hil/deploy.sh'), /roam-leftover\.uc 755/);
  const init = read('openwrt/files-mesh/etc/init.d/flux-roam');
  assert.ok(
    init.indexOf('roam-leftover.uc\n\tprocd_set_param respawn') > 0 &&
      init.indexOf('roam-leftover.uc\n\tprocd') < init.indexOf('[ -x /etc/init.d/usteer ]')
  );
  const src = read('openwrt/files-mesh/usr/libexec/flux/roam-leftover.uc');
  assert.deepEqual(
    [...src.matchAll(/conn\.call\(path, '(\w+)'/g)].map((m) => m[1]),
    ['get_clients', 'del_client']
  );
  assert.match(src, /deauth: false, ban_time: 0/, 'it may come back at any time');
  assert.match(src, /m\.state & FIXED\)\) return/, 'its own fixed entry is no news of a device');
  assert.doesNotMatch(src, /writefile|popen|system\(|cursor/, 'no command, no setting');
  assert.match(src, /if \(looks < LOOKS\) moved\[mac\] =/, 'HW-166: a late frame does not keep the registration');
});

test('it only restarts usteer, a limited number of times, and writes no settings', () => {
  const src = read('openwrt/files-mesh/usr/libexec/flux/roam-names.uc');
  const commands = [...src.matchAll(/system\(\[([^\]]*)\]/g)].map((m) => m[1]);
  assert.deepEqual(commands, ["'logger', '-t', 'flux-roam', msg", "'/etc/init.d/usteer', 'restart'"]);
  assert.match(src, /length\(restarts\) >= TRIES/);
  assert.match(src, /inVain >= HOPELESS/);
  assert.match(src, /length\(ap\.ssid\) && onAir\(path\)/, 'no restart is spent on a network that is off the air');
  assert.doesNotMatch(src, /writefile|popen|\bc\.(set|delete|commit|save|add)\(/);
  // One place decides about the list: two would undo each other.
  assert.doesNotMatch(read('openwrt/files-mesh/usr/libexec/flux/backhaul.uc'), /usteer|ssid_list/);
  assert.match(
    read('openwrt/files-mesh/etc/init.d/flux-roam'),
    /procd_add_reload_trigger wireless usteer/,
    'renamed networks'
  );
});
