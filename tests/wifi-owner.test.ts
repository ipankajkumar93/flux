import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { HUBS } from '../src/lib/nav';
import { isMainWifi, mainOnEveryRadio, mainPositions, ownedNetworks, wifiOwner } from '../src/lib/wifiOwner';
import { bandOnlyNetworks } from '../src/lib/wirelessView';
import {
  deleteSharedSsidAcrossRadios,
  loadWireless,
  saveWireless,
  updateSharedSsidAcrossRadios
} from '../src/lib/wireless';

const KEY = 'Test-Key-2026!';
const iface = (device: string, network: string, ssid: string) => ({
  '.type': 'wifi-iface',
  device,
  mode: 'ap',
  network,
  ssid,
  encryption: 'psk2',
  key: KEY
});
/** Main networks between guests, IoT devices, a segment, a router link and one made in LuCI. */
const wireless = () => ({
  radio0: { '.type': 'wifi-device', band: '2g', channel: '1', country: 'IN' },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36', country: 'IN' },
  guest_a: iface('radio0', 'guest', 'Visitors'),
  main_a: iface('radio0', 'lan', 'Home'),
  iot_a: iface('radio0', 'iot', 'Things'),
  only_a: iface('radio0', 'lan', 'Garden'),
  flux_bh_ap: iface('radio0', 'lan', 'flux-bh-1'),
  seg_a: iface('radio0', 'seg_office', 'Office'),
  own_a: iface('radio0', 'lab', 'Lab'),
  guest_b: iface('radio1', 'guest', 'Visitors'),
  main_b: iface('radio1', 'lan', 'Home')
});
type Uci = Record<string, Record<string, unknown>>;
async function withRadios(
  uci: Uci,
  fn: (radios: Awaited<ReturnType<typeof loadWireless>>, r: ReturnType<typeof createMockRouter>) => Promise<void> | void
) {
  const r = createMockRouter({ uci: { wireless: uci as never } });
  try {
    await fn(await loadWireless(), r);
  } finally {
    r.restore();
  }
}

test('a network belongs to a page by what it is attached to, never by its name', () => {
  const of = (network: string, ifaceId = 'x') => wifiOwner({ network, ifaceId });
  assert.equal(of(''), 'main');
  assert.equal(of('lan'), 'main');
  assert.equal(of('guest'), 'guest');
  assert.equal(of('flux_net_guest'), 'guest');
  assert.equal(of('iot'), 'iot');
  assert.equal(of('flux_net_iot'), 'iot');
  assert.equal(of('iotlab'), 'main', 'another network whose name starts the same');
  assert.equal(of('seg_office'), 'segment');
  assert.equal(of('guest lan'), 'main', 'also on the main network');
  assert.equal(of('lan', 'flux_bh_ap'), 'link');
  assert.equal(of('lab'), 'main', 'no other page shows it, so it must not disappear');
});

test('Main Wi-Fi lists its own networks only: unified, per band and in the tabs of a band', () =>
  withRadios(wireless(), (radios) => {
    assert.deepEqual(
      mainOnEveryRadio(radios).map((s) => s.ssid),
      ['Home']
    );
    assert.deepEqual(
      bandOnlyNetworks(radios).map((n) => n.name),
      ['Garden', 'Lab']
    );
    const r = radios[0]!;
    assert.deepEqual(
      mainPositions(r).map((i) => r.ssids[i]!.ssid),
      ['Home', 'Garden', 'Lab']
    );
    // The link of "Separate Wi-Fi per Band" opens exactly that network.
    for (const n of bandOnlyNetworks(radios)) assert.equal(radios[n.radio]!.ssids[n.ssid]!.ssid, n.name);
    assert.deepEqual(mainPositions(undefined), []);
  }));

test('the other pages: each name once with its bands', () =>
  withRadios(wireless(), (radios) => {
    assert.deepEqual(
      ownedNetworks(radios, 'guest').map((n) => [n.ssid, n.bands.map((b) => b.label)]),
      [['Visitors', ['2.4 GHz', '5 GHz']]]
    );
    assert.deepEqual(
      ownedNetworks(radios, 'iot').map((n) => n.ssid),
      ['Things']
    );
    radios[1]!.disabled = true;
    assert.deepEqual(
      ownedNetworks(radios, 'guest')[0]!.bands.map((b) => b.off),
      [false, true]
    );
  }));

test('a guest network with the same name is not renamed or deleted with the main one', async () => {
  const uci = wireless();
  uci.guest_a.ssid = uci.guest_b.ssid = 'Home';
  await withRadios(structuredClone(uci), async (radios, r) => {
    assert.equal(radios[0]!.ssids.filter(isMainWifi).filter((s) => s.ssid === 'Home').length, 1);
    await updateSharedSsidAcrossRadios(radios, 'Home', 'New', 'psk2', KEY);
    const set = r.calls
      .filter((c) => c.object === 'uci' && c.method === 'set')
      .map((c) => (c.params as { section?: string }).section);
    assert.ok(set.includes('main_a') && set.includes('main_b'));
    assert.ok(!set.some((s) => s?.startsWith('guest')), 'guest untouched by the rename');
  });
  await withRadios(structuredClone(uci), async (radios, r) => {
    await deleteSharedSsidAcrossRadios(radios, 'Home');
    const gone = r.calls
      .filter((c) => c.object === 'uci' && c.method === 'delete')
      .map((c) => (c.params as { section?: string }).section);
    assert.deepEqual(gone.filter(Boolean).sort(), ['main_a', 'main_b']);
  });
});

test('saving a band leaves the networks that are not shown as they are', () =>
  withRadios(wireless(), async (radios, r) => {
    const orig = structuredClone(radios[0]!);
    radios[0]!.ssids[mainPositions(radios[0])[0]!]!.ssid = 'Renamed';
    await saveWireless(radios[0]!, orig);
    const lost = r.calls.filter(
      (c) =>
        c.object === 'uci' &&
        c.method === 'delete' &&
        !(c.params as { option?: string }).option &&
        !(c.params as { options?: string[] }).options
    );
    assert.deepEqual(lost, [], 'no section is deleted');
    const named = r.calls.filter(
      (c) => c.object === 'uci' && c.method === 'set' && 'ssid' in ((c.params as { values?: object }).values ?? {})
    );
    for (const c of named) {
      const p = c.params as { section: string; values: { ssid: string } };
      assert.equal(p.values.ssid, p.section === 'main_a' ? 'Renamed' : (wireless() as Uci)[p.section]!.ssid);
    }
  }));

test('Wi-Fi Schedule is the tab after IoT Wi-Fi: it lists the networks of all of them', () => {
  assert.deepEqual(
    HUBS['wi-fi-mesh']!.tabs.slice(0, 4).map((t) => t.id),
    ['main-wi-fi', 'guest-wi-fi', 'iot-wi-fi', 'wi-fi-schedule']
  );
});

test('an Adopted AP shows the Gateway network under the message, loaded only when it is opened', () => {
  const lazy = readFileSync('src/components/LazyScreen.svelte', 'utf8');
  assert.match(lazy, /<ManagedByGateway[\s\S]*\{#await import\('\.\/wireless\/ApGatewayNets\.svelte'\)/);
  assert.doesNotMatch(
    readFileSync('src/components/wireless/ApGatewayNets.svelte', 'utf8'),
    /uciSet|uciDelete|uciAdd|type="text"/
  );
});
