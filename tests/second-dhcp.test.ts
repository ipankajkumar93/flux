// LAN-06: a second DHCP server on the network is named in Config Health (flux.monitor dhcp_servers → dhcp-ask).
// The helper itself with OpenWrt's real tools: scripts/test/dhcp-ask-checks.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runFleetConfigAudit } from '../src/lib/audit';
import { UbusError } from '../src/lib/ubus';
import { createMockRouter } from './helpers/mockRouter';

async function audit(answer: () => unknown, agent = false) {
  let asked = 0;
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ignore: agent ? '1' : '0' } }
    },
    handlers: {
      'flux.mesh.status': () =>
        agent ? { role: 'agent', mode: 'adopt', gateway_ip: '192.168.1.9' } : { role: 'controller' },
      'flux.mesh.nodes': () => ({ nodes: [] }),
      'system.board': () => ({ hostname: 'Gateway' }),
      'flux.monitor.dhcp_servers': () => {
        asked++;
        return answer();
      }
    }
  });
  try {
    const report = await runFleetConfigAudit();
    return {
      found: report.findings.filter((f) => f.ruleId === 'second-dhcp-server'),
      reachable: report.routers[0]?.reachable,
      asked
    };
  } finally {
    router.restore();
  }
}

test('LAN-06: another DHCP server is named with its address and network, without a fix button', async () => {
  const { found } = await audit(() => ({
    available: true,
    servers: [
      { network: 'lan', ip: '192.168.1.2' },
      { network: 'guest', ip: '192.168.9.7' }
    ]
  }));
  assert.deepEqual(
    found.map((f) => f.title),
    ['Another DHCP server on "lan": 192.168.1.2', 'Another DHCP server on "guest": 192.168.9.7']
  );
  assert.equal(new Set(found.map((f) => f.id)).size, 2);
  for (const f of found) assert.deepEqual([f.severity, f.fixable], ['warning', false]);
});

test('LAN-06: nothing is claimed without a clear answer', async () => {
  for (const reply of [
    { available: true, servers: [] },
    { available: false, servers: [] },
    {},
    { servers: [{ network: 'lan', ip: '<b>x</b>' }] }
  ]) {
    const r = await audit(() => reply);
    assert.deepEqual([r.found, r.asked, r.reachable], [[], 1, true], JSON.stringify(reply));
  }
  const denied = await audit(() => {
    throw new UbusError(6, 'denied'); // read-only sign-in
  });
  assert.deepEqual([denied.found, denied.reachable], [[], true]);
});

test('LAN-06: an adopted access point does not ask: it is not meant to hand out addresses', async () => {
  assert.equal((await audit(() => ({ servers: [{ network: 'lan', ip: '192.168.1.1' }] }), true)).asked, 0);
});

test('LAN-06: the router side is shipped, listed and allowed for full sign-ins only', () => {
  const read = (f: string) => readFileSync(f, 'utf8');
  assert.match(read('openwrt/files/usr/libexec/rpcd/flux.monitor'), /"dhcp_servers":\{\}/, 'no arguments');
  assert.match(read('openwrt/Makefile'), /INSTALL_BIN\) \.\/files\/usr\/libexec\/flux\/dhcp-ask/);
  const acl = JSON.parse(read('openwrt/files/usr/share/rpcd/acl.d/flux.json'));
  assert.ok(acl.flux.write.ubus['flux.monitor'].includes('dhcp_servers'));
  assert.ok(!JSON.stringify(acl['flux-readonly']).includes('dhcp_servers'));
});
