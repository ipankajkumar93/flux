// Connection check (TO_DO item 11, U-TD11): order, stop at first failure, unknown steps, NAT notice, router calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  runConnectionCheck,
  routerProbes,
  reportVerdict,
  STEP_ORDER,
  type ConnectionProbes
} from '../src/lib/connectionCheck';
import type { WanStatus } from '../src/lib/net';
import { DIAG_TARGETS } from '../src/lib/defaults';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const WAN: WanStatus = {
  iface: 'wan',
  up: true,
  proto: 'dhcp',
  device: 'eth1',
  linkDevice: 'eth1',
  ipv4: '198.51.100.7',
  gateway: '198.51.100.1',
  dns: ['192.0.2.53'],
  uptimeSec: 60
};

function probes(
  over: Partial<ConnectionProbes> & { wanOver?: Partial<WanStatus> } = {}
): ConnectionProbes & { log: string[] } {
  const log: string[] = [];
  const { wanOver, ...rest } = over;
  return {
    log,
    wan: async () => {
      log.push('wan');
      return { ...WAN, ...wanOver };
    },
    carrier: async (d) => {
      log.push(`carrier:${d}`);
      return true;
    },
    answersNow: async () => true,
    ping: async () => {
      log.push('ping');
      return true;
    },
    lookup: async () => {
      log.push('lookup');
      return true;
    },
    ...rest
  };
}

const states = (r: Awaited<ReturnType<typeof runConnectionCheck>>) => r.steps.map((s) => `${s.id}:${s.state}`);

test('all steps pass in order; verdict ok; public WAN address -> no NAT notice', async () => {
  const p = probes();
  const r = await runConnectionCheck(p);
  assert.deepEqual(states(r), ['link:pass', 'address:pass', 'internet:pass', 'dns:pass']);
  assert.deepEqual(p.log, ['wan', 'carrier:eth1', 'ping', 'lookup']);
  assert.equal(r.failedAt, null);
  assert.equal(r.nat, null);
  assert.equal(reportVerdict(r), 'ok');
});

test('no cable link: stops at link, later steps skipped and never run', async () => {
  const p = probes({ carrier: async () => false });
  const r = await runConnectionCheck(p);
  assert.deepEqual(states(r), ['link:fail', 'address:skipped', 'internet:skipped', 'dns:skipped']);
  assert.equal(r.failedAt, 'link');
  assert.match(r.steps[0]!.advice ?? '', /cable/i);
  assert.ok(!p.log.includes('ping') && !p.log.includes('lookup'));
  assert.equal(reportVerdict(r), 'fail');
});

test('PPPoE: carrier is read on the physical device, not pppoe-wan; down connection -> credentials advice', async () => {
  const seen: string[] = [];
  const r = await runConnectionCheck(
    probes({
      wanOver: { proto: 'pppoe', device: 'pppoe-wan', linkDevice: 'eth1', up: false, ipv4: null, gateway: null },
      carrier: async (d) => {
        seen.push(d);
        return true;
      }
    })
  );
  assert.deepEqual(seen, ['eth1']);
  assert.equal(r.failedAt, 'address');
  assert.match(r.steps[1]!.advice ?? '', /PPPoE/);
});

test('address advice depends on the protocol; up without an address and without a gateway both fail', async () => {
  const dhcp = await runConnectionCheck(probes({ wanOver: { up: true, ipv4: null } }));
  assert.equal(dhcp.failedAt, 'address');
  assert.match(dhcp.steps[1]!.advice ?? '', /Restart the modem/);
  const stat = await runConnectionCheck(probes({ wanOver: { proto: 'static', gateway: null } }));
  assert.equal(stat.failedAt, 'address');
  assert.match(stat.steps[1]!.advice ?? '', /gateway/);
});

test('internet fails after address passes: DNS is not tested', async () => {
  const p = probes({ ping: async () => false });
  const r = await runConnectionCheck(p);
  assert.deepEqual(states(r), ['link:pass', 'address:pass', 'internet:fail', 'dns:skipped']);
  assert.ok(!p.log.includes('lookup'));
});

test('DNS fails: advice differs with and without WAN DNS servers', async () => {
  const withServers = await runConnectionCheck(probes({ lookup: async () => false }));
  assert.equal(withServers.failedAt, 'dns');
  assert.match(withServers.steps[3]!.advice ?? '', /other DNS servers/);
  const none = await runConnectionCheck(probes({ lookup: async () => false, wanOver: { dns: [] } }));
  assert.match(none.steps[3]!.advice ?? '', /no DNS servers/);
});

