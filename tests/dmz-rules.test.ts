// fw4 works through the forwards in file order: behind a DMZ (every port) nothing gets a packet any more.
import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardsBehindDmz, orderWithDmzLast, routerPortTaken, routerPorts } from '../src/lib/dmzRules';
import {
  addPortForward,
  addRule,
  clearDmz,
  deleteRule,
  loadForwardContext,
  loadPortForwards,
  loadRules,
  repairForwardOrder,
  savePortForward,
  setDmz
} from '../src/lib/firewall';
import { pfFormProblem } from '../src/lib/portForwardView';
import { createMockRouter } from './helpers/mockRouter';

const forward = {
  name: 'Web',
  proto: 'tcp',
  port: '8443',
  destPort: '',
  destIp: '192.168.1.50',
  srcIp: '',
  reflection: true
};
const start = () =>
  createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan' } },
      firewall: {
        lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
        wan: { '.type': 'zone', name: 'wan', network: ['wan'] },
        renew: {
          '.type': 'rule',
          name: 'Allow-DHCP-Renew',
          src: 'wan',
          proto: 'udp',
          dest_port: '68',
          target: 'ACCEPT'
        },
        six: {
          '.type': 'rule',
          name: 'v6',
          src: 'wan',
          proto: 'tcp',
          dest_port: '22',
          target: 'ACCEPT',
          family: 'ipv6'
        },
        inside: {
          '.type': 'rule',
          name: 'to lan',
          src: 'wan',
          dest: 'lan',
          proto: 'tcp',
          dest_port: '99',
          target: 'ACCEPT'
        },
        off: {
          '.type': 'rule',
          name: 'off',
          src: 'wan',
          proto: 'tcp',
          dest_port: '98',
          target: 'ACCEPT',
          enabled: '0'
        },
        vpn: { '.type': 'rule', name: 'WireGuard', src: 'wan', proto: 'udp', dest_port: '51820', target: 'ACCEPT' }
      }
    }
  });

test('a forward made while a DMZ is on stands before it, and so does an edited one', async () => {
  const router = start();
  try {
    await setDmz('192.168.1.60');
    await addPortForward(forward);
    const kinds = () =>
      Object.values(router.uci.firewall!)
        .filter((s) => s['.type'] === 'redirect')
        .map((s) => s.name);
    assert.deepEqual(kinds(), ['Web', 'Router: WireGuard', 'DMZ']);
    assert.deepEqual(Object.keys(router.uci.firewall!).slice(0, 3), ['lan', 'wan', 'renew'], 'nothing else moves');
    assert.deepEqual((await loadForwardContext()).dead, []);

    // Made in LuCI: behind the DMZ.
    router.uci.firewall!.late = {
      '.type': 'redirect',
      name: 'Late',
      src: 'wan',
      src_dport: '81',
      dest_ip: '192.168.1.51'
    };
    assert.deepEqual((await loadForwardContext()).dead, ['late']);
    await repairForwardOrder();
    assert.deepEqual(kinds(), ['Web', 'Late', 'Router: WireGuard', 'DMZ']);
    assert.ok(router.calls.some((c) => c.method === 'apply' && c.params.rollback === true));

    router.uci.firewall!.later = {
      '.type': 'redirect',
      name: 'Later',
      src: 'wan',
      src_dport: '82',
      dest_ip: '192.168.1.51'
    };
    await savePortForward((await loadPortForwards()).find((p) => p.name === 'Later')!);
    assert.deepEqual(kinds(), ['Web', 'Late', 'Later', 'Router: WireGuard', 'DMZ']);
  } finally {
    router.restore();
  }
});

test('order: file order counts, not the order of the reply; nothing to do gives null', () => {
  const r = (name: string, index: number, more = {}) => ({
    '.type': 'redirect',
    '.index': index,
    name,
    src_dport: '1',
    ...more
  });
  const dmz = (index: number, more = {}) => ({
    '.type': 'redirect',
    '.index': index,
    name: 'DMZ',
    proto: 'all',
    ...more
  });
  assert.deepEqual(orderWithDmzLast({ b: r('b', 2), d: dmz(1), a: r('a', 0) }), ['a', 'b', 'd']);
  assert.equal(orderWithDmzLast({ d: dmz(2), a: r('a', 0) }), null);
  assert.equal(orderWithDmzLast({ a: r('a', 0) }), null);
  assert.deepEqual(forwardsBehindDmz({ b: r('b', 2), d: dmz(1), a: r('a', 0) }), ['b']);
  assert.deepEqual(
    forwardsBehindDmz({ b: r('b', 2), d: dmz(1, { enabled: '0' }) }),
    [],
    'a DMZ that is off takes nothing'
  );
  assert.deepEqual(
    forwardsBehindDmz({ b: r('b', 2, { enabled: '0' }), d: dmz(1) }),
    [],
    'a paused forward is not dead'
  );
});

