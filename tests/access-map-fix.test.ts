// U-TD9c: Access Map zone purposes on router (`flux.zone_purpose`) + rollback-protected Fix actions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMismatchFix,
  importBrowserPurposes,
  loadZonePurposes,
  findSameRule,
  planMismatchFix,
  routerServiceRules,
  saveZonePurpose,
  zonePurposeSectionId
} from '../src/lib/accessMapFix';
import { readFileSync } from 'node:fs';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { setVerifiedConfirmTiming } from '../src/lib/confirm';

test('zonePurposeSectionId sanitizes zone names and planMismatchFix refuses locking out lan input', () => {
  assert.equal(zonePurposeSectionId('Guest-WiFi'), 'zp_guest_wifi');
  assert.equal(planMismatchFix({ zone: 'lan', code: 'reaches-router', severity: 'warn' }), null);
  assert.ok(planMismatchFix({ zone: 'guest', code: 'reaches-router', severity: 'warn' }));
  assert.ok(planMismatchFix({ zone: 'guest', code: 'reaches-other', severity: 'crit', other: 'lan' }));
  assert.ok(planMismatchFix({ zone: 'guest', code: 'no-isolation', severity: 'warn', other: 'Guest' }));
  assert.equal(planMismatchFix({ zone: 'guest', code: 'open-from-internet', severity: 'crit' }), null);
});

test('saveZonePurpose, loadZonePurposes, and importBrowserPurposes persist in flux.zone_purpose', async () => {
  const router = createMockRouter({ uci: { flux: {} } });
  try {
    await importBrowserPurposes({ guest: 'guests', iot: 'smart-home' });
    const loaded = await loadZonePurposes();
    assert.equal(loaded.fromBrowser, false);
    assert.deepEqual(loaded.purposes, { guest: 'guests', iot: 'smart-home' });

    await saveZonePurpose('guest', 'kids');
    assert.equal(router.uci.flux.zp_guest?.purpose, 'kids');

    await saveZonePurpose('guest', undefined);
    assert.equal(router.uci.flux.zp_guest, undefined);

    await assert.rejects(() => saveZonePurpose('bad zone', 'guests'), /Invalid firewall zone/);
  } finally {
    router.restore();
  }
});

test('applyMismatchFix adds REJECT rule, restricts non-lan router input, and enables Wi-Fi isolation', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        z_guest: { '.type': 'zone', name: 'guest', input: 'ACCEPT', forward: 'REJECT' }
      },
      wireless: {
        w_guest: { '.type': 'wifi-iface', mode: 'ap', ssid: 'GuestNet', isolate: '0' }
      }
    }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    const mBlock = { zone: 'guest', code: 'reaches-other' as const, severity: 'crit' as const, other: 'lan' };
    await applyMismatchFix(mBlock, planMismatchFix(mBlock)!);
    assert.ok(
      Object.values(router.uci.firewall).some(
        (s) => s['.type'] === 'rule' && s.src === 'guest' && s.dest === 'lan' && s.target === 'REJECT'
      )
    );

    const mRouter = { zone: 'guest', code: 'reaches-router' as const, severity: 'warn' as const };
    await applyMismatchFix(mRouter, planMismatchFix(mRouter)!, undefined, '192.168.1.1');
    assert.equal(router.uci.firewall.z_guest?.input, 'REJECT');
    assert.ok(Object.values(router.uci.firewall).some((s) => s.dest_port === '67-68' && s.target === 'ACCEPT'));
    assert.ok(Object.values(router.uci.firewall).some((s) => s.dest_port === '53' && s.target === 'ACCEPT'));

    const mIso = { zone: 'guest', code: 'no-isolation' as const, severity: 'warn' as const, other: 'GuestNet' };
    await applyMismatchFix(mIso, planMismatchFix(mIso)!);
    assert.equal(router.uci.wireless.w_guest?.isolate, '1');
  } finally {
    router.restore();
  }
});

const ifaceDump = (ifaces: { name: string; ip: string }[]) => ({
  'network.interface.dump': () => ({
    interface: ifaces.map((i) => ({
      interface: i.name,
      up: true,
      proto: 'static',
      'ipv4-address': [{ address: i.ip, mask: 24 }],
      'ipv6-address': []
    }))
  })
});

