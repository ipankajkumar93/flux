// VPN page helpers split out in U-R5z.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { NetInterfaceStatus } from '../src/lib/lan';
import type { OvpnInstance, WgIface } from '../src/lib/vpn';
import {
  CLIENT_PLACEHOLDER,
  clientRows,
  configNameFromFile,
  fmtHandshake,
  otherPbrIfaces,
  pbrSourceProblem,
  peerConfigFor,
  peerSummary,
  vpnLuciRows
} from '../src/lib/vpnView';

test('handshake age and peer summary', () => {
  assert.equal(fmtHandshake(undefined, 1000), 'no handshake');
  assert.equal(fmtHandshake(970, 1000), '30s ago');
  assert.equal(fmtHandshake(1000 - 600, 1000), '10m ago');
  assert.equal(fmtHandshake(1000 - 7200, 1000), '2h ago');
  assert.equal(fmtHandshake(2000, 1000), '0s ago', 'clock skew never goes negative');
  const p = { id: 'p', description: '', publicKey: '', endpoint: '', allowedIps: ['10.8.0.2/32'] };
  assert.equal(peerSummary(p, 1000), '10.8.0.2/32 · no handshake');
  assert.match(peerSummary({ ...p, rxBytes: 1024, txBytes: 2048 }, 1000), / · ↓.+ ↑.+$/);
});

const wg = (name: string, disabled = false) =>
  ({ id: name, name, role: 'client', disabled, addresses: [], listenPort: '', peers: [] }) as WgIface;

test('client rows and routing choices', () => {
  const rows = clientRows(
    [wg('wgc', true)],
    [{ id: 'o1', name: 'office', role: 'client', enabled: true } as OvpnInstance]
  );
  assert.deepEqual(rows, [
    { kind: 'wg', id: 'wgc', name: 'wgc', sub: 'WireGuard · off', enabled: false },
    { kind: 'ovpn', id: 'o1', name: 'office', sub: 'OpenVPN · on', enabled: true }
  ]);
  const ifs = ['loopback', 'lan', 'wan', 'wgc', 'guest', ''].map((name) => ({ name }) as NetInterfaceStatus);
  assert.deepEqual(
    otherPbrIfaces(ifs, [wg('wgc')], ['wan']).map((i) => i.name),
    ['guest']
  );
  // HW-47: 'wan' is no longer dropped by name; only the live uplink(s) are (they are listed first).
  assert.deepEqual(otherPbrIfaces(ifs, [wg('wgc')], ['wwan']).map((i) => i.name), ['wan', 'guest']);
  assert.equal(pbrSourceProblem(''), 'Choose a valid device IP');
  assert.equal(pbrSourceProblem('nas'), 'Choose a valid device IP');
  assert.equal(pbrSourceProblem('192.168.1.50/32'), '');
});

test('a WireGuard client is listed under the name that was typed, with the id LuCI shows', () => {
  const row = (...descriptions: string[]) =>
    clientRows([{ ...wg('vpnc_hq'), peers: descriptions.map((description) => ({ description })) } as WgIface], [])[0]!;
  assert.deepEqual([row('Head office').name, row('Head office').sub], ['Head office', 'WireGuard · vpnc_hq · on']);
  assert.equal(row('Head office 1', 'Head office 2').name, 'Head office');
  assert.equal(row('Berlin', 'Paris').name, 'vpnc_hq', 'peers with names of their own do not name the connection');
  assert.deepEqual([row('').name, row('').sub], ['vpnc_hq', 'WireGuard · on']);
});

test('QR config only for a key pair made here with a known server key', () => {
  const srv = { ...wg('wg0'), publicKey: 'SRVKEY=', listenPort: '' };
  assert.equal(peerConfigFor(srv, '', '10.8.0.2/32', '1.2.3.4'), '');
  assert.equal(peerConfigFor({ ...srv, publicKey: undefined }, 'PRIV=', '', ''), '');
  const conf = peerConfigFor(srv, 'PRIV=', '10.8.0.2/32', '');
  assert.match(conf, /PRIV=/);
  assert.match(conf, /your-router-ip-or-ddns:51820/);
});

test('misc', () => {
  assert.equal(configNameFromFile('office.OVPN'), 'office');
  assert.equal(configNameFromFile('wg.conf'), 'wg');
  assert.match(CLIENT_PLACEHOLDER.wg, /\[Peer\]/);
  assert.equal(vpnLuciRows('server', 'wireguard').length, 2);
  assert.equal(vpnLuciRows('server', 'openvpn').length, 1);
  assert.equal(vpnLuciRows('vpn-routing', 'wireguard')[0]!.config, '/etc/config/pbr');
});
