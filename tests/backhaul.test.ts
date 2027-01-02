// Wireless Backhaul (user request 2026-12-26): the browser side. Choosing a parent runs on the router and is
// tested in scripts/test/backhaul-checks.sh and scripts/test/backhaul-rules.uc.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  canTurnOff,
  isWirelessOnly,
  lanBridge,
  linkFacts,
  linkLog,
  linkVerdict,
  loadBackhaul,
  removeLinks,
  setBackhaulTiming,
  setUpLink,
  type BackhaulRouter,
  type BackhaulStatus,
  type SetupStep
} from '../src/lib/backhaul';
import { getBeaconClient, resetAllBeaconSessions, signInBeacon } from '../src/lib/beaconSession';
import { setVerifiedConfirmTiming } from '../src/lib/confirm';
import { getUciConfig, getWholeUciConfig } from '../src/lib/schemas';
import { defaultUbusClient } from '../src/lib/ubus';
import { withoutRouterLinks } from '../src/lib/routerLinks';
import { nodeClientScope } from '../src/lib/fleet';
import { getAssociatedCountsByIfname } from '../src/lib/mgmtGuard';
import { getClients } from '../src/lib/net';
import { fixture } from './helpers/fixture';
import { removeBeaconFromNetwork } from '../src/lib/meshSync';
import type { MeshTarget } from '../src/lib/meshTargets';

const AP = '192.168.1.2';
const TOKEN = 'b'.repeat(32);
type Section = Record<string, unknown>;
type Uci = Record<string, Record<string, Section>>;
type Rpc = { id: number; params: [string, string, string, Record<string, unknown>?] };

const wifi = (): Record<string, Section> => ({
  radio0: { '.type': 'wifi-device', band: '2g', channel: '1' },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36' },
  home: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home', key: 'secret-key' }
});
const linked = (over: Section = {}): Section => ({
  id: '02:00:00:00:00:02',
  cable: true,
  hop: 0,
  children: 0,
  link: { phase: 'linked', band: '5', connected: true, parent: '02:00:00:00:00:01', signal: -55, path: 433, hop: 1 },
  log: [],
  test: null,
  ...over
});

interface Ap {
  uci: Uci;
  log: string[];
  /** Out of reach: the relay gets no answer. */
  gone: boolean;
  /** The router's undo timer runs: rpcd refuses to change or discard settings. */
  undoing: boolean;
  /** What the link service answers; null = the service does not run. */
  status: () => Section | null;
  test: () => Section;
  changes: Section;
}

