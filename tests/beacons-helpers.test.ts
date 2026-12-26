// U-R5b: logic taken out of screens/Beacons.svelte into src/lib (view helpers, join checks, join steps, live names).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanPastedSecret,
  conflictText,
  managedFromNode,
  clockText,
  nodeStatuses,
  nodesSignature,
  outOfSync,
  prefillFromApState,
  prefillFromPreview,
  routerModeLabel,
  suggestGw,
  suggestSatIp,
  type JoinPreview,
  type MeshNode,
  type NodeStatusCtx
} from '../src/lib/beaconsView';
import {
  adoptAddressProblem,
  adoptChangesNetwork,
  adoptReview,
  joinSecretProblem,
  monitorIpPlan
} from '../src/lib/beaconsJoin';
import {
  executeAdoptJoin,
  executeMonitorJoin,
  previewJoin,
  type JoinRunDeps,
  type JoinUi
} from '../src/lib/beaconsJoinRun';
import { enrichLivePeerHostnames } from '../src/lib/beaconsLive';
import { addPasswordToJoinCode, generateJoinKey } from '../src/lib/meshCrypto';
import type { ApState } from '../src/lib/apMode';
import type { ClockSyncResult } from '../src/lib/timeSync';
import type { UbusClient } from '../src/lib/ubus';

const KEY = 'K7QM-2XPA-9RTD-4WNB-HC3E';

function preview(over: Partial<JoinPreview> = {}): JoinPreview {
  return {
    ok: true,
    main_ip: '192.168.1.1',
    mask: '255.255.255.0',
    used_ips: ['192.168.1.1', '192.168.1.3'],
    current_ip: '192.168.1.1',
    current_mask: '255.255.255.0',
    ip_conflict: 'gateway',
    suggested_ip: '192.168.1.4',
    ...over
  };
}

const AP = {
  currentMode: 'router',
  lanProto: 'static',
  lanIp: '192.168.8.1',
  lanNetmask: '255.255.255.0',
  lanGateway: '',
  lanDns: '',
  canBridgeWanPort: true
} as unknown as ApState;

test('suggestSatIp / suggestGw: never the .1 for a satellite, .1 as the gateway guess', () => {
  assert.equal(suggestSatIp('192.168.1.1'), '192.168.1.2');
  assert.equal(suggestSatIp('192.168.1.7'), '192.168.1.7');
  assert.equal(suggestSatIp(''), '192.168.1.2');
  assert.equal(suggestGw('10.0.0.9'), '10.0.0.1');
  assert.equal(suggestGw('nonsense'), '192.168.1.1');
});

test('routerModeLabel and conflictText', () => {
  assert.equal(routerModeLabel({ mode: 'monitor', role: 'agent' }), 'Monitored AP');
  assert.equal(routerModeLabel({ role: 'controller' }), 'Gateway');
  assert.equal(routerModeLabel({ role: 'agent', mode: 'adopt' }), 'Adopted AP');
  assert.match(conflictText('gateway'), /Gateway address/);
  assert.match(conflictText('peer'), /another beacon/);
  assert.match(conflictText('outside_subnet'), /Different network/);
  assert.equal(conflictText('ok'), '');
});

test('outOfSync: only Adopted APs, by revision or by a failed sync', () => {
  const ap: MeshNode = { ip: '192.168.1.3', role: 'agent', mode: 'adopt', profile_rev: 'r1' };
  assert.equal(outOfSync(ap, 'r1', []), false);
  assert.equal(outOfSync(ap, 'r2', []), true);
  assert.equal(outOfSync(ap, 'r1', ['192.168.1.3']), true);
  assert.equal(outOfSync({ ...ap, mode: 'monitor' }, 'r2', ['192.168.1.3']), false);
  assert.equal(outOfSync({ ...ap, role: 'controller' }, 'r2', []), false);
  assert.equal(outOfSync({ ...ap, profile_rev: '' }, 'r2', []), false);
});

