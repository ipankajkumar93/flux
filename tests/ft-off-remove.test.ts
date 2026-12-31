// U-FT-OFF-REMOVE (user request 2026-12-24): Main Wi-Fi "Fast roaming (802.11r)" and Mesh "Seamless roaming" write
// the same 802.11r options; turning either off now removes them (HW-55 rule), never `ieee80211r '0'`. Config Health
// treats unset as off. The demo agrees with itself (no false "set only on networks that are turned off" hint), and
// both screens describe the relation in the same words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditRouterSnapshot, type RouterRawSnapshot } from '../src/lib/audit';
import { mockCall } from '../src/lib/mockUbus';
import { FT_OPTION_KEYS, fastRoamingOptions, loadWireless, saveWireless } from '../src/lib/wireless';
import { createMockRouter } from './helpers/mockRouter';

// What Flux writes for 802.11r on; ft_psk_generate_local is never written (U-FT-KEYHOLDER) but an old one is removed.
// Nor is a roaming code: OpenWrt makes it from the name (roamCode.ts).
const FT = { ieee80211r: '1', ft_over_ds: '0' };
const OLD_FT = { ieee80211r: '1', mobility_domain: '4f57', ft_over_ds: '0', ft_psk_generate_local: '1' };

test('fastRoamingOptions: on = the 2 FT options; off/open = nothing to write', () => {
  assert.deepEqual(fastRoamingOptions('sae-mixed', true), FT);
  assert.deepEqual(fastRoamingOptions('sae-mixed', false), {});
  assert.deepEqual(fastRoamingOptions('none', true), {});
  assert.deepEqual([...FT_OPTION_KEYS], Object.keys(OLD_FT), 'off removes all four, incl. an old ft_psk_generate_local');
});

test('Main Wi-Fi: turning Fast roaming off removes every 802.11r option (no "0")', async () => {
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'VHT80', country: 'DE' },
        home: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'psk2', key: 'Secret123!', ...OLD_FT }
      }
    }
  });
  try {
    const radio = (await loadWireless()).find((r) => r.id === 'radio0')!;
    assert.equal(radio.ssids[0]!.roaming, true);
    await saveWireless({ ...radio, ssids: radio.ssids.map((s) => ({ ...s, roaming: false })) }, radio);
    for (const k of FT_OPTION_KEYS) assert.equal(router.uci.wireless.home[k], undefined, `${k} removed`);
    const off = (await loadWireless()).find((r) => r.id === 'radio0')!;
    assert.equal(off.ssids[0]!.roaming, false, 'reads back as off');
    await saveWireless({ ...off, ssids: off.ssids.map((s) => ({ ...s, roaming: true })) }, off);
    for (const [k, v] of Object.entries(FT)) assert.equal(router.uci.wireless.home[k], v, `${k} back on`);
    assert.equal(router.uci.wireless.home.mobility_domain, undefined, 'OpenWrt makes the code from the name');
    assert.equal(router.uci.wireless.home.ft_psk_generate_local, undefined, 'not written back (OpenWrt default per security type)');
  } finally {
    router.restore();
  }
});

test('Config Health: Fast roaming off on the Gateway is found whether unset or "0"', () => {
  const snap = (extra: Record<string, string>): RouterRawSnapshot => ({
    ip: '192.168.1.1',
    name: 'OpenWrt',
    role: 'gateway',
    profileRev: 'r',
    wireless: {
      radio0: { '.type': 'wifi-device', band: '5g', country: 'US' },
      default_radio0: { '.type': 'wifi-iface', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'sae-mixed', key: 'LongEnoughKey123!', ...extra }
    }
  } as RouterRawSnapshot);
  const ctx = { gatewayIp: '192.168.1.1', gatewayCountry: 'US', gatewayProfileRev: 'r', hasAdoptedBeacons: true };
  const has = (extra: Record<string, string>) => auditRouterSnapshot(snap(extra), ctx).findings.some((f) => f.ruleId === 'fast-roaming-off');
  assert.equal(has({}), true, 'unset = off (C-54)');
  assert.equal(has({ ieee80211r: '0' }), true);
  assert.equal(has({ ieee80211r: '1' }), false);
});

test('demo: Seamless roaming and the networks agree; turning it off removes 802.11r', async () => {
  const st = (await mockCall('flux.mesh', 'status', {})) as { roaming: boolean; roaming_active: boolean };
  assert.equal(st.roaming, true);
  assert.equal(st.roaming_active, true, 'no false "turned off networks only" hint in the demo');
  try {
    await mockCall('flux.mesh', 'set_roaming', { enable: false });
    const w = ((await mockCall('uci', 'get', { config: 'wireless' })) as { values: Record<string, Record<string, unknown>> }).values;
    assert.equal(w.default_radio0?.ieee80211r, undefined);
    assert.equal(((await mockCall('flux.mesh', 'status', {})) as { roaming_active: boolean }).roaming_active, false);
  } finally {
    await mockCall('flux.mesh', 'set_roaming', { enable: true });
  }
  assert.equal(((await mockCall('flux.mesh', 'status', {})) as { roaming_active: boolean }).roaming_active, true);
});

test('same words in both places', () => {
  const main = readFileSync('src/components/wireless/WifiSsidAccess.svelte', 'utf8');
  const mesh = readFileSync('public/plugins/mesh/mesh.js', 'utf8');
  assert.match(main, /Mesh Wi-Fi → Seamless roaming turns this on for all main Wi-Fi networks, plus 802\.11k\/v and steering\./);
  assert.match(mesh, /Turns on Fast roaming \(802\.11r\) for all main Wi-Fi networks, plus 802\.11k\/v and steering\./);
  assert.match(mesh, /Seamless roaming is set only on Wi-Fi networks that are turned off\. Turn it off and on again to apply it to the networks in use\./);
});