test('unreadable link state or a missing tool is "unknown", not a failure; the check goes on', async () => {
  const r = await runConnectionCheck(
    probes({
      carrier: async () => {
        throw new Error('NOT_FOUND');
      },
      ping: async () => {
        throw new Error('Access denied');
      }
    })
  );
  assert.deepEqual(states(r), ['link:unknown', 'address:pass', 'internet:unknown', 'dns:pass']);
  assert.equal(r.failedAt, null);
  assert.equal(reportVerdict(r), 'partial');
  assert.match(r.steps[2]!.detail ?? '', /Access denied/);
});

test('carrier field missing -> unknown (some drivers report no carrier)', async () => {
  const r = await runConnectionCheck(probes({ carrier: async () => null }));
  assert.equal(r.steps[0]!.state, 'unknown');
});

test('WAN status unreadable -> fails at the first step, never throws', async () => {
  const r = await runConnectionCheck(
    probes({
      wan: async () => {
        throw new Error('timeout');
      }
    })
  );
  assert.equal(r.failedAt, 'link');
  assert.equal(r.steps.length, STEP_ORDER.length);
  assert.equal(r.steps[0]!.detail, 'timeout');
});

test('no uplink at all (empty device) -> set-up advice', async () => {
  const r = await runConnectionCheck(probes({ wanOver: { device: '', linkDevice: '', up: false, ipv4: null } }));
  assert.equal(r.failedAt, 'link');
  assert.match(r.steps[0]!.advice ?? '', /Internet \(WAN\) page/);
});

test('NAT notice from the WAN address alone: CGNAT, double NAT, none on an access point', async () => {
  const cg = await runConnectionCheck(probes({ wanOver: { ipv4: '100.70.1.2' } }));
  assert.equal(cg.nat?.kind, 'cgnat');
  const dbl = await runConnectionCheck(probes({ wanOver: { ipv4: '192.168.0.23' } }));
  assert.equal(dbl.nat?.kind, 'double-nat');
  assert.match(dbl.nat?.text ?? '', /192\.168\.0\.23/);
  const ap = await runConnectionCheck(probes({ wanOver: { iface: 'lan', ipv4: '192.168.1.5' } }));
  assert.equal(ap.nat, null);
  // NAT notice is still reported when a later step fails
  const failing = await runConnectionCheck(probes({ wanOver: { ipv4: '100.70.1.2' }, ping: async () => false }));
  assert.equal(failing.nat?.kind, 'cgnat');
});

test('access point: link advice talks about the main router', async () => {
  const r = await runConnectionCheck(probes({ wanOver: { iface: 'lan' }, carrier: async () => false }));
  assert.match(r.steps[0]!.advice ?? '', /main router/);
});

test('routerProbes: exact ubus calls match the rpcd ACL (ping -c 3 -w 5, nslookup), fallback to 2nd target', async () => {
  let pings = 0;
  const router = createMockRouter({
    handlers: {
      'network.device.status': (p) => (p.name === 'eth1' ? { up: true, carrier: false } : ubusError(4)),
      'file.exec': (p) => {
        if (p.command === '/bin/ping') return { code: ++pings === 1 ? 1 : 0, stdout: '' };
        if (p.command === '/usr/bin/nslookup') return { code: 1, stdout: '' };
        return ubusError(6);
      }
    }
  });
  try {
    const pr = routerProbes();
    assert.equal(await pr.carrier('eth1'), false);
    await assert.rejects(() => pr.carrier('nope'));
    assert.equal(await pr.ping(DIAG_TARGETS.ip), true, 'second target answered');
    assert.equal(await pr.lookup(DIAG_TARGETS.host), false);
    const execs = router.calls.filter((c) => c.object === 'file' && c.method === 'exec').map((c) => c.params);
    assert.deepEqual(execs[0], { command: '/bin/ping', params: ['-c', '3', '-w', '5', DIAG_TARGETS.ip[0]] });
    assert.deepEqual(execs[1], { command: '/bin/ping', params: ['-c', '3', '-w', '5', DIAG_TARGETS.ip[1]] });
    assert.deepEqual(execs[2], { command: '/usr/bin/nslookup', params: [DIAG_TARGETS.host] });
    assert.deepEqual(router.calls.find((c) => c.object === 'network.device')?.params, { name: 'eth1' });
  } finally {
    router.restore();
  }
});

