// Regressions found in the review of 2027-01-02: each of these was wrong before (no router needed to see it).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { planRestore } from '../src/lib/changeHistory';
import { parseUciFile } from '../src/lib/uciText';
import { saveDualWan } from '../src/lib/dualwan';
import { defaultRouteDevice, findCgnatUplinkIp, parseKernelRoutes } from '../src/lib/net';
import { savePerson } from '../src/lib/people';
import { waitForUplink } from '../src/lib/repeater';
import { getUciConfig, getUciOption, type UciSection } from '../src/lib/schemas';
import { SECRET_UCI_OPTIONS } from '../src/lib/secretOptions';
import { callBatch, createUbusClient, uciApply, uciChanges, uciSet } from '../src/lib/ubus';
import { loadWan, stageWan } from '../src/lib/wan';
import { pppoePasswordHint, wanDiff } from '../src/lib/wanView';
import { createMockRouter, ubusError, type RpcHandler } from './helpers/mockRouter';

const pppoe = () => ({
  network: {
    wan: { '.type': 'interface', proto: 'pppoe', device: 'eth1', username: 'isp', password: 'SECRET-PPP' },
    lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1' }
  },
  wireless: {}
});

/** An older Flux: no flux.config there. */
const missing: RpcHandler = () => {
  throw new Error('Object not found');
};

async function withRouter(
  opts: Parameters<typeof createMockRouter>[0],
  run: (r: ReturnType<typeof createMockRouter>) => Promise<void>
) {
  const router = createMockRouter(opts);
  try {
    await run(router);
  } finally {
    router.restore();
  }
}

test('Internet: saving any other setting keeps the saved PPPoE password', () =>
  withRouter({ uci: pppoe() }, async (r) => {
    const cfg = await loadWan();
    assert.equal(cfg.password, '', 'the password is not in the page');
    assert.equal(cfg.passwordSaved, true, 'the page knows there is one');
    await stageWan({ ...cfg, mtu: '1480' });
    assert.equal(r.uci.network?.wan?.password, 'SECRET-PPP');
    assert.equal(r.uci.network?.wan?.mtu, '1480');
    await stageWan({ ...cfg, password: 'new one' });
    assert.equal(r.uci.network?.wan?.password, 'new one');
  }));

test('Internet: the password field says that one is saved, and the review shows only a typed one', async () => {
  const saved = { passwordSaved: true };
  assert.match(pppoePasswordHint(saved), /Leave empty to keep/);
  assert.match(pppoePasswordHint({}), /from your ISP/);
  await withRouter({ uci: pppoe() }, async () => {
    const cfg = await loadWan();
    assert.deepEqual(wanDiff(cfg, { ...cfg }), []);
    assert.deepEqual(wanDiff(cfg, { ...cfg, password: 'x' }), [
      { label: 'PPPoE password', before: 'set', after: 'changed' }
    ]);
  });
});

test('an access point without flux.config still shows its network, and its keys stay hidden', () =>
  withRouter(
    {
      uci: pppoe(),
      changes: { network: [['set', 'wan', 'password', 'TYPED']] },
      handlers: { 'flux.config.get': missing, 'flux.config.changes': missing }
    },
    async () => {
      const net = await getUciConfig('network');
      assert.equal(net.wan?.username, 'isp');
      assert.equal('password' in (net.wan ?? {}), false);
      assert.deepEqual(net.wan?.['.secrets'], ['password']);
      await assert.rejects(() => getUciOption('network', 'wan', 'password'), /Permission denied/);
      const [b] = await callBatch([{ object: 'uci', method: 'get', params: { config: 'network' } }]);
      assert.ok(b?.ok);
      assert.doesNotMatch(JSON.stringify(b.data), /SECRET-PPP/);
      const ch = await uciChanges();
      assert.doesNotMatch(JSON.stringify(ch), /TYPED/);
      assert.equal(ch.changes?.network?.length, 1);
    }
  ));

