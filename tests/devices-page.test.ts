// U-SPLIT: reading the Devices list, and the last good list that makes a revisit instant.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { EMPTY_DEVICES, mergeDevices, readDevices, recallDevices, rememberDevices } from '../src/lib/devicesPage';
import type { FleetDeviceRow } from '../src/lib/fleet';
import { logout } from '../src/lib/ubus';

const row = (draftIp: string) =>
  ({ mac: 'AA:BB:CC:00:00:01', ip: '192.168.1.20', reservedIp: null, draftIp }) as FleetDeviceRow;

test('the last good list is recalled for 5 minutes and forgotten on sign-out', async () => {
  const router = createMockRouter({});
  try {
    const at = Date.now();
    rememberDevices({ ...EMPTY_DEVICES, at });
    assert.equal(recallDevices(at + 60_000)?.at, at);
    assert.equal(recallDevices(at + 5 * 60_000), null, 'too old');
    await logout();
    assert.equal(recallDevices(at + 1), null, 'another person may sign in next');
  } finally {
    router.restore();
  }
});

test('a poll keeps the address being typed; a reload after a save shows the router value', () => {
  const fresh = { ...EMPTY_DEVICES, rows: [row('192.168.1.20')] };
  assert.equal(mergeDevices(fresh, [row('192.168.1.77')], false).rows[0]?.draftIp, '192.168.1.77');
  assert.equal(mergeDevices(fresh, [row('192.168.1.77')], true).rows[0]?.draftIp, '192.168.1.20');
});

test('devices, their block state and limits come from one read', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
        blk: {
          '.type': 'rule',
          name: 'Block: Tablet',
          src: 'lan',
          dest: 'wan',
          src_mac: 'AA:BB:CC:00:00:01',
          target: 'REJECT'
        }
      },
      dhcp: { h1: { '.type': 'host', mac: 'AA:BB:CC:00:00:01', ip: '192.168.1.20', name: 'Tablet' } },
      flux: {},
      wireless: {}
    }
  });
  try {
    const { data, controls } = await readDevices({});
    const tablet = data.rows.find((r) => r.mac.toUpperCase() === 'AA:BB:CC:00:00:01');
    assert.equal(tablet?.name, 'Tablet');
    assert.equal(tablet?.reservedIp, '192.168.1.20');
    assert.equal(tablet?.blocked, true);
    assert.ok(controls[data.gatewayIp], "this router's limits");
    assert.ok(data.at > 0);
  } finally {
    router.restore();
  }
});
