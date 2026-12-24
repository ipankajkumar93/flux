// HIL HW-10: Main Wi-Fi said 40 MHz while the 2.4 GHz radio ran 20 MHz (hostapd 20/40 coexistence:
// "20/40 MHz operation not permitted ... based on overlapping BSSes"). The page now says what runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { liveWidthNote, loadWireless } from '../src/lib/wireless';

test('HW-10: liveWidthNote speaks only when the radio runs narrower than saved', () => {
  assert.match(liveWidthNote({ band: '24', htmode: 'HE40', activeHtmode: 'HE20' }), /Running at 20 MHz: nearby Wi-Fi networks overlap/);
  assert.match(liveWidthNote({ band: '5', htmode: 'VHT160', activeHtmode: 'VHT80' }), /Running at 80 MHz, not 160 MHz/);
  assert.equal(liveWidthNote({ band: '24', htmode: 'HE20', activeHtmode: 'HE20' }), '');
  assert.equal(liveWidthNote({ band: '5', htmode: 'HE80', activeHtmode: 'HE160' }), '', 'wider is not a problem');
  assert.equal(liveWidthNote({ band: '24', htmode: 'HE40', activeHtmode: '' }), '', 'unknown live mode: silent');
  assert.equal(liveWidthNote({ band: '24', htmode: 'auto', activeHtmode: 'HE20' }), '', 'no fixed width set');
});

test('HW-10: loadWireless reads the live htmode from iwinfo and keeps the saved one', async () => {
  const r = createMockRouter({
    uci: { wireless: { radio0: { '.type': 'wifi-device', band: '2g', channel: '6', htmode: 'HE40' }, ap: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'X', encryption: 'psk2', key: 'Secret123!abc' } } },
    handlers: {
      'network.wireless.status': () => ({ radio0: { up: true, pending: false, config: { band: '2g' }, interfaces: [{ section: 'ap', ifname: 'phy0-ap0', config: { mode: 'ap' } }] } }),
      'iwinfo.info': () => ({ channel: 6, txpower: 20, htmode: 'HE20', hwmodes: ['n', 'ax'], htmodes: ['HE20', 'HE40'] })
    }
  });
  try {
    const radio = (await loadWireless()).find((x) => x.id === 'radio0')!;
    assert.equal(radio.activeHtmode, 'HE20');
    assert.equal(radio.savedHtmode, 'HE40');
    assert.match(liveWidthNote(radio), /Running at 20 MHz/);
  } finally {
    r.restore();
  }
});

test('HW-10: the Width field shows the note (status role) next to the selects', () => {
  const s = readFileSync('src/components/wireless/WifiFrequency.svelte', 'utf8');
  assert.match(s, /liveWidthNote\(\{ band: r\.band, htmode: r\.savedHtmode \?\? r\.htmode, activeHtmode: r\.activeHtmode \}\)/);
  assert.match(s, /\{#if liveNote\}<p class="hint live-width" role="status">\{liveNote\}<\/p>\{\/if\}/);
});