test('waiting changes that cannot be read are an error, never "nothing waits"', async () => {
  await withRouter({ handlers: { 'flux.config.changes': () => ({ ok: false, error: 'unavailable' }) } }, async () => {
    await assert.rejects(() => uciChanges(), /could not read these settings/);
  });
  // A read-only account may not ask and cannot have staged anything.
  await withRouter({ handlers: { 'flux.config.changes': () => ubusError(6) } }, async () => {
    assert.deepEqual(await uciChanges(), { changes: {} });
  });
});

test('access point: a staged network change is seen although its account may not read network itself', async () => {
  await withRouter(
    {
      handlers: {
        'flux.ap.call': (p) => {
          const [, object, method] = (p.body as { params: string[] }).params;
          const data =
            object === 'flux.config'
              ? { changes: { network: [['set', 'lan', 'ipaddr', '10.0.0.1']] } }
              : object === 'uci' && method === 'changes'
                ? { changes: {} }
                : {};
          return { ok: true, scheme: 'https', response: { jsonrpc: '2.0', id: 1, result: [0, data] } };
        }
      }
    },
    async () => {
      const ap = createUbusClient({ targetIp: '192.168.1.2', initialSession: { token: 'e'.repeat(32) } });
      assert.equal((await ap.uciChanges()).changes?.network?.length, 1);
      await assert.rejects(() => ap.uciApply(), Error, 'no apply without rollback over a network change');
    }
  );
  await withRouter({ changes: { network: [['set', 'lan', 'ipaddr', '10.0.0.1']] } }, async () => {
    await assert.rejects(() => uciApply());
  });
});

test('password question: only the session made by asking is ended', async () => {
  for (const [timeout, ended] of [
    [10, 1],
    [300, 0]
  ] as const) {
    await withRouter(
      { handlers: { 'session.login': () => ({ ubus_rpc_session: 'f'.repeat(32), timeout }) } },
      async (r) => {
        assert.equal(await createUbusClient().checkPassword('root', 'x'), true);
        assert.equal(
          r.calls.filter((c) => c.object === 'session' && c.method === 'destroy').length,
          ended,
          `timeout ${timeout}`
        );
      }
    );
  }
});

test('an empty list is stored as "no option": rpcd refuses the whole write otherwise', () =>
  withRouter(
    { uci: { flux: { anna: { '.type': 'person', name: 'Anna', mac: ['AA:BB:CC:00:00:01'] } }, firewall: {} } },
    async (r) => {
      await uciSet('flux', 'anna', { name: 'Anna B', mac: [] });
      assert.equal(r.uci.flux?.anna?.name, 'Anna B');
      assert.equal('mac' in (r.uci.flux?.anna ?? {}), false);
      await uciSet('flux', 'anna', { mac: ['AA:BB:CC:00:00:01'] });
      // PAR-07 with the only device of a person
      await savePerson({ name: 'Ben', macs: ['AA:BB:CC:00:00:01'] });
      assert.equal('mac' in (r.uci.flux?.anna ?? {}), false);
    }
  ));

test('load balancing: every mwan3 name fits its limit of 15 characters, and the old long rule goes', () =>
  withRouter(
    {
      uci: {
        network: { wan: { '.type': 'interface', metric: '10' }, wanb: { '.type': 'interface', metric: '20' } },
        mwan3: { flux_https_sticky: { '.type': 'rule', use_policy: 'flux_policy' } }
      }
    },
    async (r) => {
      await saveDualWan('balance', 'wan', 'wanb');
      const names = Object.keys(r.uci.mwan3 ?? {});
      assert.deepEqual(
        names.filter((n) => n.length > 15),
        []
      );
      const sticky = names.find((n) => r.uci.mwan3?.[n]?.sticky === '1');
      assert.ok(sticky && names.indexOf(sticky) < names.indexOf('flux_default'), 'before the rule for everything');
    }
  ));

const TABLE = (rows: string[]) => ['Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask', ...rows].join('\n');