/** A Gateway and one Adopted AP behind its relay; the AP keeps settings only when they are confirmed. */
async function house(over: Partial<Ap> = {}, gatewayWifi = wifi()) {
  const ap: Ap = {
    uci: {
      wireless: wifi(),
      network: {
        br: { '.type': 'device', type: 'bridge', name: 'br-lan' },
        lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: AP }
      },
      flux: {}
    },
    log: [],
    gone: false,
    undoing: false,
    status: () => linked({ test: { running: false, ok: true, why: '' } }),
    test: () => ({ ok: true }),
    changes: {},
    ...over
  };
  let saved = structuredClone(ap.uci);
  let live = structuredClone(ap.uci);
  const answer = (rpc: Rpc) => {
    const [sid, object, method, p = {}] = rpc.params;
    const ok = (data: unknown) => ({ jsonrpc: '2.0', id: rpc.id, result: [0, data] });
    const status = (code: number) => ({ jsonrpc: '2.0', id: rpc.id, result: [code] });
    if (method === 'login')
      return ok({ ubus_rpc_session: TOKEN, acls: { 'access-group': { unauthenticated: ['read'] } } });
    if (sid !== TOKEN) return { jsonrpc: '2.0', id: rpc.id, error: { code: -32002, message: 'Access denied' } };
    const cfg = p.config ? (ap.uci[String(p.config)] ??= {}) : {};
    const sec = String(p.section ?? p.name ?? '');
    if (object === 'uci' && method !== 'get' && method !== 'changes') ap.log.push(method);
    switch (`${object}.${method}`) {
      case 'uci.get':
      case 'flux.config.get':
        return ok({ values: structuredClone(cfg) });
      case 'uci.changes':
      case 'flux.config.changes':
        return ok({ changes: ap.changes });
      case 'uci.add':
        cfg[sec] = { '.type': p.type, ...(p.values as Section) };
        return ok({ section: sec });
      case 'uci.set':
        if (!cfg[sec]) return status(4);
        Object.assign(cfg[sec], p.values);
        return ok({});
      case 'uci.delete':
        if (!cfg[sec] || (p.option && !(String(p.option) in cfg[sec]!))) return status(4);
        if (p.option) delete cfg[sec]![String(p.option)];
        else delete cfg[sec];
        return ok({});
      case 'uci.revert':
        if (ap.undoing) return status(6);
        ap.changes = {};
        ap.uci[String(p.config)] = structuredClone(live[String(p.config)] ?? {});
        return ok({});
      case 'uci.apply':
        saved = live;
        live = structuredClone(ap.uci);
        return ok({});
      case 'uci.rollback':
        live = structuredClone(saved);
        ap.uci = structuredClone(saved);
        return ok({});
      case 'flux.mesh.info':
        return ok({ backhaul_links: true });
      case 'flux.backhaul.status': {
        const s = ap.uci.wireless?.flux_bh_sta ? ap.status() : null;
        return s ? ok(s) : status(4);
      }
      case 'flux.backhaul.test':
        ap.log.push('test');
        return ok(ap.test());
      default:
        return ok({});
    }
  };
  const gw = createMockRouter({
    uci: { wireless: gatewayWifi, network: {}, flux: {} } as never,
    handlers: {
      'flux.mesh.info': () => ({ backhaul_links: true }),
      'flux.backhaul.status': () => ({
        id: '02:00:00:00:00:01',
        cable: false,
        hop: 0,
        children: 1,
        link: null,
        log: []
      }),
      'flux.ap.call': (p) => {
        if (ap.gone) return { ok: false, error: 'Beacon unreachable' };
        const body = p.body as Rpc | Rpc[];
        return { ok: true, scheme: 'https', response: Array.isArray(body) ? body.map(answer) : answer(body) };
      }
    }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 1, requiredOk: 1 });
  setBackhaulTiming({ connectMs: 60, testMs: 60, backMs: 60, serviceMs: 60, everyMs: 5 });
  resetAllBeaconSessions();
  await signInBeacon(AP, 'root', 'pw');
  const done = () => {
    resetAllBeaconSessions();
    gw.restore();
  };
  return { ap, gw, done };
}
const target = (over: Partial<MeshTarget> = {}): MeshTarget => ({
  ip: AP,
  name: 'Attic',
  kind: 'adopt',
  signedIn: true,
  ...over
});

