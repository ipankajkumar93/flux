// HIL HW-56: the Setup Wizard's Wi-Fi staging leaves a main SSID that already matches (name, security, password)
// untouched: a password-only wizard run no longer turns on 802.11r / writes FT options on it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { loadWireless, stagePrimarySsidAcrossRadios } from '../src/lib/wireless';

const wl = () => ({
  radio0: { '.type': 'wifi-device', band: '2g', channel: '1', htmode: 'HE20', country: 'IN' },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'IN' },
  a24: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home-24', encryption: 'sae-mixed', key: 'Secret123!abc' },
  a5: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home-5', encryption: 'sae-mixed', key: 'Secret123!abc' }
});
const sets = (r: ReturnType<typeof createMockRouter>) => r.calls.filter((c) => `${c.object}.${c.method}` === 'uci.set' && (c.params as { config?: string }).config === 'wireless');

test('HW-56: an unchanged main SSID gets no write (no 802.11r turned on)', async () => {
  const r = createMockRouter({ uci: { wireless: wl() } });
  try {
    const radios = await loadWireless();
    const r24 = radios.filter((x) => x.band === '24');
    assert.equal(r24.length, 1);
    await stagePrimarySsidAcrossRadios(r24, 'Home-24', 'sae-mixed', 'Secret123!abc', undefined, radios);
    assert.equal(sets(r).filter((c) => (c.params as { section?: string }).section === 'a24').length, 0);
    assert.equal(r.uci.wireless.a24.ieee80211r, undefined);
  } finally {
    r.restore();
  }
});

test('HW-56: a renamed SSID is still written (with the wizard defaults), the other band untouched', async () => {
  const r = createMockRouter({ uci: { wireless: wl() } });
  try {
    const radios = await loadWireless();
    await stagePrimarySsidAcrossRadios(radios, 'Home-24', 'sae-mixed', 'Secret123!abc', undefined, radios);
    assert.equal(r.uci.wireless.a5.ssid, 'Home-24', 'All combined renames the 5 GHz band');
    assert.equal(r.uci.wireless.a5.ieee80211r, '1');
    assert.equal(r.uci.wireless.a24.ieee80211r, undefined, 'the matching 2.4 GHz band is left alone');
  } finally {
    r.restore();
  }
});
