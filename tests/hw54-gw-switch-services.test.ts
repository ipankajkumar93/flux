// HW-54 (HIL R2, Medium): "Switch to Gateway Mode" ran `rc enable` + `start` for firewall/odhcpd/
// dnsmasq BEFORE the rollback apply; rpcd's rollback restores UCI only, so an unkept switch on an AP
// with DHCP & firewall off left them enabled at boot. User-approved fix: start only; enable on Keep;
// stop on Revert what was not running before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  applyRouterMode,
  finalizeRouterServices,
  gwSvcFromQuery,
  loadApState,
  readRouterServicePrior,
  revertRouterServices,
  servicesToEnable,
  type RouterSvcPrior
} from '../src/lib/apMode';
import { submitRouter, type AccessPointDeps } from '../src/lib/accessPointRun';

const AP_NET = {
  lan: {
    '.type': 'interface',
    device: 'br-lan',
    proto: 'static',
    ipaddr: '192.168.1.2',
    netmask: '255.255.255.0',
    gateway: '192.168.1.1'
  },
  wan: { '.type': 'interface', device: 'wan', proto: 'dhcp', disabled: '1' }
};
/** An AP with "Turn off DHCP & firewall": firewall + odhcpd off at boot and stopped; dnsmasq on. */
const RC_AP = {
  firewall: { enabled: false, running: false },
  odhcpd: { enabled: false, running: false },
  dnsmasq: { enabled: true, running: true }
};

function apRouter(rc: Record<string, { enabled: boolean; running: boolean }> = RC_AP) {
  return createMockRouter({
    uci: {
      network: AP_NET,
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ignore: '1', ra: 'disabled', dhcpv6: 'disabled' } }
    },
    handlers: {
      'rc.list': () => rc,
      'rc.init': () => ({}),
      'network.interface.dump': () => ({ interface: [] })
    }
  });
}
const steps = (r: ReturnType<typeof apRouter>) =>
  r.calls
    .filter((c) => (c.object === 'rc' && c.method === 'init') || (c.object === 'uci' && c.method === 'apply'))
    .map((c) => (c.object === 'rc' ? `${String(c.params.action)} ${String(c.params.name)}` : 'apply'));

test('HW-54: Gateway mode only starts what was off, never enables before apply, and reports the state before', async () => {
  const r = apRouter();
  try {
    const st = await loadApState();
    const { warnings, prior } = await applyRouterMode(st, '192.168.1.2', '255.255.255.0');
    assert.deepEqual(warnings, []);
    assert.deepEqual(steps(r), ['start firewall', 'start odhcpd', 'apply'], 'dnsmasq was already running: untouched');
    assert.ok(!steps(r).some((s) => s.startsWith('enable')), 'no enable before (or with) the rollback apply');
    assert.deepEqual(servicesToEnable(prior), ['firewall', 'odhcpd']);
  } finally {
    r.restore();
  }
});

test('S-41: a refused apply stops what was started for Gateway mode; without an answer it keeps running', async () => {
  for (const [code, want] of [
    [6, ['start firewall', 'start odhcpd', 'apply', 'stop firewall', 'stop odhcpd']],
    [7, ['start firewall', 'start odhcpd', 'apply']]
  ] as const) {
    const r = apRouter();
    r.handlers['uci.apply'] = () => ubusError(code);
    try {
      const st = await loadApState();
      await assert.rejects(applyRouterMode(st, '192.168.1.2', '255.255.255.0'));
      assert.deepEqual(steps(r), want, `code ${code}`);
    } finally {
      r.restore();
    }
  }
});

test('HW-54: Keep enables at boot only what was not; Revert stops only what was not running', async () => {
  const prior: RouterSvcPrior[] = [
    { name: 'firewall', enabled: false, active: false },
    { name: 'odhcpd', enabled: false, active: false },
    { name: 'dnsmasq', enabled: true, active: true }
  ];
  const r = apRouter();
  try {
    assert.deepEqual(await finalizeRouterServices(servicesToEnable(prior)), []);
    assert.deepEqual(steps(r), ['enable firewall', 'enable odhcpd']);
    r.calls.length = 0;
    // Rolled back: DHCP is off again in UCI.
    assert.deepEqual(await revertRouterServices({ lanDhcpOff: true, wanDisabled: true }, prior), []);
    assert.deepEqual(steps(r), ['stop firewall', 'stop odhcpd'], 'never enable/disable on revert; dnsmasq kept');
  } finally {
    r.restore();
  }
});

