import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { PBR_INIT, loadVpn, pbrActive, pbrUplinkPlan, setPbrActiveTiming, turnOnPbr } from '../src/lib/vpn';
import { otherPbrIfaces, pbrRouteChoices, pbrRouteDefault, pbrTurnOnMessage } from '../src/lib/vpnView';
import type { NetInterfaceStatus } from '../src/lib/lan';

// Regression (HW-47, HIL 2026-12-23, VERIFIED 25.12.7 pbr): stock pbr ships config.enabled=0 and
// uplink_interface=wan. Flux saved rules and said "Routing rule saved" while nothing was routed, and
// "Route through" defaulted to a hardcoded wan though R1's uplink is wwan.

type Fixture = { enabled?: string; uplink?: string; uplinkIfaces?: string[]; running?: boolean; restartCode?: number };

const dump = (uplinks: string[]) => ({
  interface: [
    { interface: 'lan', up: true, proto: 'static', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], route: [] },
    ...['wan', 'wwan', 'wan2'].map((n) => ({
      interface: n,
      up: uplinks.includes(n),
      proto: 'dhcp',
      route: uplinks.includes(n) ? [{ target: '0.0.0.0', mask: 0, nexthop: '10.0.0.1' }] : []
    }))
  ]
});

function router(f: Fixture = {}) {
  setPbrActiveTiming({ budgetMs: 0, stepMs: 0 });
  const r = createMockRouter({
    stats: { [PBR_INIT]: { type: 'file' } },
    uci: {
      network: {},
      pbr: {
        config: { '.type': 'pbr', enabled: f.enabled ?? '0', uplink_interface: f.uplink ?? 'wan', strict_enforcement: '1' },
        p1: { '.type': 'policy', name: 'Laptop', src_addr: '192.168.1.50', interface: 'wwan', enabled: '1' }
      }
    },
    handlers: {
      'network.interface.dump': () => dump(f.uplinkIfaces ?? ['wwan']),
      'service.list': (_p, ctx) =>
        (f.running ?? true) && ctx.uci.pbr?.config?.enabled === '1' ? { pbr: { data: { errors: [], gateways: [{ name: 'wan', default: true }] } } } : {}
    },
    execHandlers: [
      { match: (c, a) => c === PBR_INIT && a[0] === 'restart', reply: () => ({ code: f.restartCode ?? 0, stdout: '', stderr: f.restartCode ? 'pbr: no WAN gateway' : '' }) }
    ]
  });
  return r;
}

test('HW-47: stock pbr reads as off, with its uplink and the live uplink', async () => {
  const r = router();
  try {
    const st = await loadVpn();
    assert.equal(st.pbrInstalled, true);
    assert.equal(st.pbrEnabled, false);
    assert.equal(st.pbrUplink, 'wan');
    assert.deepEqual(st.uplinks, ['wwan']);
  } finally {
    r.restore();
  }
  const on = router({ enabled: '1', uplink: 'wwan' });
  try {
    assert.equal((await loadVpn()).pbrEnabled, true);
  } finally {
    on.restore();
  }
});

test('HW-47: turning on stages enabled=1 and moves a dead stock uplink to the single live one', async () => {
  const r = router();
  try {
    const res = await turnOnPbr();
    assert.deepEqual(res, { uplinkSetTo: 'wwan' });
    const set = r.calls.find((c) => c.object === 'uci' && c.method === 'set' && c.params.config === 'pbr');
    assert.deepEqual(set?.params, { config: 'pbr', section: 'config', values: { enabled: '1', uplink_interface: 'wwan' } });
    assert.ok(r.calls.some((c) => c.object === 'uci' && c.method === 'apply' && c.params.rollback === true), 'apply-with-rollback');
    assert.ok(r.calls.some((c) => c.object === 'uci' && c.method === 'confirm'), 'confirmed only after the verified probe');
    assert.ok(r.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === PBR_INIT && (c.params.params as string[])[0] === 'restart'));
    assert.ok(r.calls.some((c) => c.object === 'service' && c.method === 'list' && c.params.name === 'pbr'), 'running checked');
  } finally {
    r.restore();
  }
});

