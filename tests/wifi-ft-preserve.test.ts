import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWireless, saveWireless } from '../src/lib/wireless';
import { createMockRouter } from './helpers/mockRouter';

// Regression (Phase 3, C-29 Medium, 2026-12-15): every Wi-Fi save rewrote the 802.11r options
// (ieee80211r, mobility_domain '4f57', ft_over_ds, ft_psk_generate_local) on every SSID of the radio,
// clobbering values set in LuCI on SSIDs the user never touched.
test('saving one SSID keeps the fast-roaming settings of the others', async () => {
  const luciFt = { ieee80211r: '1', mobility_domain: 'abcd', ft_over_ds: '1', ft_psk_generate_local: '0' };
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'VHT80', country: 'DE' },
        home: {
          '.type': 'wifi-iface',
          device: 'radio0',
          mode: 'ap',
          network: 'lan',
          ssid: 'Home',
          encryption: 'psk2',
          key: 'Secret123!'
        },
        work: {
          '.type': 'wifi-iface',
          device: 'radio0',
          mode: 'ap',
          network: 'lan',
          ssid: 'Work',
          encryption: 'psk2',
          key: 'Secret456!',
          ...luciFt
        }
      }
    }
  });
  try {
    const radio = (await loadWireless()).find((r) => r.id === 'radio0')!;
    const edited = { ...radio, ssids: radio.ssids.map((s) => (s.ssid === 'Home' ? { ...s, ssid: 'Home2' } : s)) };
    await saveWireless(edited, radio);
    const work = router.uci.wireless.work;
    for (const [k, v] of Object.entries(luciFt)) assert.equal(work[k], v, `work.${k} untouched`);
    assert.equal(router.uci.wireless.home.ieee80211r, undefined, 'roaming unchanged on Home: not written');

    const turnedOn = { ...edited, ssids: edited.ssids.map((s) => (s.ssid === 'Home2' ? { ...s, roaming: true } : s)) };
    await saveWireless(turnedOn, edited);
    assert.equal(router.uci.wireless.home.ieee80211r, '1', 'a real change is still written');
  } finally {
    router.restore();
  }
});

test('HW-177: refuses to overwrite a field changed outside Flux without leaking passwords', async () => {
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'VHT80', country: 'DE' },
        home: {
          '.type': 'wifi-iface',
          device: 'radio0',
          mode: 'ap',
          network: 'lan',
          ssid: 'Home',
          encryption: 'psk2',
          key: 'Secret123456!'
        }
      }
    }
  });
  try {
    const radio = (await loadWireless()).find((r) => r.id === 'radio0')!;
    // Same SSID name changed in LuCI and in Flux: refuse and show the router's new name.
    router.uci.wireless.home.ssid = 'Home-LuCI';
    const rename = { ...radio, ssids: radio.ssids.map((s) => ({ ...s, ssid: 'Home-Flux' })) };
    await assert.rejects(
      () => saveWireless(rename, radio),
      (e: Error) => /changed outside Flux/i.test(e.message) && e.message.includes('Home-LuCI')
    );
    assert.equal(router.uci.wireless.home.ssid, 'Home-LuCI', 'LuCI rename preserved');

    // Same radio channel changed in LuCI and in Flux: refuse and preserve LuCI's value.
    router.uci.wireless.home.ssid = 'Home';
    router.uci.wireless.radio0.channel = '44';
    const rechan = { ...radio, channel: '149' };
    await assert.rejects(
      () => saveWireless(rechan, radio),
      (e: Error) => /changed outside Flux/i.test(e.message) && e.message.includes('44')
    );
    assert.equal(router.uci.wireless.radio0.channel, '44', 'LuCI channel preserved');

    // Same password changed in LuCI and in Flux: refuse and NEVER echo the secret.
    router.uci.wireless.radio0.channel = '36';
    router.uci.wireless.home.key = 'LuciSecretKey99!';
    const rekey = { ...radio, ssids: radio.ssids.map((s) => ({ ...s, key: 'FluxSecretKey99!' })) };
    await assert.rejects(
      () => saveWireless(rekey, radio),
      (e: Error) =>
        /changed outside Flux/i.test(e.message) &&
        !e.message.includes('LuciSecretKey99!') &&
        !e.message.includes('FluxSecretKey99!')
    );
    assert.equal(router.uci.wireless.home.key, 'LuciSecretKey99!', 'LuCI password preserved');

    // Different fields changed (LuCI set hidden=1, Flux renamed SSID): succeeds and keeps hidden=1.
    router.uci.wireless.home.key = 'Secret123456!';
    router.uci.wireless.home.hidden = '1';
    await saveWireless(rename, radio);
    assert.equal(router.uci.wireless.home.ssid, 'Home-Flux');
    assert.equal(router.uci.wireless.home.hidden, '1', 'unrelated LuCI edit preserved');
  } finally {
    router.restore();
  }
});
