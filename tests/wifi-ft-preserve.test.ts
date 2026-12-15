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