test('HW-54: Revert after a Keep on the new address (Gateway mode in UCI) stops nothing', async () => {
  const r = createMockRouter({
    uci: {
      network: { ...AP_NET, wan: { ...AP_NET.wan, disabled: '0' } },
      dhcp: { lan: { '.type': 'dhcp', ignore: '0' } }
    },
    handlers: { 'rc.init': () => ({}) }
  });
  try {
    const prior: RouterSvcPrior[] = [{ name: 'firewall', enabled: false, active: false }];
    assert.deepEqual(await revertRouterServices({ lanDhcpOff: true, wanDisabled: true }, prior), []);
    assert.deepEqual(steps(r as never), []);
  } finally {
    r.restore();
  }
});

test('HW-54: failures and unknowns are reported by service name, never silent', async () => {
  const r = createMockRouter({
    uci: { network: AP_NET, dhcp: { lan: { '.type': 'dhcp', ignore: '1' } } },
    handlers: {
      'rc.list': () => ({ firewall: { enabled: false, running: false } }),
      'rc.init': () => {
        throw new Error('Permission denied');
      }
    }
  });
  try {
    const prior = await readRouterServicePrior();
    assert.deepEqual(prior, [
      { name: 'firewall', enabled: false, active: false },
      { name: 'odhcpd', enabled: null, active: null },
      { name: 'dnsmasq', enabled: null, active: null }
    ]);
    assert.deepEqual(servicesToEnable(prior), ['firewall', 'odhcpd', 'dnsmasq'], 'unknown boot state: enabled on Keep');
    const keep = await finalizeRouterServices(['firewall']);
    assert.equal(keep.length, 1);
    assert.match(keep[0] ?? '', /enable.*firewall|firewall.*enable/);
    const rev = await revertRouterServices({ lanDhcpOff: true, wanDisabled: true }, prior);
    assert.ok(
      rev.some((m) => /odhcpd/.test(m) && /Services/.test(m)),
      'unknown before: said, not stopped'
    );
    assert.ok(
      rev.some((m) => /stop.*firewall|firewall.*stop/.test(m)),
      'failed stop: named'
    );
  } finally {
    r.restore();
  }
});

test('HW-54: submitRouter enables on Keep and reverts on Revert; the hand-off carries the list', async () => {
  const calls: string[] = [];
  const toasts: string[] = [];
  let opts: { onKeep?: () => void; onRevert?: () => void; confirmQuery?: Record<string, string>; warnings?: string[] } =
    {};
  const prior: RouterSvcPrior[] = [
    { name: 'firewall', enabled: false, active: false },
    { name: 'dnsmasq', enabled: true, active: true }
  ];
  const deps = {
    applyRouterMode: async () => {
      calls.push('apply');
      return { warnings: [], prior };
    },
    finalizeRouterServices: async (n: string[]) => {
      calls.push(`enable:${n.join(',')}`);
      return ['Could not enable firewall: x'];
    },
    revertRouterServices: async (_st: unknown, p: RouterSvcPrior[]) => {
      calls.push(`revert:${p.length}`);
      return ['Could not stop firewall: y'];
    },
    startRollbackConfirm: (_l: string, o: typeof opts) => {
      calls.push('confirm');
      opts = o;
    },
    toast: (m: string, k?: string) => void toasts.push(`${k}:${m}`)
  } as unknown as AccessPointDeps;
  const st = { lanIp: '192.168.1.2', lanDhcpOff: true, wanDisabled: true } as never;
  await submitRouter(st, '192.168.1.2', '255.255.255.0', async () => {}, deps);
  assert.deepEqual(calls, ['apply', 'confirm'], 'nothing enabled before Keep');
  assert.deepEqual(opts.confirmQuery, { gw_svc: 'firewall' });
  assert.match(opts.warnings?.[0] ?? '', /only after you keep/);
  opts.onKeep?.();
  await new Promise((res) => setTimeout(res, 0));
  assert.deepEqual(calls.slice(2), ['enable:firewall']);
  assert.deepEqual(toasts, ['error:Could not enable firewall: x']);
  opts.onRevert?.();
  await new Promise((res) => setTimeout(res, 0));
  assert.deepEqual(calls.slice(3), ['revert:2']);
  assert.equal(toasts.at(-1), 'warning:Could not stop firewall: y');
});

test('HW-54: the new page enables only known services from the hand-off, on Keep', () => {
  assert.deepEqual(gwSvcFromQuery('firewall,odhcpd'), ['firewall', 'odhcpd']);
  assert.deepEqual(gwSvcFromQuery('firewall,../x,dropbear,firewall'), ['firewall']);
  assert.deepEqual(gwSvcFromQuery(null), []);
  const shell = readFileSync('src/components/Shell.svelte', 'utf8');
  assert.match(shell, /const enableGwSvc = gwSvcFromQuery\(sp\.get\('gw_svc'\)\);/);
  assert.match(shell, /onKeep: \(\) => \{\s*void finalizeRouterServices\(enableGwSvc\)/);
  assert.match(shell, /sp\.delete\('gw_svc'\);/);
});