test('HW-47: uplink untouched when it is live, or when several / no uplinks exist', async () => {
  for (const [uplink, live] of [['wwan', ['wwan']], ['wan', ['wwan', 'wan2']], ['wan', []]] as const) {
    const r = router({ uplink, uplinkIfaces: [...live] });
    try {
      assert.deepEqual(await turnOnPbr(), { uplinkSetTo: null });
      const set = r.calls.find((c) => c.object === 'uci' && c.method === 'set' && c.params.config === 'pbr');
      assert.deepEqual(set?.params.values, { enabled: '1' }, `${uplink} / ${live.join(',')}`);
    } finally {
      r.restore();
    }
  }
  assert.deepEqual(pbrUplinkPlan('', ['wwan']), { kind: 'switch', to: 'wwan' });
});

test('HW-47: a failed restart or a pbr that is not running is reported, never "on"', async () => {
  const bad = router({ restartCode: 1 });
  try {
    await assert.rejects(turnOnPbr(), /did not restart: pbr: no WAN gateway/);
  } finally {
    bad.restore();
  }
  const idle = router({ running: false });
  try {
    await assert.rejects(turnOnPbr(), /not running/);
    assert.equal(await pbrActive(), false);
  } finally {
    idle.restore();
  }
  const stuck = router();
  stuck.handlers['uci.get'] = (p, ctx) => {
    const tbl = ctx.uci[String(p.config)];
    if (!tbl) return ubusError(4);
    if (p.config === 'pbr' && p.section === 'config') return { values: { ...tbl.config, enabled: '0' } };
    return p.section ? { values: tbl[String(p.section)] } : { values: tbl };
  };
  try {
    await assert.rejects(turnOnPbr(), /did not stay on/);
  } finally {
    stuck.restore();
  }
});

test('HW-47: Route through defaults to the live uplink; wan is not hardcoded or dropped', () => {
  const ifs = ['loopback', 'lan', 'wan', 'wwan', 'guest'].map((name) => ({ name }) as NetInterfaceStatus);
  const others = otherPbrIfaces(ifs, [], ['wwan']);
  assert.deepEqual(others.map((i) => i.name), ['wan', 'guest']);
  const choices = pbrRouteChoices(['wwan'], [], others);
  assert.deepEqual(choices, ['wwan', 'wan', 'guest']);
  assert.equal(pbrRouteDefault('', choices), 'wwan');
  assert.equal(pbrRouteDefault('guest', choices), 'guest', 'a still-offered pick is kept');
  assert.equal(pbrRouteDefault('wan', pbrRouteChoices([], [], [{ name: 'isp' } as NetInterfaceStatus])), 'isp', 'no uplink: first choice');
  assert.equal(pbrRouteDefault('', []), '');
});

test('HW-47: confirm text states the concrete consequence', () => {
  assert.match(pbrTurnOnMessage('wan', ['wwan']), /Devices matching your rules will be routed as set.*uplink becomes wwan/);
  assert.match(pbrTurnOnMessage('wwan', ['wwan']), /keeps wwan/);
  assert.match(pbrTurnOnMessage('wan', ['wwan', 'wan2']), /stays wan.*wwan, wan2/);
  assert.match(pbrTurnOnMessage('wan', []), /stays wan: no interface/);
});

test('HW-47: the screen does not claim a rule works while pbr is off, and has no hardcoded wan', () => {
  const screen = readFileSync(new URL('../src/screens/Vpn.svelte', import.meta.url), 'utf8');
  assert.match(screen, /Rule saved\. Turn on policy routing for it to take effect\./);
  assert.match(screen, /vpn\.pbrEnabled\s*\?/);
  assert.doesNotMatch(screen, /pbrIf = \$state\('wan'\)/);
  const routing = readFileSync(new URL('../src/components/vpn/VpnRouting.svelte', import.meta.url), 'utf8');
  assert.doesNotMatch(routing, /value="wan"/);
  assert.match(routing, /PbrOffNotice/);
  const notice = readFileSync(new URL('../src/components/vpn/PbrOffNotice.svelte', import.meta.url), 'utf8');
  assert.match(notice, /\$session\.readOnly/);
});
