import test from 'node:test';
import assert from 'node:assert/strict';
import { joinNetwork, type ScanResult } from '../src/lib/repeater';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const upstream: ScanResult = {
  ssid: 'Upstream',
  signal: 3,
  locked: true,
  bssid: '11:22:33:44:55:66',
  radio: 'radio0',
  bandLabel: '5 GHz',
  encryption: 'psk2'
};

function router(wireless: Record<string, unknown>) {
  return createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface' } },
      firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
      wireless: { radio0: { '.type': 'wifi-device', band: '5g', channel: '36' }, ...wireless }
    }
  });
}

// Regression (Phase 3, C-25 High, 2026-12-15): the first `mode=sta` interface was reused with its stale
// `disabled=1`/`bssid`, so the join was written but the uplink stayed off or locked to an old BSSID;
// a station used for something else (e.g. mesh backhaul) could be taken over.
test('joinNetwork reuses only the wwan client, clears stale options, and leaves other clients alone', async () => {
  const backhaul = {
    '.type': 'wifi-iface',
    device: 'radio0',
    mode: 'sta',
    network: 'meshbh',
    ssid: 'Backhaul',
    encryption: 'sae',
    key: 'x'
  };
  const r = router({
    bh: { ...backhaul },
    old: {
      '.type': 'wifi-iface',
      device: 'radio0',
      mode: 'sta',
      network: 'wwan',
      ssid: 'OldNet',
      disabled: '1',
      bssid: 'aa:aa:aa:aa:aa:aa'
    }
  });
  try {
    await joinNetwork(upstream, 'UplinkPass1!');
    assert.deepEqual(r.uci.wireless.bh, backhaul, 'other client untouched');
    assert.equal(r.uci.wireless.old.ssid, 'Upstream');
    assert.equal(r.uci.wireless.old.disabled, '0');
    assert.equal(r.uci.wireless.old.bssid, undefined);
  } finally {
    r.restore();
  }
});

// Regression (Phase 3, C-24 High, 2026-12-15): the rollback window was opened, then a failing firewall
// reload made joinNetwork throw, so the screen never started Keep/Revert and the change reverted silently.
test('joinNetwork still returns (with a warning) when the firewall reload fails after apply', async () => {
  const r = router({});
  r.handlers['file.exec'] = () => ubusError(6);
  try {
    const res = await joinNetwork(upstream, 'UplinkPass1!');
    assert.match(res.warning ?? '', /firewall/i);
    assert.ok(
      r.calls.some((c) => c.object === 'uci' && c.method === 'apply'),
      'rollback apply happened'
    );
  } finally {
    r.restore();
  }
});
