// U-ROAMDOMAIN: every network name has its own 802.11r code (mobility domain), the same on every band and router.
// Flux writes none (OpenWrt makes it from the name) and takes away the one code older versions gave all of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeProfileRev } from '../src/lib/meshCrypto';
import { readGatewayMainWifiProfile } from '../src/lib/meshSync';
import { roamCodeConflicts } from '../src/lib/roamCode';
import type { UciSection } from '../src/lib/schemas';
import {
  addSharedSsidAcrossRadios,
  addSsidToRadio,
  loadWireless,
  updateSharedSsidAcrossRadios
} from '../src/lib/wireless';
import { createMockRouter } from './helpers/mockRouter';

const ap = (ssid: string, code = '', more: Record<string, unknown> = {}) =>
  ({
    '.type': 'wifi-iface',
    device: 'radio0',
    mode: 'ap',
    network: 'lan',
    ssid,
    encryption: 'psk2',
    key: 'Secret12345!',
    ieee80211r: '1',
    ...(code ? { mobility_domain: code } : {}),
    ...more
  }) as unknown as UciSection;
const radios = {
  radio0: { '.type': 'wifi-device', band: '2g', channel: '1', htmode: 'HT20', country: 'DE' },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'VHT80', country: 'DE' }
};
const wifi = (r: ReturnType<typeof createMockRouter>) => r.uci.wireless as Record<string, Record<string, unknown>>;

test('a code is wrong when two names share it or one name has two', () => {
  assert.deepEqual(roamCodeConflicts(undefined), []);
  assert.deepEqual(roamCodeConflicts({ a: ap('Home', '4f57'), b: ap('Home', '4F57') }), [], 'one name: harmless');
  assert.deepEqual(roamCodeConflicts({ a: ap('Home'), b: ap('Kids') }), []);
  assert.deepEqual(roamCodeConflicts({ a: ap('Home', '4f57'), b: ap('Kids', '4f57') }), ['a', 'b']);
  assert.deepEqual(roamCodeConflicts({ a: ap('Home', '4f57'), b: ap('Home') }), ['a'], 'other band without one');
  assert.deepEqual(roamCodeConflicts({ a: ap('Home', 'abcd'), b: ap('Home', '1234') }), ['a', 'b']);
  assert.deepEqual(
    roamCodeConflicts({ a: ap('Home', '4f57'), b: ap('Guest', '4f57', { network: 'guest' }) }),
    ['a', 'b'],
    'the guest network roams too'
  );
  assert.deepEqual(
    roamCodeConflicts({
      a: ap('Home', '4f57'),
      b: ap('Off', '4f57', { disabled: '1' }),
      c: ap('Slow', '4f57', { ieee80211r: '0' }),
      d: ap('Uplink', '4f57', { mode: 'sta' }),
      flux_bh_ap_5: ap('Link', '4f57')
    }),
    [],
    'networks that do not roam do not count'
  );
});

test('a second network next to an old one: each name gets its own code', async () => {
  const r = createMockRouter({ uci: { wireless: { ...radios, home: ap('Home', '4f57') } } });
  try {
    await addSsidToRadio('radio0', 'Kids', 'psk2', 'Secret12345!');
    const kids = Object.values(wifi(r)).find((s) => s.ssid === 'Kids')!;
    assert.equal(kids.ieee80211r, '1');
    assert.equal(kids.mobility_domain, undefined);
    assert.equal(wifi(r).home!.mobility_domain, '4f57', 'nobody shares it: no needless change');
  } finally {
    r.restore();
  }
});

test('any Wi-Fi change repairs networks that share the old code; the code of the owner stays', async () => {
  const r = createMockRouter({
    uci: {
      wireless: {
        ...radios,
        home: ap('Home', '4f57'),
        kids: ap('Kids', '4f57'),
        own: ap('Own', 'abcd'),
        own2: ap('Own 2', 'abcd')
      }
    }
  });
  try {
    await addSsidToRadio('radio1', 'New', 'psk2', 'Secret12345!');
    assert.deepEqual([wifi(r).home!.mobility_domain, wifi(r).kids!.mobility_domain], [undefined, undefined]);
    assert.deepEqual([wifi(r).own!.mobility_domain, wifi(r).own2!.mobility_domain], ['abcd', 'abcd']);
  } finally {
    r.restore();
  }
});

test('Unified Wi-Fi reaching another band, a rename and a new name keep one code per name', async () => {
  const r = createMockRouter({ uci: { wireless: { ...radios, home: ap('Home', '4f57') } } });
  try {
    await updateSharedSsidAcrossRadios(await loadWireless(), 'Home', 'Home', 'psk2', 'Secret12345!');
    const home = Object.values(wifi(r)).filter((s) => s.ssid === 'Home');
    assert.equal(home.length, 2);
    assert.deepEqual(
      home.map((s) => s.mobility_domain),
      [undefined, undefined],
      'both bands agree'
    );
    await updateSharedSsidAcrossRadios(await loadWireless(), 'Home', 'Casa', 'psk2', 'Secret12345!');
    await addSharedSsidAcrossRadios(await loadWireless(), 'Kids', 'psk2', 'Secret12345!');
    assert.deepEqual(roamCodeConflicts(r.uci.wireless as never), []);
    assert.ok(Object.values(wifi(r)).every((s) => s.mobility_domain === undefined));
  } finally {
    r.restore();
  }
});

test('the access points get the code of the Gateway; the old one keeps the revision it had', async () => {
  const read = async (code: string) => {
    const r = createMockRouter({ uci: { wireless: { ...radios, home: ap('Home', code) } } });
    try {
      return await readGatewayMainWifiProfile();
    } finally {
      r.restore();
    }
  };
  const [none, own, old] = [await read(''), await read('ABCD'), await read('4f57')];
  assert.deepEqual([none.ssids[0]!.mdomain, own.ssids[0]!.mdomain, old.ssids[0]!.mdomain], ['', 'abcd', '4f57']);
  assert.equal(
    new Set([none.profileRev, own.profileRev, old.profileRev]).size,
    3,
    'a new code is sent to the access points'
  );
  const { mdomain: _code, ...before } = old.ssids[0]!;
  assert.equal(computeProfileRev('DE', [before]), computeProfileRev('DE', [old.ssids[0]!]));
});

test('router side: written from the Gateway, and never the old code for a network of its own', () => {
  const mesh = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
  assert.doesNotMatch(mesh, /mobility_domain='4f57'/);
  assert.match(mesh, /spec\.mdomain == null \? "4f57"/, 'an older Gateway still uses it');
  const nets = readFileSync('openwrt/files-mesh/usr/libexec/flux/ap-nets.uc', 'utf8');
  assert.doesNotMatch(nets, /4f57/);

  // _own_roam_code with a stand-in for uci.
  const dir = mkdtempSync(join(tmpdir(), 'roam-code-'));
  try {
    const fn = /^_own_roam_code\(\) \{\n[\s\S]*?^\}/m.exec(mesh)![0];
    const run = (code: string) =>
      execFileSync(
        'sh',
        [
          '-c',
          `uci() { case "$2" in get) echo "${code}";; delete) echo "gone $3" >&3;; esac; }\n${fn}\n_own_roam_code home 3>&1`
        ],
        {
          cwd: dir,
          encoding: 'utf8'
        }
      ).trim();
    assert.equal(run('4f57'), 'gone wireless.home.mobility_domain');
    assert.equal(run('abcd'), '');
    assert.equal(run(''), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