test('routes: also right on a big-endian router, and the lowest metric has the internet', () => {
  const big = parseKernelRoutes(
    TABLE([
      'eth1\t00000000\tC0A80001\t3\t0\t0\t20\t00000000',
      'br-lan\tC0A80100\t00000000\t1\t0\t0\t0\tFFFFFF00',
      'wgx\t00000000\t00000000\t1\t0\t0\t5\t00000000'
    ])
  );
  assert.deepEqual(
    big.map((r) => `${r.iface} ${r.target} ${r.gateway}`),
    ['eth1 0.0.0.0/0 192.168.0.1', 'br-lan 192.168.1.0/24 direct', 'wgx 0.0.0.0/0 direct']
  );
  assert.equal(defaultRouteDevice(big), 'wgx');
  assert.equal(defaultRouteDevice([]), '');
  const little = parseKernelRoutes(TABLE(['br-lan\t0001A8C0\t00000000\t1\t0\t0\t0\t80FFFFFF']));
  assert.equal(little[0]?.target, '192.168.1.0/25');
});

test('Tailscale: its own address is not a clash with the provider', () =>
  withRouter(
    {
      handlers: {
        'network.interface.dump': () => ({
          interface: [
            {
              interface: 'tailscale',
              l3_device: 'tailscale0',
              up: true,
              'ipv4-address': [{ address: '100.101.1.2', mask: 32 }],
              route: []
            }
          ]
        })
      }
    },
    async () => assert.equal(await findCgnatUplinkIp(), '')
  ));

test('joining the same network again: still up at the end is connected, down is not', async () => {
  for (const up of [true, false]) {
    await withRouter(
      {
        handlers: {
          'network.interface.wwan.status': () => ({
            up,
            uptime: 900,
            'ipv4-address': up ? [{ address: '10.0.0.5', mask: 24 }] : [],
            route: []
          })
        }
      },
      async () => assert.equal(await waitForUplink(120, 10, 500), up)
    );
  }
});

test('undo: a password that was not there before goes away, and hidden keys do not mix up unnamed sections', () => {
  const current = {
    wan: { '.type': 'interface', proto: 'pppoe', '.secrets': ['password'] },
    cfg1: {
      '.type': 'wireguard_wg0',
      '.anonymous': true,
      '.index': 1,
      description: 'phone',
      '.secrets': ['preshared_key']
    },
    cfg2: {
      '.type': 'wireguard_wg0',
      '.anonymous': true,
      '.index': 2,
      description: 'tablet',
      '.secrets': ['preshared_key']
    }
  } as unknown as Record<string, UciSection>;
  const before =
    "config interface 'wan'\n\toption proto 'pppoe'\n\nconfig wireguard_wg0\n\toption description 'tablet'\n\toption preshared_key 'K2'\n";
  const ops = planRestore(parseUciFile(before), current);
  assert.ok(ops.some((o) => o.op === 'unset' && o.section === 'wan' && o.option === 'password'));
  assert.ok(
    ops.some((o) => o.op === 'delete' && o.section === 'cfg1'),
    'the phone goes'
  );
  assert.ok(!ops.some((o) => o.op === 'delete' && o.section === 'cfg2'), 'the tablet stays');
});

test('router helpers: the list of hidden options is the same in both places', () => {
  const src = readFileSync('openwrt/files/usr/libexec/rpcd/flux.config', 'utf8');
  for (const [config, names] of Object.entries(SECRET_UCI_OPTIONS)) {
    const block = new RegExp(`\\b${config}: \\{([^}]*)\\}`).exec(src)?.[1] ?? '';
    assert.deepEqual([...block.matchAll(/'?([a-z_]+)'?\s*:/g)].map((m) => m[1]).sort(), [...names].sort(), config);
  }
});

// ucode has POSIX regular expressions. `(?:` passes `ucode -c` and stops the script when it runs: flux.ddns never worked.
test('router helpers: no regular expression that ucode cannot run', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/ucode/.test(readFileSync(p, 'utf8'))) files.push(p);
    }
  };
  ['openwrt/files', 'openwrt/files-mesh'].forEach(walk);
  assert.ok(files.some((f) => f.endsWith('flux.ddns')));
  for (const f of files) {
    const code = readFileSync(f, 'utf8').replace(/^\s*(\/\/|#).*$/gm, '');
    assert.doesNotMatch(code, /\(\?[:=!<]/, f);
  }
});