test('nodeStatuses: chips for an Adopted AP, a Gateway row and an AP looking at its Gateway', () => {
  const ctx: NodeStatusCtx = {
    isAgent: false,
    auth: {},
    syncing: '',
    updates: new Map([['192.168.1.3', { hasUpdate: true, availableVersion: '1.4.0-r2' }]]),
    gwRev: 'r2',
    outIps: []
  };
  const n: MeshNode = { ip: '192.168.1.3', role: 'agent', mode: 'adopt', profile_rev: 'r1', online: true };
  assert.deepEqual(
    nodeStatuses(n, ctx).map((s) => s.label),
    ['Online', 'Out of sync', 'Not signed in', 'Update 1.4.0']
  );
  assert.deepEqual(
    nodeStatuses(n, { ...ctx, syncing: '192.168.1.3', auth: { '192.168.1.3': { authenticated: true } } }).map(
      (s) => s.label
    ),
    ['Online', 'Syncing…', 'Update 1.4.0']
  );
  assert.deepEqual(
    nodeStatuses({ ...n, online: false }, ctx).map((s) => s.label),
    ['Offline', 'Out of sync', 'Update 1.4.0']
  );
  assert.deepEqual(
    nodeStatuses(n, { ...ctx, isAgent: true }).map((s) => s.label),
    ['Online']
  );
  assert.deepEqual(
    nodeStatuses({ ...n, mode: 'monitor' }, { ...ctx, updates: new Map() }).map((s) => s.label),
    ['Online', 'Not signed in']
  );
});

test('nodesSignature ignores order and notices a change', () => {
  const a: MeshNode = { ip: '192.168.1.3', name: 'a' };
  const b: MeshNode = { ip: '192.168.1.4', name: 'b' };
  assert.equal(nodesSignature([a, b]), nodesSignature([b, a]));
  assert.notEqual(nodesSignature([a, b]), nodesSignature([a, { ...b, online: false }]));
});

test('managedFromNode copies only the fields that are set', () => {
  assert.deepEqual(managedFromNode({ ip: 'x', name: 'n', signal: -60 }, '192.168.1.3'), {
    ip: '192.168.1.3',
    name: 'n',
    signal: -60
  });
});

test('cleanPastedSecret: neither field keeps whitespace; a key is upper-case', () => {
  assert.equal(cleanPastedSecret('code', '  FM5.ab c\n'), 'FM5.abc');
  assert.equal(cleanPastedSecret('key', ' k7qm-2xpa-9rtd-4wnb-hc3e\n '), KEY);
  assert.equal(cleanPastedSecret('key', `${KEY}-extra`), KEY);
});

test('clockText counts down as m:ss', () => {
  assert.deepEqual([600_000, 61_000, 9_001, 0, -5].map(clockText), ['10:00', '1:01', '0:10', '0:00', '0:00']);
});

test('prefillFromPreview: new router takes the suggestion; an existing AP keeps its address', () => {
  const fresh = prefillFromPreview(preview(), AP);
  assert.deepEqual(fresh, {
    apProto: 'static',
    apIp: '192.168.1.4',
    apGw: '192.168.1.1',
    monitorIp: '192.168.1.4',
    editAp: true
  });
  const ap = { ...AP, currentMode: 'wired_ap', lanIp: '192.168.1.9', lanGateway: '192.168.1.1' } as ApState;
  const kept = prefillFromPreview(preview({ current_ip: '192.168.1.9', ip_conflict: 'ok', current_gw: '' }), ap);
  assert.equal(kept.apIp, '192.168.1.9');
  assert.equal(kept.apGw, '192.168.1.1');
  assert.equal(kept.monitorIp, '192.168.1.9');
  assert.equal(kept.editAp, false);
  assert.equal(prefillFromPreview(preview(), { ...AP, lanProto: 'dhcp' }).apProto, 'dhcp');
});

test('prefillFromApState: from this router when there is no preview', () => {
  assert.deepEqual(prefillFromApState({ ...AP, lanIp: '10.0.0.1' }), {
    apProto: 'static',
    apIp: '10.0.0.2',
    apGw: '10.0.0.1'
  });
});

test('joinSecretProblem: code first, then a well-formed key; codes from an older Flux say so', () => {
  assert.match(joinSecretProblem('', KEY), /Paste the join code/);
  assert.match(joinSecretProblem('FM5.x', '48291037'), /20-character one-time key/);
  assert.equal(joinSecretProblem('FM5.x', KEY), '');
  assert.match(joinSecretProblem(addPasswordToJoinCode('FM5.x', KEY, 'pw'), generateJoinKey()), /Wrong one-time key/);
  for (const old of ['FM3.x', 'FM3P.x', 'FM4P.x']) assert.match(joinSecretProblem(old, KEY), /older Flux version/);
  assert.match(joinSecretProblem('hello', KEY), /not a complete Flux join code/);
});