test('set up: hidden networks on both bands with one key, loop protection, tested before it is kept', async () => {
  const { ap, gw, done } = await house();
  try {
    const steps: SetupStep[] = [];
    await setUpLink(AP, (s) => steps.push(s));
    assert.deepEqual(steps, ['gateway', 'saving', 'connecting', 'testing', 'keeping']);
    const g = gw.uci.wireless!;
    const w = ap.uci.wireless!;
    assert.match(String(g.flux_bh_ap?.ssid), /^flux-bh-[0-9a-f]{8}$/);
    assert.match(String(g.flux_bh_ap?.key), /^[0-9a-f]{32}$/);
    assert.equal(g.flux_bh_sta, undefined, 'the Gateway connects to nobody');
    for (const [name, radio, mode] of [
      ['flux_bh_ap', 'radio1', 'ap'],
      ['flux_bh_ap2', 'radio0', 'ap'],
      ['flux_bh_sta', 'radio1', 'sta'],
      ['flux_bh_sta2', 'radio0', 'sta']
    ] as const) {
      const s = w[name]!;
      assert.deepEqual(
        [s.device, s.mode, s.wds, s.network, s.encryption, s.ssid, s.key],
        [radio, mode, '1', 'lan', 'sae', g.flux_bh_ap?.ssid, g.flux_bh_ap?.key],
        name
      );
    }
    assert.equal(w.flux_bh_ap?.hidden, '1');
    assert.equal(w.home?.ssid, 'Home', 'own networks untouched');
    assert.equal(ap.uci.network?.br?.stp, '1');
    assert.equal(ap.uci.flux?.backhaul?.stp_dev, 'br-lan');
    assert.ok(ap.log.indexOf('test') > ap.log.indexOf('apply') && ap.log.indexOf('test') < ap.log.indexOf('confirm'));

    // A second access point uses the same key: nothing changes on the Gateway.
    const before = structuredClone(g);
    await setUpLink(AP);
    assert.deepEqual(gw.uci.wireless, before);
  } finally {
    done();
  }
});

for (const [name, over, message] of [
  ['never connects', { status: () => linked({ link: { phase: 'hunting', connected: false } }) }, /could not connect/],
  ['the service does not start', { status: () => null }, /link service on this access point did not start/],
  [
    'the test fails',
    { status: () => linked({ test: { running: false, ok: false, why: 'noAnswer' } }) },
    /could not be reached/
  ],
  [
    'the test never ends',
    { status: () => linked({ test: { running: true, ok: null, why: '' } }) },
    /could not be reached/
  ],
  ['the cable is missing', { test: () => ({ ok: false, why: 'noCable' }) }, /network cable/]
] as [string, Partial<Ap>, RegExp][]) {
  test(`set up is undone at once: ${name}`, async () => {
    const { ap, done } = await house(over);
    const before = structuredClone(ap.uci);
    try {
      await assert.rejects(setUpLink(AP), message);
      assert.deepEqual(ap.uci, before, 'settings as before');
      assert.ok(ap.log.includes('rollback') && !ap.log.includes('confirm'));
    } finally {
      done();
    }
  });
}

test('set up stops before it touches the access point when the Gateway’s service does not run', async () => {
  const { ap, gw, done } = await house();
  try {
    gw.handlers['flux.backhaul.status'] = () => ubusError(4);
    await assert.rejects(setUpLink(AP), /link service on the Gateway did not start/);
    assert.deepEqual(ap.log, []);
  } finally {
    done();
  }
});

test('an access point out of reach when the setup fails goes back by its own timer; then a new try works', async () => {
  const { ap, done } = await house();
  const before = structuredClone(ap.uci);
  try {
    ap.test = () => {
      ap.gone = true;
      return { ok: true };
    };
    await assert.rejects(setUpLink(AP), /could not be reached/);
    Object.assign(ap, { gone: false, undoing: true });
    await assert.rejects(setUpLink(AP), /still going back/);
    // The timer: old settings are back, the changes are staged again in the session that made them.
    Object.assign(ap, { undoing: false, changes: { wireless: [['add', 'flux_bh_ap', 'wifi-iface']] } });
    ap.uci = before;
    ap.test = () => ({ ok: true });
    await setUpLink(AP);
    assert.ok(ap.uci.wireless?.flux_bh_sta);
  } finally {
    done();
  }
});