test('rpcd ACL still lists the exact commands the check runs', () => {
  const acl = readFileSync(new URL('../openwrt/files/usr/share/rpcd/acl.d/flux.json', import.meta.url), 'utf8');
  assert.ok(acl.includes('"/usr/libexec/flux/run *": ["exec"]'), 'ping and nslookup run through the helper');
  assert.ok(!/"[^"]*(ping|nslookup)[^"]*": \["exec"\]/.test(acl), 'no direct permission');
  assert.ok(acl.includes('"network.device": ["status"]'));
});

test('ping/lookup targets cannot start with "-" (no option injection)', () => {
  for (const t of [...DIAG_TARGETS.ip, DIAG_TARGETS.host]) assert.ok(!t.startsWith('-'));
});

test('end to end against the mock router: passes on a healthy WAN', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          {
            interface: 'wan',
            up: true,
            proto: 'dhcp',
            device: 'eth1',
            l3_device: 'eth1',
            'ipv4-address': [{ address: '198.51.100.7', mask: 24 }],
            'dns-server': ['192.0.2.53'],
            route: [{ target: '0.0.0.0', mask: 0, nexthop: '198.51.100.1' }]
          }
        ]
      }),
      'network.device.status': () => ({ up: true, carrier: true }),
      'file.exec': () => ({ code: 0, stdout: '' })
    }
  });
  try {
    const r = await runConnectionCheck();
    assert.equal(reportVerdict(r), 'ok');
    assert.equal(r.steps[1]!.title.includes('198.51.100.7'), true);
  } finally {
    router.restore();
  }
});

test('every step has a short name; skipped steps say why (U-TD11ui)', async () => {
  const { stepName } = await import('../src/lib/connectionCheck');
  assert.deepEqual(STEP_ORDER.map(stepName), ['Cable link', 'Provider address', 'Internet', 'Name lookup']);
  const r = await runConnectionCheck(probes({ carrier: async () => false }));
  for (const s of r.steps.slice(1)) assert.match(s.title, /earlier step failed/);
});

test('Diagnostics: Connection check is the first, default tool and lives in the shared tool panel (U-TD11ui)', () => {
  const src = readFileSync(new URL('../src/screens/Diagnostics.svelte', import.meta.url), 'utf8');
  assert.ok(src.includes("pickTab($subPath[0], ['connection-check', "), 'first and default');
  const tabs = src.slice(src.indexOf('role="tablist"'));
  assert.ok(tabs.indexOf("view === 'connection-check'") < tabs.indexOf("view === 'ping'"), 'first tab');
  const panel = src.slice(src.indexOf('<div class="panel u-max-w-780">'));
  assert.ok(panel.indexOf('<ConnectionCheck />') > 0, 'rendered inside the centered tool panel, not as its own card');
  const cc = readFileSync(new URL('../src/components/ConnectionCheck.svelte', import.meta.url), 'utf8');
  assert.doesNotMatch(cc, /class="panel/, 'no card of its own');
});

test('F-4 / WAN-11: natNotice is exported and reused on Port Forwarding and Dynamic DNS', async () => {
  const mod = (await import('../src/lib/connectionCheck')) as typeof import('../src/lib/connectionCheck') & {
    natNotice?: (w: WanStatus) => { kind: string; text: string } | null;
  };
  assert.equal(typeof mod.natNotice, 'function');
  const fn = mod.natNotice!;
  assert.equal(fn({ ...WAN, ipv4: '203.0.113.5' }), null);
  assert.equal(fn({ ...WAN, iface: 'lan', ipv4: '192.168.1.2' }), null, 'access point skipped');
  assert.equal(fn({ ...WAN, ipv4: '100.70.1.2' })?.kind, 'cgnat');
  assert.match(fn({ ...WAN, ipv4: '100.70.1.2' })?.text ?? '', /carrier-grade NAT/i);
  assert.equal(fn({ ...WAN, ipv4: '192.168.0.23' })?.kind, 'double-nat');
  for (const rel of ['../src/components/ConnectionCheck.svelte', '../src/screens/PortForwarding.svelte', '../src/screens/Ddns.svelte']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /<NatNotice\b/, rel);
  }
});