test('monitorIpPlan: only a resolved conflict moves the LAN, and only to a free address', () => {
  const p = preview({ current_ip: '192.168.1.1' });
  assert.deepEqual(monitorIpPlan(false, '192.168.1.4', p, ''), {
    changingIp: false,
    nextIp: '192.168.1.4',
    problem: ''
  });
  assert.deepEqual(monitorIpPlan(true, ' 192.168.1.4 ', p, ''), {
    changingIp: true,
    nextIp: '192.168.1.4',
    problem: ''
  });
  assert.match(monitorIpPlan(true, '192.168.1.300', p, '').problem, /valid IPv4/);
  assert.match(monitorIpPlan(true, '192.168.1.3', p, '').problem, /unused IP/);
  assert.equal(monitorIpPlan(true, '192.168.8.1', null, '192.168.8.1').changingIp, false);
});

test('adoptChangesNetwork / adoptAddressProblem / adoptReview', () => {
  assert.equal(adoptChangesNetwork(false, AP, '192.168.8.1', '', 'static'), true);
  assert.equal(adoptChangesNetwork(true, AP, '192.168.8.1', '', 'static'), false);
  assert.equal(adoptChangesNetwork(true, AP, '192.168.8.2', '', 'static'), true);
  assert.equal(adoptChangesNetwork(true, null, '192.168.8.2', '', 'static'), false);
  assert.match(adoptAddressProblem('static', 'x', ''), /router address/);
  assert.match(adoptAddressProblem('static', '192.168.1.4', 'y'), /Gateway address/);
  assert.equal(adoptAddressProblem('dhcp', 'x', 'y'), '');

  const p = preview();
  assert.deepEqual(adoptReview(p, 'static', '192.168.1.4', '192.168.1.1', false), {
    ipConflict: 'ok',
    gwDiffers: false,
    invalid: false
  });
  assert.equal(adoptReview(p, 'static', '192.168.1.1', '192.168.1.1', false).invalid, true);
  const foreign = adoptReview(p, 'static', '192.168.1.4', '192.168.1.254', false);
  assert.equal(foreign.gwDiffers, true);
  assert.equal(foreign.invalid, true);
  assert.equal(adoptReview(p, 'static', '192.168.1.4', '192.168.1.254', true).invalid, false);
  assert.deepEqual(adoptReview(p, 'dhcp', '', '', false), { ipConflict: 'ok', gwDiffers: false, invalid: false });
});

// ---- join steps with recorded calls ----

interface Rec {
  calls: [string, string, unknown][];
  passwords: string[];
  wiredAp: unknown[];
  rollbacks: [string, Record<string, unknown>][];
  finalized: boolean[];
  toasts: [string, string][];
  loads: unknown[][];
  closed: number;
}

function harness(replies: Record<string, unknown>, clock: ClockSyncResult['status'] = 'ok', failPassword = false) {
  const rec: Rec = {
    calls: [],
    passwords: [],
    wiredAp: [],
    rollbacks: [],
    finalized: [],
    toasts: [],
    loads: [],
    closed: 0
  };
  const deps: JoinRunDeps = {
    call: (async (obj: string, method: string, params: unknown) => {
      rec.calls.push([obj, method, params]);
      const r = replies[`${obj}.${method}`];
      if (r instanceof Error) throw r;
      return r;
    }) as JoinRunDeps['call'],
    setPassword: async (pw) => {
      rec.passwords.push(pw);
      if (failPassword) throw new Error('denied');
    },
    applyWiredAp: async (opts) => {
      rec.wiredAp.push(opts);
    },
    finalizeApServices: async (d) => {
      rec.finalized.push(d);
      return [];
    },
    startRollbackConfirm: ((label: string, opts: Record<string, unknown>) => {
      rec.rollbacks.push([label, opts]);
    }) as unknown as JoinRunDeps['startRollbackConfirm'],
    ensureRouterClockSynced: async () => ({ status: clock, message: `clock ${clock}` })
  };
  const ui: JoinUi = {
    toast: (m, k) => rec.toasts.push([m, k]),
    closeAndClear: () => {
      rec.closed++;
    },
    load: async (...a: unknown[]) => {
      rec.loads.push(a);
    }
  };
  return { rec, deps, ui };
}

