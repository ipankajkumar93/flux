// HIL HW-3: a country change in one band panel goes to every radio (global regdomain), and clearing it
// deletes the option only where it is set (no swallowed delete errors).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { loadWireless, saveWireless } from '../src/lib/wireless';

const wl = (c0?: string, c1?: string) => ({
  radio0: { '.type': 'wifi-device', band: '2g', channel: '1', htmode: 'HE20', ...(c0 ? { country: c0 } : {}) },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', ...(c1 ? { country: c1 } : {}) },
  home: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'psk2', key: 'Secret123!abc' }
});

test('HW-3: setting the country on the 5 GHz panel sets it on every radio', async () => {
  const r = createMockRouter({ uci: { wireless: wl(undefined, 'US') } });
  try {
    const radio = (await loadWireless()).find((x) => x.id === 'radio1')!;
    await saveWireless({ ...radio, country: 'in' }, radio);
    assert.equal(r.uci.wireless.radio1.country, 'IN');
    assert.equal(r.uci.wireless.radio0.country, 'IN', 'the other radio follows');
  } finally {
    r.restore();
  }
});

test('HW-3: clearing the country deletes it only where it is set, and an unchanged country is not touched', async () => {
  const r = createMockRouter({ uci: { wireless: wl(undefined, 'US') } });
  try {
    const radio = (await loadWireless()).find((x) => x.id === 'radio1')!;
    await saveWireless({ ...radio, country: '' }, radio);
    assert.equal(r.uci.wireless.radio1.country, undefined);
    const dels = r.calls.filter((c) => `${c.object}.${c.method}` === 'uci.delete' && (c.params as { option?: string }).option === 'country');
    assert.deepEqual(dels.map((c) => (c.params as { section: string }).section), ['radio1'], 'no delete on radio0, which had no country');
  } finally {
    r.restore();
  }
  const r2 = createMockRouter({ uci: { wireless: wl('DE', 'US') } });
  try {
    const radio = (await loadWireless()).find((x) => x.id === 'radio1')!;
    await saveWireless({ ...radio, channel: '40' }, radio);
    assert.equal(r2.uci.wireless.radio0.country, 'DE', 'a channel change leaves the countries alone');
  } finally {
    r2.restore();
  }
});