test('restrict-router: IPv6 keeps working (DHCPv6 + ICMPv6), and re-applying adds nothing', async () => {
  const router = createMockRouter({
    uci: { firewall: { z_guest: { '.type': 'zone', name: 'guest', input: 'ACCEPT', network: ['guest'] } } },
    handlers: ifaceDump([
      { name: 'lan', ip: '192.168.1.1' },
      { name: 'guest', ip: '192.168.3.1' }
    ])
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    const m = { zone: 'guest', code: 'reaches-router' as const, severity: 'warn' as const };
    const plan = planMismatchFix(m)!;
    assert.equal(plan.steps.length, 5, 'every change is listed before confirming');
    assert.deepEqual(await applyMismatchFix(m, plan, undefined, '192.168.1.1'), { applied: true });
    const rules = Object.values(router.uci.firewall).filter((s) => s['.type'] === 'rule');
    assert.equal(rules.length, 4);
    assert.ok(rules.some((r) => r.dest_port === '547' && r.family === 'ipv6'));
    const icmp = rules.find((r) => r.proto === 'icmp');
    assert.equal(icmp?.family, 'ipv6');
    assert.ok((icmp?.icmp_type as string[]).includes('neighbour-solicitation'));

    const before = router.calls.length;
    assert.deepEqual(await applyMismatchFix(m, plan, undefined, '192.168.1.1'), { applied: false });
    assert.equal(Object.values(router.uci.firewall).filter((s) => s['.type'] === 'rule').length, 4, 'no duplicates');
    assert.ok(!router.calls.slice(before).some((c) => c.method === 'apply'), 'nothing to apply');
  } finally {
    router.restore();
  }
});

test('restrict-router refuses the zone this browser is connected through (any zone, not only lan)', async () => {
  const router = createMockRouter({
    uci: { firewall: { z_mgmt: { '.type': 'zone', name: 'mgmt', input: 'ACCEPT', network: ['mgmt'] } } },
    handlers: ifaceDump([{ name: 'mgmt', ip: '10.0.0.1' }])
  });
  try {
    const m = { zone: 'mgmt', code: 'reaches-router' as const, severity: 'warn' as const };
    await assert.rejects(() => applyMismatchFix(m, planMismatchFix(m)!, undefined, '10.0.0.1'), /lock you out/);
    assert.equal(router.uci.firewall.z_mgmt?.input, 'ACCEPT');
    assert.ok(!Object.values(router.uci.firewall).some((s) => s['.type'] === 'rule'), 'nothing staged');
  } finally {
    router.restore();
  }
});

test('block-zone and isolation are idempotent; a disabled identical rule is re-enabled instead of duplicated', async () => {
  const router = createMockRouter({
    uci: {
      firewall: { old: { '.type': 'rule', name: 'mine', src: 'guest', dest: 'lan', target: 'REJECT', enabled: '0' } },
      wireless: { w: { '.type': 'wifi-iface', mode: 'ap', ssid: 'G', isolate: '1', bridge_isolate: '1' } }
    }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    const mb = { zone: 'guest', code: 'reaches-other' as const, severity: 'crit' as const, other: 'lan' };
    assert.deepEqual(await applyMismatchFix(mb, planMismatchFix(mb)!), { applied: true });
    assert.equal(router.uci.firewall.old?.enabled, '1');
    assert.equal(Object.keys(router.uci.firewall).length, 1);
    assert.deepEqual(await applyMismatchFix(mb, planMismatchFix(mb)!), { applied: false });
    const mi = { zone: 'guest', code: 'no-isolation' as const, severity: 'warn' as const, other: 'G' };
    assert.deepEqual(await applyMismatchFix(mi, planMismatchFix(mi)!), { applied: false });
  } finally {
    router.restore();
  }
});

test('findSameRule ignores names but not narrowing fields; failed reads never look empty', async () => {
  const spec = routerServiceRules('guest')[1]!;
  assert.ok(
    findSameRule({ a: { '.type': 'rule', src: 'guest', proto: 'udp tcp', dest_port: '53', target: 'ACCEPT' } }, spec)
  );
  assert.equal(
    findSameRule(
      { a: { '.type': 'rule', src: 'guest', proto: 'tcp udp', dest_port: '53', target: 'ACCEPT', src_ip: '10.0.0.5' } },
      spec
    ),
    undefined
  );
  const router = createMockRouter({
    uci: {},
    handlers: { 'uci.get': () => ubusError(6) }
  });
  try {
    await assert.rejects(() => loadZonePurposes());
    const m = { zone: 'guest', code: 'reaches-other' as const, severity: 'crit' as const, other: 'lan' };
    await assert.rejects(() => applyMismatchFix(m, planMismatchFix(m)!));
    assert.ok(!router.calls.some((c) => c.method === 'add'));
  } finally {
    router.restore();
  }
});

test('the screen no longer writes purposes back to the browser (that copy was re-imported)', () => {
  const s = readFileSync('src/screens/AccessMap.svelte', 'utf8');
  assert.doesNotMatch(s, /savePurposes/);
  assert.match(s, /plan\.steps/);
});
