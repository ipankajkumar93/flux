import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceTarget, withNodeReservations, type FleetControls, type RouterControls } from '../src/lib/fleetControls';
import type { FleetDeviceRow } from '../src/lib/fleet';

const ctl = (owner: string, reservations: RouterControls['reservations']): RouterControls =>
  ({ owner, parental: {}, blocks: {}, bw: {}, flowOffloading: false, reservations });
const row = (over: Partial<FleetDeviceRow>): FleetDeviceRow => ({
  mac: 'AA:00:00:00:00:01', name: '10.77.0.5', ip: '10.77.0.5', online: true, band: '5', signal: 3, kind: 'd-generic',
  reservedIp: null, reserveId: null, draftIp: '', blocked: false, blockId: null, apIp: '192.168.1.2', apName: 'loft-ap',
  vlanId: '—', portLabel: '', linkSpeedMbps: null, downMbps: null, upMbps: null, rxBytes: null, txBytes: null,
  controlAt: { kind: 'node', ip: '192.168.1.2' }, ...over
});

test('static IP + friendly name of a device a Monitored AP routes come from that AP', () => {
  const controls: FleetControls = {
    '192.168.1.1': ctl('192.168.1.1', { 'AA:00:00:00:00:02': { id: 'gw1', mac: 'AA:00:00:00:00:02', ip: '192.168.1.60', name: 'tv' } }),
    '192.168.1.2': ctl('192.168.1.2', {
      'AA:00:00:00:00:01': { id: 'cfg9', mac: 'AA:00:00:00:00:01', ip: '10.77.0.5', name: 'kids-tablet' },
      'AA:00:00:00:00:09': { id: 'cfg8', mac: 'AA:00:00:00:00:09', ip: '10.77.0.9', name: 'old-phone' }
    })
  };
  const gwDevice = row({ mac: 'AA:00:00:00:00:02', name: 'tv', ip: '192.168.1.60', reservedIp: '192.168.1.60', reserveId: 'gw1', controlAt: { kind: 'self' }, apIp: '192.168.1.1' });
  const out = withNodeReservations([row({}), gwDevice], controls, '192.168.1.1');
  const routed = out.find((r) => r.mac === 'AA:00:00:00:00:01')!;
  assert.equal(routed.reservedIp, '10.77.0.5');
  assert.equal(routed.reserveId, 'cfg9', "the AP's DHCP host section, not a Gateway one");
  assert.equal(routed.name, 'kids-tablet', 'auto name replaced by the friendly name kept on the AP');
  assert.deepEqual(out.find((r) => r.mac === 'AA:00:00:00:00:02'), gwDevice, 'Gateway-served devices are untouched');
  const offline = out.find((r) => r.mac === 'AA:00:00:00:00:09')!;
  assert.equal(offline.online, false);
  assert.equal(offline.name, 'old-phone');
  // An offline device reserved only on the AP is still edited on that AP.
  assert.deepEqual(deviceTarget(offline.mac, controls, offline, '192.168.1.1'), { kind: 'node', ip: '192.168.1.2' });
  // The AP keeps this device's name, and a rename is saved there: it wins over any other name (HW-97).
  assert.equal(withNodeReservations([row({ name: 'My Tablet' })], controls, '192.168.1.1')[0].name, 'kids-tablet');
});
