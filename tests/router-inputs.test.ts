// U-BACKEND: the router helpers refuse input they do not know, read the Flux version from apk only when
// its database changed (S-19), and call an uplink in a renamed WAN zone what it is. The shell runs for real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockCall } from '../src/lib/mockUbus';

const MESH = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
const WAN = readFileSync('openwrt/files/etc/hotplug.d/iface/99-flux-wan', 'utf8');

/** One shell function of a script, from `name() {` to its closing brace. */
function fn(script: string, name: string): string {
  const start = script.indexOf(`\n${name}() {`);
  assert.ok(start >= 0, name);
  return script.slice(start + 1, script.indexOf('\n}\n', start) + 3);
}

test('_flux_ver asks apk once, again after a package change, and never keeps an empty answer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flux-ver-'));
  try {
    const db = join(dir, 'installed');
    const calls = join(dir, 'calls');
    const apk = join(dir, 'apk');
    const installed = (out: string) => {
      writeFileSync(apk, `#!/bin/sh\necho x >> '${calls}'\nprintf '${out}'\n`);
      chmodSync(apk, 0o755);
    };
    const run = () =>
      execFileSync(
        'sh',
        ['-c', `APK_DB='${db}'\nVER_CACHE='${join(dir, 'cache')}'\n${fn(MESH, '_flux_ver')}\n_flux_ver`],
        {
          encoding: 'utf8',
          env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }
        }
      ).trim();
    const asked = () => (existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').length - 1 : 0);

    writeFileSync(db, 'a');
    utimesSync(db, 1000, 1000);
    installed('');
    assert.equal(run(), '', 'apk busy');
    installed('flux-0.3.0-r1 noarch\\nflux-mesh-0.3.0-r1 noarch\\n');
    assert.equal(run(), '0.3.0-r1', 'the empty answer was not kept');
    assert.equal(run(), '0.3.0-r1');
    assert.equal(asked(), 2, 'the third read came from the cache');
    installed('flux-0.3.1-r1 noarch\\n');
    utimesSync(db, 2000, 2000);
    assert.equal(run(), '0.3.1-r1', 'an update is seen at once');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('99-flux-wan: a renamed WAN zone counts, a VPN or a LAN that masquerades does not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flux-wan-'));
  const cfg: Record<string, string> = {
    'firewall.z1.name': 'internet',
    'firewall.z1.masq': '1',
    'firewall.z1.network': 'fiber backup',
    'firewall.z2.name': 'vpn',
    'firewall.z2.masq': '1',
    'firewall.z2.network': 'wg0',
    'firewall.z3.name': 'office',
    'firewall.z3.masq': '1',
    'firewall.z3.network': 'desk',
    'firewall.z4.name': 'printers',
    'firewall.z4.network': 'prn',
    'firewall.z5.name': 'wan',
    'firewall.z5.network': 'dsl',
    'network.fiber.proto': 'pppoe',
    'network.backup.proto': 'static',
    'network.backup.gateway': '10.0.0.1',
    'network.wg0.proto': 'wireguard',
    'network.desk.proto': 'static',
    'network.prn.proto': 'dhcp',
    'network.dsl.proto': 'none'
  };
  try {
    const uci = join(dir, 'uci');
    const zones = ['z1', 'z2', 'z3', 'z4', 'z5'].map((z) => `firewall.${z}=zone`).join('\\n');
    const gets = Object.entries(cfg).map(([k, v]) => `    ${k}) echo '${v}' ;;`);
    writeFileSync(
      uci,
      `#!/bin/sh\n[ "$1" = -q ] && shift\ncase "$1" in\n  show) printf '${zones}\\n' ;;\n  get) case "$2" in\n${gets.join('\n')}\n    *) exit 1 ;;\n  esac ;;\nesac\n`
    );
    chmodSync(uci, 0o755);
    const isWan = (iface: string) =>
      execFileSync(
        'sh',
        [
          '-c',
          `${fn(WAN, 'is_uplink_proto')}\n${fn(WAN, 'is_wan_iface')}\nis_wan_iface ${iface} && echo yes || echo no`
        ],
        {
          encoding: 'utf8',
          env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }
        }
      ).trim();
    const got = Object.fromEntries(
      ['fiber', 'backup', 'wg0', 'desk', 'prn', 'dsl', 'wwan', 'other'].map((i) => [i, isWan(i)])
    );
    assert.deepEqual(got, {
      fiber: 'yes',
      backup: 'yes',
      wg0: 'no',
      desk: 'no',
      prn: 'no',
      dsl: 'yes',
      wwan: 'yes',
      other: 'no'
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unknown roles, addresses and histories are refused; the demo answers like the router', () => {
  const refused = (obj: string, method: string, p: Record<string, unknown>) =>
    assert.equal((mockCall(obj, method, p) as { ok: boolean }).ok, false, `${method} ${JSON.stringify(p)}`);
  refused('flux.mesh', 'set_role', { role: 'bogus' });
  refused('flux.mesh', 'set_role', {});
  refused('flux.mesh', 'remove_node', { ip: '1.2.3.4;id' });
  refused('flux.monitor', 'clear_history', { target: 'bogus' });
  assert.doesNotMatch(MESH, /opkg/);
});
