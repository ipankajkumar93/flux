// HIL HW-I2: an AP vif that netifd reports link-down counts as not broadcasting, even when iwinfo
// still answers; "Make this the Gateway" runs the radio check afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { checkWirelessRadioHealth } from '../src/lib/wireless';

const status = {
  radio1: {
    up: true, pending: false, config: { band: '5g', disabled: '0', country: 'IN' },
    interfaces: [
      { section: 'ap5', ifname: 'phy1-ap0', config: { mode: 'ap', ssid: 'Home5' } },
      { section: 'sta', ifname: 'phy1-sta0', config: { mode: 'sta', ssid: 'Uplink' } }
    ]
  }
};
const wireless = { radio1: { '.type': 'wifi-device', band: '5g', country: 'IN' } };

for (const [label, dev, expectDown] of [
  ['carrier down', { up: true, carrier: false }, true],
  ['device down', { up: false, carrier: false }, true],
  ['healthy', { up: true, carrier: true }, false]
] as const) {
  test(`HW-I2: netifd ${label} -> ${expectDown ? 'warning' : 'no warning'} (iwinfo still reports a channel)`, async () => {
    const r = createMockRouter({
      uci: { wireless },
      handlers: {
        'network.wireless.status': () => status,
        'iwinfo.info': () => ({ channel: 36 }),
        'network.device.status': () => ({ 'phy1-ap0': dev, 'phy1-sta0': { up: true, carrier: true } })
      }
    });
    try {
      const w = await checkWirelessRadioHealth(['radio1'], 0);
      if (expectDown) {
        assert.equal(w.length, 1);
        assert.match(w[0] ?? '', /1 of 1 Wi-Fi network not broadcasting \(Home5\)/);
      } else {
        assert.deepEqual(w, []);
      }
    } finally {
      r.restore();
    }
  });
}

test('HW-I2: unreadable network.device status adds no warning (no false alarms)', async () => {
  const r = createMockRouter({
    uci: { wireless },
    handlers: {
      'network.wireless.status': () => status,
      'iwinfo.info': () => ({ channel: 36 }),
      'network.device.status': () => { throw new Error('denied'); }
    }
  });
  try {
    assert.deepEqual(await checkWirelessRadioHealth(['radio1'], 0), []);
  } finally {
    r.restore();
  }
});

test('HW-I2: Make this the Gateway checks this router\'s radios afterwards', () => {
  const s = readFileSync('src/components/beacons/BeaconsStandalone.svelte', 'utf8');
  assert.match(s, /'set_role'[\s\S]*?await load\(\);\s*\/\/[^\n]*\n\s*const warns = await checkLocalRadios\(\)/);
  assert.match(readFileSync('src/lib/meshSync.ts', 'utf8'), /export async function checkLocalRadios\([^)]*\)[^{]*\{\s*const ids = await radioIdsOf\(client\);\s*return ids\.length \? waitForRadiosHealthy\(ids, client\) : \[\];/);
});
