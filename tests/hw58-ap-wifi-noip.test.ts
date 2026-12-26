// HIL HW-58 (Monitored AP column, 2026-12-24): a Wi-Fi station associated to R2 (iw station dump / hostapd
// get_clients) did not appear in R2's Devices list, because R2 never learnt its address (the Gateway leases it;
// R2 hands out none) and resolveClients dropped every client without an IP. The Devices list now asks for
// associated stations without an address too ("No address yet"); other callers (DMZ / port-forward / VPN
// pickers that need an IP) keep the old contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTopologyScope, resolveClients } from '../src/lib/clients';
import { fixture } from './helpers/fixture';

const scope = buildTopologyScope(fixture({
  devStatus: { 'br-lan': { macaddr: '02:00:00:00:00:01' } },
  ifaceDump: { interface: [{ interface: 'lan', l3_device: 'br-lan', device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.2', mask: 24 }] }] },
  wifiIfaces: ['phy0-ap0']
}));
const base = {
  hints: { 'AA:00:00:00:00:02': { name: 'known-phone', ipaddrs: ['192.168.1.150'] } },
  leases: { dhcp_leases: [], dhcp6_leases: [] },
  assoc: {
    '02:48:11:00:00:D3': { band: '24' as const, signal: 3, signalDbm: -48, ifname: 'phy0-ap0' },
    'AA:00:00:00:00:02': { band: '24' as const, signal: 2, signalDbm: -61, ifname: 'phy0-ap0' },
    // the router's own MAC never becomes a client row
    '02:00:00:00:00:01': { band: '24' as const, signal: 4, signalDbm: -30, ifname: 'phy0-ap0' }
  },
  wifiOk: true,
  arp: [],
  arpOk: false,
  scope
};

test('HW-58: Devices lists an associated Wi-Fi station without an address, on its band', () => {
  const out = resolveClients({ ...base, includeUnaddressedWifi: true });
  const noIp = out.find((c) => c.mac === '02:48:11:00:00:D3');
  assert.ok(noIp, 'the associated station is listed');
  assert.equal(noIp.ip, '');
  assert.equal(noIp.band, '24');
  assert.equal(noIp.signalDbm, -48);
  assert.equal(noIp.ifname, 'phy0-ap0');
  assert.equal(noIp.name, '02:48:11:00:00:D3', 'named by its MAC until a name is known');
  assert.equal(out.find((c) => c.mac === 'AA:00:00:00:00:02')?.ip, '192.168.1.150', 'addressed station unchanged');
  assert.equal(out.some((c) => c.mac === '02:00:00:00:00:01'), false, 'not the router itself');
});

test('HW-58: without the option (pickers that need an IP) stations without an address stay out', () => {
  const out = resolveClients(base);
  assert.deepEqual(out.map((c) => c.mac), ['AA:00:00:00:00:02']);
  assert.ok(out.every((c) => c.ip), 'every picker entry has an address');
});

test('HW-58: a client without an address that is not associated here is still not listed', () => {
  const out = resolveClients({ ...base, assoc: {}, includeUnaddressedWifi: true });
  assert.equal(out.some((c) => c.mac === '02:48:11:00:00:D3'), false);
});