test('set up refuses before anything is applied: no 5 GHz, no bridge, changes of somebody else', async () => {
  const no5 = wifi();
  no5.radio1!.disabled = '1';
  const cases: [Partial<Ap>, RegExp][] = [
    [{ uci: { wireless: no5, network: await bridgeNet(), flux: {} } }, /no 5 GHz/],
    [
      { uci: { wireless: wifi(), network: { lan: { '.type': 'interface', device: 'eth0' } }, flux: {} } },
      /not a bridge/
    ],
    [{ changes: { wireless: [['set', 'home', 'ssid', 'Other']] } }, /outside Flux/]
  ];
  for (const [over, message] of cases) {
    const { ap, done } = await house(over);
    const before = structuredClone(ap.uci);
    try {
      await assert.rejects(setUpLink(AP), message);
      assert.ok(!ap.log.includes('apply'), String(message));
      assert.deepEqual(ap.uci, before, 'nothing stays staged');
    } finally {
      done();
    }
  }
});
async function bridgeNet(): Promise<Record<string, Section>> {
  return { br: { '.type': 'device', type: 'bridge', name: 'br-lan' }, lan: { '.type': 'interface', device: 'br-lan' } };
}

test('remove: everything Flux added goes, the owner’s own loop protection stays; refused without a cable', async () => {
  const { ap, done } = await house();
  const before = structuredClone(ap.uci);
  try {
    await setUpLink(AP);
    ap.status = () => linked({ cable: false });
    await assert.rejects(removeLinks(AP), /Connect its network cable first and wait/);
    assert.ok(ap.uci.wireless?.flux_bh_sta);
    ap.status = () => linked();
    await removeLinks(AP);
    assert.deepEqual(ap.uci, before);

    ap.uci.network!.br!.stp = '1';
    ap.status = () => linked({ test: { running: false, ok: true, why: '' } });
    await setUpLink(AP);
    assert.equal(ap.uci.flux?.backhaul, undefined, 'not marked: it was on before');
    await removeLinks(AP);
    assert.equal(ap.uci.network?.br?.stp, '1');
  } finally {
    done();
  }
});

test('remove on the Gateway takes its hidden networks away', async () => {
  const { gw, done } = await house();
  try {
    await setUpLink(AP);
    await removeLinks('');
    assert.deepEqual(Object.keys(gw.uci.wireless!), ['radio0', 'radio1', 'home']);
  } finally {
    done();
  }
});

test('removing an access point that has no cable changes nothing', async () => {
  const { ap, gw, done } = await house();
  try {
    await setUpLink(AP);
    ap.status = () => linked({ cable: false });
    const res = await removeBeaconFromNetwork({ ip: AP, name: 'Attic', restoreSnapshot: false } as never);
    assert.match(res.message, /Nothing was changed.*network cable first/);
    assert.equal(res.gatewayRemoved, false);
    assert.ok(!gw.calls.some((c) => c.method === 'remove_node'));
  } finally {
    done();
  }
});

test('the list: the Gateway first, then each access point with what it needs', async () => {
  const { ap, gw, done } = await house();
  try {
    let all = await loadBackhaul('Gateway', [
      target(),
      target({ ip: '192.168.1.3', name: 'Garage', signedIn: false }),
      target({ ip: '192.168.1.4', name: 'Shop', kind: 'mon' })
    ]);
    assert.deepEqual(
      all.map((r) => [r.name, r.ready, r.problem]),
      [
        ['Gateway', false, ''],
        ['Attic', false, ''],
        ['Garage', false, 'signIn'],
        ['Shop', false, 'monitored']
      ]
    );
    await setUpLink(AP);
    all = await loadBackhaul('Gateway', [target()]);
    assert.equal(linkVerdict(all[1]!, all).text, 'On the cable. 5 GHz link to Gateway is ready');
    ap.status = () => null;
    all = await loadBackhaul('Gateway', [target()]);
    assert.deepEqual([all[1]?.ready, all[1]?.status, linkVerdict(all[1]!, all).text], [true, null, 'Starting']);
    all = await loadBackhaul('Gateway', [target()], () => {
      throw new Error('gone');
    });
    assert.deepEqual([all[1]?.problem, all[1]?.error], ['failed', 'gone']);
    gw.handlers['flux.mesh.info'] = () => ({});
    assert.equal((await loadBackhaul('Gateway', []))[0]?.problem, 'update');
  } finally {
    done();
  }
});