test('the ports the router itself opens to the internet are known', async () => {
  const router = start();
  try {
    const { routerPorts: open } = await loadForwardContext();
    assert.deepEqual(open, [{ name: 'WireGuard', port: '51820', proto: ['udp'] }]);
    assert.equal(routerPortTaken(open, '51000-52000', 'udp')?.name, 'WireGuard');
    assert.equal(routerPortTaken(open, '51820', 'tcp udp')?.name, 'WireGuard');
    assert.equal(routerPortTaken(open, '51820', 'tcp'), null);
    assert.equal(routerPortTaken(open, '51821', 'udp'), null);
  } finally {
    router.restore();
  }
  const any = { '.type': 'rule', name: 'Admin', src: 'wan', dest_port: '443 8000-8010', target: 'accept' };
  assert.deepEqual(
    routerPorts({ any }, 'wan').map((p) => [p.port, p.proto.length]),
    [
      ['443', 2],
      ['8000-8010', 2]
    ]
  );
});

test('a forward to something that is no device at home is refused, an old one can still be switched off', async () => {
  const router = start();
  try {
    for (const [ip, why] of [
      ['192.168.1.1', /address of this router/],
      ['203.0.113.9', /outside your home/],
      ['192.168.1.255', /broadcast/]
    ] as const)
      await assert.rejects(() => addPortForward({ ...forward, destIp: ip }), why);
    assert.ok(!router.calls.some((c) => c.method === 'add'));
    router.uci.firewall!.old = { '.type': 'redirect', name: 'Old', src: 'wan', src_dport: '83', dest_ip: '10.9.9.9' };
    const old = (await loadPortForwards())[0]!;
    await savePortForward({ ...old, enabled: false });
    assert.equal(router.uci.firewall!.old.enabled, '0');
    await assert.rejects(() => savePortForward({ ...old, destIp: '10.9.9.8' }), /outside your home/);
  } finally {
    router.restore();
  }
});

test('port ranges: the internal range is one port or as long as the external one', () => {
  const f = (port: string, destPort: string) => pfFormProblem({ destIp: '192.168.1.5', port, destPort, srcIp: '' });
  assert.equal(f('5000-5010', '6000-6010'), '');
  assert.equal(f('5000-5010', ''), '');
  assert.equal(f('5000-5010', '6000'), '');
  assert.match(f('5000-5010', '6000-6005'), /as long as/);
  assert.match(f('5000', '6000-6005'), /as long as/);
});

test('the router keeps the ports it has open itself while a DMZ is on', async () => {
  const router = start();
  const fw = () => router.uci.firewall!;
  const redirects = () => Object.keys(fw()).filter((id) => fw()[id]!['.type'] === 'redirect');
  try {
    // A DMZ from LuCI: it takes the port of the VPN server.
    fw().luci = { '.type': 'redirect', name: 'DMZ', src: 'wan', proto: 'all', target: 'DNAT', dest_ip: '192.168.1.60' };
    assert.deepEqual(
      (await loadForwardContext()).lost.map((p) => p.name),
      ['WireGuard']
    );
    await repairForwardOrder();
    assert.deepEqual(redirects(), ['dmz_keep_51820', 'luci']);
    const { '.type': _type, '.name': _name, ...keep } = fw().dmz_keep_51820!;
    assert.deepEqual(keep, {
      name: 'Router: WireGuard',
      src: 'wan',
      src_dport: '51820',
      proto: ['udp'],
      target: 'DNAT',
      family: 'ipv4',
      reflection: '0'
    });
    assert.ok(!('dest_ip' in keep), 'without a device fw4 sends it to the router');
    assert.deepEqual((await loadForwardContext()).lost, []);
    assert.deepEqual(await loadPortForwards(), [], 'no forward of the user');

    // A port opened later, and closed again.
    const rule = {
      name: 'Admin',
      src: 'wan',
      dest: '',
      proto: 'tcp',
      destPort: '8443',
      target: 'ACCEPT' as const,
      enabled: true,
      srcMac: '',
      srcIp: '',
      srcPort: ''
    };
    await addRule(rule);
    assert.deepEqual(redirects(), ['dmz_keep_51820', 'dmz_keep_8443', 'luci']);
    await deleteRule((await loadRules()).find((r) => r.name === 'Admin')!.id);
    assert.deepEqual(redirects(), ['dmz_keep_51820', 'luci']);

    // A forward of the user for such a port comes first: chosen on purpose.
    await addPortForward({ ...forward, proto: 'udp', port: '51820' });
    assert.equal(fw()[redirects()[0]!]!.name, 'Web');
    assert.deepEqual((await loadForwardContext()).lost, []);
    await clearDmz();
    assert.equal(redirects().length, 1, 'without a DMZ nothing of it stays');
  } finally {
    router.restore();
  }
});