test('previewJoin: blocked clock, bad code, refused preview, older flux-mesh, and the Gateway password', async () => {
  const blocked = harness({}, 'clock_suspect');
  assert.equal((await previewJoin('FM5.plain', KEY, false, blocked.deps)).kind, 'blocked');
  assert.equal(blocked.rec.calls.length, 0, 'nothing is asked before the clock is trusted');

  const bad = harness({});
  const outBad = await previewJoin('FM5P.tampered', KEY, false, bad.deps);
  assert.equal(outBad.kind, 'invalid');

  const refused = harness({ 'flux.mesh.preview_join': { ok: false, message: 'expired' } });
  const outRefused = await previewJoin('FM5.plain', KEY, false, refused.deps);
  assert.deepEqual(outRefused.kind === 'invalid' && outRefused.message, 'expired');

  const legacy = harness({ 'flux.mesh.preview_join': new Error('no method') });
  const outLegacy = await previewJoin('FM5.plain', KEY, false, legacy.deps);
  assert.ok(outLegacy.kind === 'ok' && outLegacy.preview === null);

  const ok = harness({ 'flux.mesh.preview_join': preview() });
  const code = addPasswordToJoinCode('FM5.abc', KEY, 'GwSecret!9');
  const out = await previewJoin(code, KEY, false, ok.deps);
  assert.ok(out.kind === 'ok');
  if (out.kind === 'ok') {
    assert.equal(out.preview?.main_ip, '192.168.1.1');
    assert.equal(out.gwPassword, 'GwSecret!9');
    assert.deepEqual(out.secret, { joinCode: 'FM5.abc', key: KEY });
  }
  assert.deepEqual(ok.rec.calls[0], ['flux.mesh', 'preview_join', { code: 'FM5.abc', key: KEY }]);
});

const SECRET = { joinCode: 'FM5.abc', key: KEY };

test('executeMonitorJoin: plain join syncs the password, closes and reloads', async () => {
  const h = harness({ 'flux.mesh.join': { ok: true, message: 'Joined as monitor' } });
  await executeMonitorJoin(
    { secret: SECRET, syncTimeAndCountry: false, password: { enabled: true, password: 'pw' }, lanMove: null },
    h.ui,
    h.deps
  );
  assert.deepEqual(h.rec.calls, [
    ['flux.mesh', 'join', { code: 'FM5.abc', key: KEY, monitor: true, ntp_sync: false, country_sync: false }]
  ]);
  assert.deepEqual(h.rec.passwords, ['pw']);
  assert.equal(h.rec.closed, 1);
  assert.deepEqual(h.rec.toasts, [['Joined as monitor', 'success']]);
  assert.equal(h.rec.loads.length, 1);
});

test('executeMonitorJoin: a LAN move is staged and applied under rollback, then confirmed at the new address', async () => {
  const h = harness({ 'flux.mesh.join': { ok: true } }, 'ok', true);
  await executeMonitorJoin(
    {
      secret: SECRET,
      syncTimeAndCountry: true,
      password: { enabled: true, password: 'pw' },
      lanMove: { ip: '192.168.1.4', mask: '255.255.255.0' }
    },
    h.ui,
    h.deps
  );
  assert.deepEqual(h.rec.calls.slice(1), [
    ['uci', 'set', { config: 'network', section: 'lan', values: { ipaddr: '192.168.1.4', netmask: '255.255.255.0' } }],
    ['uci', 'apply', { rollback: true, timeout: 90 }]
  ]);
  assert.equal(h.rec.rollbacks.length, 1);
  assert.equal(h.rec.rollbacks[0]?.[1].newIp, '192.168.1.4');
  assert.equal(h.rec.rollbacks[0]?.[1].timeout, 90);
  assert.deepEqual(h.rec.toasts, [['Joined, but password sync failed: denied', 'error']]);
  assert.equal(h.rec.loads.length, 0, 'no reload before the user confirms');
});

test('executeMonitorJoin / executeAdoptJoin: a refused join changes nothing', async () => {
  for (const run of [
    (h: ReturnType<typeof harness>) =>
      executeMonitorJoin(
        {
          secret: SECRET,
          syncTimeAndCountry: true,
          password: { enabled: true, password: 'pw' },
          lanMove: { ip: '192.168.1.4', mask: '255.255.255.0' }
        },
        h.ui,
        h.deps
      ),
    (h: ReturnType<typeof harness>) =>
      executeAdoptJoin(
        {
          secret: SECRET,
          password: { enabled: true, password: 'pw' },
          apState: AP,
          netChanged: true,
          proto: 'static',
          ip: '192.168.1.4',
          gw: '192.168.1.1',
          preview: preview()
        },
        h.ui,
        h.deps
      )
  ]) {
    const h = harness({ 'flux.mesh.join': { ok: false, message: 'expired' } });
    await run(h);
    assert.equal(h.rec.calls.length, 1);
    assert.deepEqual(h.rec.passwords, []);
    assert.deepEqual(h.rec.wiredAp, []);
    assert.deepEqual(h.rec.rollbacks, []);
    assert.equal(h.rec.closed, 0);
    assert.deepEqual(h.rec.toasts, [['expired', 'error']]);
  }
});

