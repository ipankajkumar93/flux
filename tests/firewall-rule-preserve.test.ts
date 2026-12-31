import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRules, saveRule } from '../src/lib/firewall';
import { createMockRouter } from './helpers/mockRouter';

// Regression (Phase 3, C-62 High, 2026-12-15): protocol lists were collapsed ('udp icmp' -> 'udp') and
// list-valued src_mac/src_ip were joined into one invalid value, then written back on every save; even
// toggling a LuCI rule on/off silently changed what it matched.
test('saveRule keeps fields the user did not change exactly as stored', async () => {
  const rule = {
    '.type': 'rule',
    name: 'Allow-DNS-ICMP',
    src: 'lan',
    dest: 'wan',
    target: 'ACCEPT',
    proto: ['udp', 'icmp'],
    dest_port: '53',
    src_mac: ['AA:BB:CC:00:00:01', 'AA:BB:CC:00:00:02']
  };
  const router = createMockRouter({
    uci: { firewall: { r1: { ...rule } } },
    handlers: { 'file.exec': () => ({ code: 0 }) }
  });
  try {
    const loaded = (await loadRules()).find((r) => r.id === 'r1')!;
    await saveRule({ ...loaded, enabled: false });
    assert.deepEqual(router.uci.firewall.r1.proto, ['udp', 'icmp']);
    assert.deepEqual(router.uci.firewall.r1.src_mac, rule.src_mac);
    assert.equal(router.uci.firewall.r1.enabled, '0');

    await saveRule({ ...loaded, enabled: true, destPort: '53 5353' });
    assert.equal(router.uci.firewall.r1.dest_port, '53 5353');
    assert.deepEqual(router.uci.firewall.r1.proto, ['udp', 'icmp'], 'still untouched');

    await saveRule({ ...loaded, srcMac: '' });
    assert.equal(router.uci.firewall.r1.src_mac, undefined, 'a field the user cleared is removed');
  } finally {
    router.restore();
  }
});

test('HW-121: several addresses or ports are written with spaces, a comma makes fw4 skip the whole rule', async () => {
  const router = createMockRouter({ uci: { firewall: { r: { '.type': 'rule', name: 'r', src: 'lan', dest: 'wan', target: 'DROP', src_ip: ['10.0.0.1', '10.0.0.2'] } } } });
  try {
    const [loaded] = await loadRules();
    await saveRule({ ...loaded!, srcIp: `${loaded!.srcIp}, 10.0.0.3`, destPort: '80,443', srcMac: 'aa:bb:cc:dd:ee:01;aa:bb:cc:dd:ee:02' });
    const set = router.calls.filter((c) => c.method === 'set').at(-1)?.params?.values as Record<string, string>;
    assert.equal(set.src_ip, '10.0.0.1 10.0.0.2 10.0.0.3');
    assert.equal(set.dest_port, '80 443');
    assert.equal(set.src_mac, 'AA:BB:CC:DD:EE:01 AA:BB:CC:DD:EE:02');
  } finally {
    router.restore();
  }
});
