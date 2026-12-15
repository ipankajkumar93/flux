import test from 'node:test';
import assert from 'node:assert/strict';
import { nextFreePeerIp, addPeer } from '../src/lib/vpn';
import { createMockRouter } from './helpers/mockRouter';

const KEY = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
const peer = (ip: string) => ({ id: ip, description: '', publicKey: KEY, endpoint: '', allowedIps: [`${ip}/32`] });

// Regression (Phase 3, C-65 Medium, 2026-12-15): the next peer address was peers.length + 2, so after a
// deletion it could equal a live peer's /32, and WireGuard moved that address to the new peer.
test('nextFreePeerIp picks the lowest address no peer or the server uses', () => {
  assert.equal(nextFreePeerIp('10.66.66.1/24', []), '10.66.66.2/32');
  // .2 was deleted; .3 is still live: peers.length + 2 would have reused .3
  assert.equal(nextFreePeerIp('10.66.66.1/24', [peer('10.66.66.3')]), '10.66.66.2/32');
  assert.equal(nextFreePeerIp('10.66.66.1/24', [peer('10.66.66.2'), peer('10.66.66.3')]), '10.66.66.4/32');
  assert.equal(nextFreePeerIp('10.9.0.5/30', [peer('10.9.0.6')]), '', 'subnet full: no guess');
});

test('addPeer refuses an address another peer uses, and malformed input', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        wg0: { '.type': 'interface', proto: 'wireguard', addresses: ['10.66.66.1/24'] },
        p1: { '.type': 'wireguard_wg0', public_key: KEY, allowed_ips: ['10.66.66.3/32'] }
      }
    }
  });
  try {
    await assert.rejects(() => addPeer('wg0', 'Phone', KEY, '10.66.66.3/32'), /already used/);
    await assert.rejects(() => addPeer('wg0', 'Phone', 'not-a-key', '10.66.66.4/32'), /public key/);
    await assert.rejects(() => addPeer('wg0', 'Phone', KEY, '10.66.66.300/32'), /address/);
    assert.ok(!router.calls.some((c) => c.object === 'uci' && c.method === 'add'));
  } finally {
    router.restore();
  }
});