test('the verdict says how the access point is connected', () => {
  const r = (over: Section = {}, link: Section | null = {}): BackhaulRouter => ({
    ip: AP,
    name: 'Attic',
    ready: true,
    problem: '',
    status: linked({
      ...over,
      link: link && { ...(linked().link as Section), ...link }
    }) as unknown as BackhaulStatus
  });
  const gw: BackhaulRouter = { ...r({ id: '02:00:00:00:00:01' }, null), ip: '', name: 'Gateway' };
  const say = (x: BackhaulRouter) => {
    const v = linkVerdict(x, [gw, x]);
    return `${v.tone}: ${v.text}`;
  };
  assert.equal(say({ ...r(), ready: false }), 'off: Network cable only');
  assert.equal(say(r({ cable: false })), 'ok: 5 GHz link to Gateway');
  assert.equal(say(r({ cable: false }, { band: '24' })), 'warn: 2.4 GHz link to Gateway');
  assert.equal(say(r({ cable: false }, { parent: 'x' })), 'ok: 5 GHz link to another router');
  assert.equal(say(r({}, { connected: false })), 'warn: On the cable. No wireless link right now');
  assert.equal(say(r({ cable: false }, { phase: 'hunting' })), 'warn: Looking for a router to connect to');
  assert.deepEqual(
    [isWirelessOnly(r()), isWirelessOnly(r({ cable: false })), isWirelessOnly(gw)],
    [false, true, false]
  );
  assert.deepEqual(linkFacts(r({}, { hop: 2 }).status), [
    'Signal -55 dBm',
    'about 430 Mbps',
    '2 wireless hops to the Gateway'
  ]);
  assert.deepEqual(linkFacts(r({}, { connected: false }).status), []);
  const events = ['connected', 'lost', 'weak', 'gateway', 'refused', 'faster', 'back5', 'try24', 'try5', 'newer-code'];
  const log = linkLog(r({ log: events.map((what, at) => ({ at, what })) }).status);
  assert.equal(log.length, 9, 'a code this version does not know is left out');
  assert.equal(log[0]?.at, 8, 'newest first');
  assert.deepEqual(linkLog(null), []);
});

test('the Gateway keeps its hidden networks while an access point may depend on them', () => {
  const r = (over: Partial<BackhaulRouter>): BackhaulRouter => ({
    ip: AP,
    name: 'x',
    ready: false,
    status: null,
    problem: '',
    ...over
  });
  const gw = (children = 0) => r({ ip: '', ready: true, status: { children } as BackhaulStatus });
  assert.ok(canTurnOff([gw(), r({}), r({ problem: 'monitored' })]));
  assert.ok(!canTurnOff([gw(1), r({})]), 'somebody is connected');
  assert.ok(!canTurnOff([gw(), r({ ready: true })]));
  for (const problem of ['signIn', 'failed', 'update'] as const)
    assert.ok(!canTurnOff([gw(), r({ problem })]), problem);
  assert.ok(!canTurnOff([r({ ip: '' }), r({})]), 'nothing to turn off');
  assert.ok(!canTurnOff([]));
});

test('the LAN bridge: found behind a VLAN, by name; anything else is refused', () => {
  const net = {
    a: { '.type': 'device', type: 'bridge', name: 'br-lan', stp: '1' },
    lan: { '.type': 'interface', device: 'br-lan.1' }
  };
  assert.deepEqual(lanBridge(net as never), { section: 'a', name: 'br-lan', protected: true });
  assert.equal(lanBridge({ lan: { '.type': 'interface', device: 'x;y' } } as never), null);
  assert.equal(lanBridge({} as never), null);
});