test('executeAdoptJoin: converts to a Wired AP under rollback with the reviewed addresses', async () => {
  const h = harness({ 'flux.mesh.join': { ok: true, ssid: 'Home' } });
  await executeAdoptJoin(
    {
      secret: SECRET,
      password: { enabled: false, password: 'pw' },
      apState: AP,
      netChanged: true,
      proto: 'static',
      ip: '192.168.1.4',
      gw: '192.168.1.1',
      preview: preview({ mask: '255.255.255.0' })
    },
    h.ui,
    h.deps
  );
  assert.deepEqual(h.rec.passwords, []);
  assert.equal(h.rec.wiredAp.length, 1);
  assert.deepEqual(
    (({ lanProto, lanIp, lanNetmask, lanGateway, lanDns, includeWanPort, disableServices, syncWifi, wifiSsid }) => ({
      lanProto,
      lanIp,
      lanNetmask,
      lanGateway,
      lanDns,
      includeWanPort,
      disableServices,
      syncWifi,
      wifiSsid
    }))(h.rec.wiredAp[0] as Record<string, unknown>),
    {
      lanProto: 'static',
      lanIp: '192.168.1.4',
      lanNetmask: '255.255.255.0',
      lanGateway: '192.168.1.1',
      lanDns: '192.168.1.1',
      includeWanPort: true,
      disableServices: true,
      syncWifi: false,
      wifiSsid: 'Home'
    }
  );
  assert.equal(h.rec.rollbacks[0]?.[0], 'Wired Access Point & Mesh Join');
  assert.equal(h.rec.rollbacks[0]?.[1].newIp, '192.168.1.4');
  assert.equal(h.rec.loads.length, 0, 'reload waits for Keep');
  await (h.rec.rollbacks[0]?.[1].onKeep as () => Promise<void>)();
  assert.deepEqual(h.rec.finalized, [true]);
  assert.equal(h.rec.loads.length, 1);
});

test('executeAdoptJoin: same address under DHCP gives no newIp; an unchanged AP just reloads', async () => {
  const dhcp = harness({ 'flux.mesh.join': { ok: true } });
  await executeAdoptJoin(
    {
      secret: SECRET,
      password: { enabled: false, password: '' },
      apState: AP,
      netChanged: true,
      proto: 'dhcp',
      ip: '',
      gw: '',
      preview: null
    },
    dhcp.ui,
    dhcp.deps
  );
  assert.equal('newIp' in (dhcp.rec.rollbacks[0]?.[1] ?? {}), false);

  const same = harness({ 'flux.mesh.join': { ok: true } });
  await executeAdoptJoin(
    {
      secret: SECRET,
      password: { enabled: false, password: '' },
      apState: AP,
      netChanged: false,
      proto: 'static',
      ip: '192.168.8.1',
      gw: '',
      preview: null
    },
    same.ui,
    same.deps
  );
  assert.deepEqual(same.rec.wiredAp, []);
  assert.deepEqual(same.rec.rollbacks, []);
  assert.equal(same.rec.loads.length, 1);
});

test('enrichLivePeerHostnames: signed-in online peers get live fields; others keep discovery values', async () => {
  const nodes: MeshNode[] = [
    { ip: '192.168.1.1', name: 'gw', self: true },
    { ip: '192.168.1.3', name: 'old', mode: 'adopt' },
    { ip: '192.168.1.4', name: 'offline', online: false },
    { ip: '192.168.1.5', name: 'not-signed-in' }
  ];
  const asked: string[] = [];
  const out = await enrichLivePeerHostnames(nodes, {
    autoAuthenticate: async (ips) => {
      asked.push(...ips);
    },
    isAuthenticated: (ip) => ip === '192.168.1.3',
    clientFor: () =>
      ({ call: async () => ({ mode: 'monitor', profile_rev: '', backhaul: 'wireless' }) }) as unknown as UbusClient,
    hostnameOf: async () => 'live-name'
  });
  assert.deepEqual(asked, ['192.168.1.3', '192.168.1.5']);
  assert.deepEqual(out[1], {
    ip: '192.168.1.3',
    name: 'live-name',
    mode: 'monitor',
    profile_rev: '',
    backhaul: 'wireless'
  });
  assert.deepEqual(out.slice(2), nodes.slice(2));
  assert.equal(out[0], nodes[0]);
  assert.equal(await enrichLivePeerHostnames([nodes[0]!]).then((r) => r.length), 1);
});
