// U-UI-HONEST: a screen never presents "not read" as "nothing wrong" or "nothing here".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scannedLabel, wasScanned } from '../src/lib/configHealthView';
import type { WifiRadio } from '../src/lib/wireless';
import { bandOnlyNetworks } from '../src/lib/wirelessView';
import { firmwareFacts } from '../src/lib/software';
import { HUBS, QUICK_PAGES } from '../src/lib/nav';

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const router = (authenticated: boolean, reachable = true) => ({ authenticated, reachable });

test('Config Health counts only the routers it really read', () => {
  assert.equal(scannedLabel([]), '0');
  assert.equal(scannedLabel([router(true), router(true)]), '2');
  assert.equal(scannedLabel([router(true), router(false), router(false)]), '1 of 3');
  assert.equal(scannedLabel([router(true), router(true, false)]), '1 of 2', 'signed in but not answering');
  assert.equal(wasScanned(router(false)), false);
});

test('Software: the firmware line has no stray dots when a value is missing', () => {
  assert.equal(
    firmwareFacts({ target: 'mediatek/filogic', kernel: '6.12.1' }, 2048),
    'mediatek/filogic · 6.12.1 · 2.0 MB free storage'
  );
  assert.equal(firmwareFacts(null, 1024), '1.0 MB free storage');
  assert.equal(firmwareFacts({ target: '', kernel: '6.12.1' }, null), '6.12.1');
  assert.equal(firmwareFacts(null, null), '');
});

test('Search calls every tabbed page by the name on its tab', () => {
  for (const hub of Object.values(HUBS)) {
    for (const tab of hub.tabs) {
      const page = QUICK_PAGES.find((p) => p.id === tab.id);
      assert.ok(page?.label.startsWith(tab.label), `${tab.id}: "${page?.label}" does not start with "${tab.label}"`);
    }
  }
});

test('Unified Wi-Fi also lists the networks that only some bands broadcast', () => {
  const net = (ssid: string, mode = 'ap', disabled = false) => ({ ssid, mode, disabled, encryption: 'sae' });
  const radio = (bandLabel: string, ssids: ReturnType<typeof net>[]) => ({ bandLabel, disabled: false, ssids });
  const radios = [
    radio('2.4 GHz', [net('Home'), net('Old', 'ap', true)]),
    radio('5 GHz', [net('Upstream', 'sta'), net('Home'), net('Fast')])
  ] as unknown as WifiRadio[];
  assert.deepEqual(
    bandOnlyNetworks(radios).map((n) => [n.name, n.band, n.radio, n.ssid, n.off]),
    [
      ['Old', '2.4 GHz', 0, 1, true],
      ['Fast', '5 GHz', 1, 2, false]
    ],
    'not the shared one, not the uplink; the indexes open the right tab'
  );
});

test('Main Wi-Fi: unified networks, the form that adds one, then separate names per band (user, 2026-12-26)', () => {
  const s = src('components/wireless/WifiAllBands.svelte');
  const at = ['<WifiSharedList ', "'wireless.addUnifiedWiFi'", '<WifiBandNetworks '].map((x) => s.indexOf(x));
  assert.ok(at[0]! > 0 && at[0]! < at[1]! && at[1]! < at[2]!, at.join(' < '));
});

test('A failed read on an AP tab or in Config Health offers Retry', () => {
  for (const p of [
    'components/apDetail/ApNetworkTab',
    'components/apDetail/ApFirewallTab',
    'components/apDetail/ApSoftwareTab',
    'screens/ConfigHealth'
  ]) {
    assert.match(src(`${p}.svelte`), /<LoadFailed\s/, p);
  }
});