test('the links never show up as Wi-Fi networks, but copies of the settings keep them', async () => {
  const { gw, done } = await house();
  try {
    await setUpLink(AP);
    assert.ok(gw.uci.wireless?.flux_bh_ap);
    assert.deepEqual(Object.keys(await getUciConfig('wireless')), ['radio0', 'radio1', 'home']);
    assert.ok((await getWholeUciConfig('wireless')).flux_bh_ap);
    assert.deepEqual(Object.keys(await getUciConfig('wireless', getBeaconClient(AP))), ['radio0', 'radio1', 'home']);
    const same = { a: 1 };
    assert.equal(withoutRouterLinks(same), same);
    assert.equal(defaultUbusClient.targetIp, '');
  } finally {
    done();
  }
  for (const f of ['src/lib/snapshots.ts', 'src/lib/changeHistory.ts']) {
    assert.match(readFileSync(f, 'utf8'), /getWholeUciConfig\(/, `${f} compares and restores the whole file`);
  }
});

test('access points connected over the link are routers, not devices', async () => {
  const wifiStatus = {
    radio1: {
      config: { band: '5g' },
      interfaces: [
        { section: 'home', ifname: 'phy1-ap0', config: { mode: 'ap' } },
        { section: 'flux_bh_ap', ifname: 'phy1-ap1', config: { mode: 'ap' } }
      ]
    }
  };
  const { apIfaces } = nodeClientScope(fixture({ devStatus: {}, wifiStatus, ifaceDump: null }));
  assert.deepEqual(
    apIfaces.map((a) => a.ifname),
    ['phy1-ap0']
  );
  const asked: string[] = [];
  const clients = (name: string, mac: string) => () => {
    asked.push(name);
    return { freq: 5180, clients: { [mac]: { signal: -50 } } };
  };
  const r = createMockRouter({
    handlers: {
      'network.wireless.status': () => wifiStatus,
      'hostapd.phy1-ap0.get_clients': clients('home', '02:aa:00:00:00:01'),
      'hostapd.phy1-ap1.get_clients': clients('link', '02:aa:00:00:00:02')
    }
  });
  try {
    assert.deepEqual(await getAssociatedCountsByIfname(), { 'phy1-ap0': 1 });
    await getClients().catch(() => null);
    assert.ok(asked.includes('home') && !asked.includes('link'));
  } finally {
    r.restore();
  }
});

test('packaging: installed, readable and testable by the page, enabled on test routers', () => {
  const read = (p: string) => readFileSync(p, 'utf8');
  const mk = read('openwrt/Makefile');
  for (const f of ['libexec/flux/backhaul.uc', 'libexec/flux/backhaul-rules.uc']) assert.ok(mk.includes(f), f);
  assert.match(mk, /init\.d\/flux-backhaul/);
  for (const dep of ['ucode-mod-ubus', 'ucode-mod-uci', 'ucode-mod-uloop']) assert.ok(mk.includes(`+${dep}`), dep);
  const acl = JSON.parse(read('openwrt/files/usr/share/rpcd/acl.d/flux.json'));
  assert.deepEqual(acl.flux.read.ubus['flux.backhaul'], ['status']);
  assert.deepEqual(acl.flux.write.ubus['flux.backhaul'], ['test']);
  // An upgrade only starts a new service; without `enable` it is gone after the next restart.
  assert.match(read('openwrt/files-mesh/etc/uci-defaults/92-flux-mesh'), /init\.d\/flux-backhaul enable/);
  assert.match(read('openwrt/files/etc/uci-defaults/90-flux'), /init\.d\/flux-usage enable/);
  assert.match(read('scripts/hil/deploy.sh'), /flux-backhaul enable; \/etc\/init\.d\/flux-backhaul start/);
  // Found in the virtual lab: ubus refused every call from the browser (it adds its session to the arguments).
  const service = read('openwrt/files-mesh/usr/libexec/flux/backhaul.uc');
  assert.match(service, /const WEB = \{ ubus_rpc_session: '' \}/);
  assert.equal(service.match(/args: WEB/g)?.length, 2);
  assert.doesNotMatch(service, /args: \{/);
});
