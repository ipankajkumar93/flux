// U-SCHED-AP: Wi-Fi schedules on Adopted APs (copies of the Gateway's) and Monitored APs (their own).
// The mock router plays the access point; a small fake plays the Gateway.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultUbusClient, type UbusClient } from '../src/lib/ubus';
import {
  apClockWarning,
  mirrorId,
  mirrorSchedulesToAp,
  mirrorToAdoptedAps,
  planApMirror,
  removeMirroredSchedules,
  type MeshTarget
} from '../src/lib/wifiScheduleMesh';
import {
  deleteWifiSchedule,
  parseWifiSchedules,
  saveWifiSchedule,
  sectionIdFor,
  WIFISCHED_CRON_LINE,
  WIFISCHED_CRON_PATH,
  type WifiSchedule
} from '../src/lib/wifiSchedule';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const AP_WIRELESS = {
  radio0: { '.type': 'wifi-device', type: 'mac80211', band: '5g' },
  ap_home: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home' },
  ap_kids: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Kids' },
  bh: { '.type': 'wifi-iface', device: 'radio0', mode: 'mesh', network: 'lan', ssid: 'Backhaul' }
};

function sched(id: string, ssid: string, over: Partial<WifiSchedule> = {}): WifiSchedule {
  return {
    id,
    ssid,
    enabled: true,
    days: ['mon', 'tue'],
    offFrom: '22:00',
    offTo: '06:30',
    mirror: true,
    origin: 'local',
    ...over
  };
}

/** Gateway stand-in: only answers `uci get` for its flux config. */
function fakeGateway(flux: Record<string, Record<string, unknown>>): UbusClient {
  return {
    ...defaultUbusClient,
    targetIp: '',
    call: (async (object: string, method: string, params?: Record<string, unknown>) => {
      if (object === 'uci' && method === 'get' && params?.config === 'flux') return { values: flux };
      if (object === 'uci' && method === 'get') return { values: {} };
      return {};
    }) as UbusClient['call']
  };
}

const adoptedAp: MeshTarget = { ip: '192.168.1.20', name: 'Attic AP', kind: 'adopt', signedIn: true };

test('planApMirror copies only mirrored schedules for SSIDs the AP has, and never touches its own', () => {
  const gw = [
    sched('wifisched_home', 'Home'),
    sched('wifisched_guest', 'Guest'), // the AP has no Guest network
    sched('wifisched_kids', 'Kids', { mirror: false }) // user turned mirroring off
  ];
  const apFlux = {
    own: { '.type': 'wifisched', '.name': 'own', ssid: 'Home', off_from: '01:00', off_to: '02:00' },
    [mirrorId('wifisched_old')]: { '.type': 'wifisched', '.name': 'x', ssid: 'Home', origin: 'gateway' }
  };
  const plan = planApMirror(gw, apFlux as never, ['Home', 'Kids']);
  assert.deepEqual(
    plan.set.map((s) => [s.id, s.exists, s.values.origin, s.values.mirror]),
    [[mirrorId('wifisched_home'), false, 'gateway', '0']]
  );
  assert.deepEqual(plan.del, [mirrorId('wifisched_old')], 'a copy the Gateway no longer has is removed');
  assert.ok(!plan.del.includes('own'), "the AP's own schedule stays");
});

test('planApMirror is idempotent and never overwrites a foreign section with the same name', () => {
  const gw = [sched('wifisched_home', 'Home')];
  const first = planApMirror(gw, {}, ['Home']);
  const applied = Object.fromEntries(first.set.map((s) => [s.id, { '.type': 'wifisched', ...s.values }]));
  assert.deepEqual(planApMirror(gw, applied as never, ['Home']), { set: [], del: [] });

  const clash = { [mirrorId('wifisched_home')]: { '.type': 'rule', ssid: 'Home' } };
  assert.deepEqual(planApMirror(gw, clash as never, ['Home']).set, []);
  // Copies on an AP are never copied again (a Gateway that was once an AP).
  assert.deepEqual(planApMirror([sched('x', 'Home', { origin: 'gateway' })], {}, ['Home']).set, []);
});

test('mirrorId keeps UCI section names valid', () => {
  assert.match(mirrorId('wifisched_home_2'), /^wsgw_[A-Za-z0-9_]+$/);
  assert.match(mirrorId('weird-id.with;chars'), /^wsgw_[A-Za-z0-9_]+$/);
});

test('mirrorSchedulesToAp writes the copies, applies once, adds the cron line; dryRun writes nothing', async () => {
  const router = createMockRouter({ uci: { flux: {}, wireless: AP_WIRELESS }, files: { [WIFISCHED_CRON_PATH]: '' } });
  try {
    const gw = [sched('wifisched_home', 'Home'), sched('wifisched_kids', 'Kids')];
    assert.equal(await mirrorSchedulesToAp(gw, defaultUbusClient, true), 2);
    assert.ok(!router.calls.some((c) => c.object === 'uci' && ['add', 'set', 'apply'].includes(c.method)));

    assert.equal(await mirrorSchedulesToAp(gw, defaultUbusClient), 2);
    const copies = parseWifiSchedules(router.uci.flux as never);
    assert.deepEqual(copies.map((c) => [c.ssid, c.origin]).sort(), [
      ['Home', 'gateway'],
      ['Kids', 'gateway']
    ]);
    assert.equal(router.calls.filter((c) => c.object === 'uci' && c.method === 'apply').length, 1);
    assert.match(router.files[WIFISCHED_CRON_PATH] ?? '', new RegExp(WIFISCHED_CRON_LINE.replace(/[*]/g, '\\*')));

    // Second run: nothing changes, nothing is applied.
    const applies = router.calls.filter((c) => c.method === 'apply').length;
    assert.equal(await mirrorSchedulesToAp(gw, defaultUbusClient), 0);
    assert.equal(router.calls.filter((c) => c.method === 'apply').length, applies);

    // The Gateway drops Kids: the AP copy goes too.
    assert.equal(await mirrorSchedulesToAp([gw[0]!], defaultUbusClient), 1);
    assert.deepEqual(
      parseWifiSchedules(router.uci.flux as never).map((c) => c.ssid),
      ['Home']
    );
  } finally {
    router.restore();
  }
});

test('copies of Gateway schedules are read-only on the AP, and a local schedule never reuses one', async () => {
  const id = mirrorId('wifisched_home');
  const router = createMockRouter({
    uci: { flux: { [id]: { '.type': 'wifisched', ssid: 'Home', origin: 'gateway', days: ['mon'] } } },
    files: { [WIFISCHED_CRON_PATH]: '' }
  });
  try {
    await assert.rejects(
      saveWifiSchedule({ id, ssid: 'Home', enabled: false, days: ['mon'], offFrom: '22:00', offTo: '06:00' }),
      /comes from the Gateway/
    );
    await assert.rejects(deleteWifiSchedule(id), /comes from the Gateway/);
    assert.deepEqual(sectionIdFor('Home', router.uci.flux as never, { days: ['mon'], offFrom: '22:00', offTo: '06:00' }), { id: 'wifisched_home', exists: false });
    const newId = await saveWifiSchedule({
      ssid: 'Home',
      enabled: true,
      days: ['sat'],
      offFrom: '01:00',
      offTo: '02:00'
    });
    assert.notEqual(newId, id);
    assert.equal((router.uci.flux as Record<string, Record<string, unknown>>)[id]?.origin, 'gateway');
  } finally {
    router.restore();
  }
});

test('removeMirroredSchedules deletes only the copies (AP leaves the mesh)', async () => {
  const router = createMockRouter({
    uci: {
      flux: {
        [mirrorId('a')]: { '.type': 'wifisched', ssid: 'Home', origin: 'gateway' },
        mine: { '.type': 'wifisched', ssid: 'Home' },
        mesh: { '.type': 'mesh', origin: 'gateway' }
      }
    }
  });
  try {
    assert.equal(await removeMirroredSchedules(defaultUbusClient), 1);
    assert.deepEqual(Object.keys(router.uci.flux ?? {}).sort(), ['mesh', 'mine']);
    assert.equal(await removeMirroredSchedules(defaultUbusClient), 0, 'nothing left: no second apply');
  } finally {
    router.restore();
  }
});

test('mirrorToAdoptedAps reports APs that are not signed in or fail, and still updates the others', async () => {
  const router = createMockRouter({ uci: { flux: {}, wireless: AP_WIRELESS }, files: { [WIFISCHED_CRON_PATH]: '' } });
  const gw = fakeGateway({ wifisched_home: { '.type': 'wifisched', ssid: 'Home', days: ['mon'] } });
  const broken = { ...defaultUbusClient, call: async () => Promise.reject(new Error('Beacon unreachable')) };
  try {
    const rows = await mirrorToAdoptedAps(
      [
        adoptedAp,
        { ip: '192.168.1.21', name: 'Garage', kind: 'adopt', signedIn: false },
        { ip: '192.168.1.22', name: 'Shed', kind: 'adopt', signedIn: true },
        { ip: '192.168.1.30', name: 'Neighbour', kind: 'mon', signedIn: true }
      ],
      { gwClient: gw, clientFor: (ip) => (ip === '192.168.1.22' ? (broken as UbusClient) : defaultUbusClient) }
    );
    assert.deepEqual(
      rows.map((r) => [r.name, r.ok, r.changed]),
      [
        ['Attic AP', true, 1],
        ['Garage', false, 0],
        ['Shed', false, 0]
      ],
      'Monitored APs never get copies'
    );
    assert.match(rows[1]!.error ?? '', /Sign in/);
    assert.match(rows[2]!.error ?? '', /unreachable/);
    assert.equal(parseWifiSchedules(router.uci.flux as never)[0]?.origin, 'gateway');
  } finally {
    router.restore();
  }
});

test('mirrorToAdoptedAps aborts cleanly when the Gateway schedules cannot be read', async () => {
  const gw = {
    ...defaultUbusClient,
    call: async () => Promise.reject(Object.assign(new Error('denied'), { code: 6 }))
  };
  await assert.rejects(mirrorToAdoptedAps([adoptedAp], { gwClient: gw as UbusClient }));
});

test('apClockWarning: other time zone, clock drift, or agreement', async () => {
  const mk = (zone: string, unix: number): UbusClient =>
    ({
      ...defaultUbusClient,
      call: (async (object: string, method: string) => {
        if (object === 'uci' && method === 'get') {
          return { values: { s: { '.type': 'system', '.name': 's', zonename: zone } } };
        }
        if (object === 'luci' && method === 'getUnixtime') return { result: unix };
        return {};
      }) as UbusClient['call']
    }) as UbusClient;
  assert.match(await apClockWarning(mk('Europe/Berlin', 1000), mk('Asia/Kolkata', 1000)), /Europe\/Berlin/);
  assert.match(await apClockWarning(mk('UTC', 1000 + 600), mk('UTC', 1000)), /10 min off/);
  assert.equal(await apClockWarning(mk('UTC', 1030), mk('UTC', 1000)), '');
  const silent = { ...defaultUbusClient, call: async () => Promise.reject(new Error('x')) } as UbusClient;
  assert.equal(await apClockWarning(silent, silent), '', 'unreadable clocks are not a warning');
});

test('mesh helper drops Gateway copies on leave and on switching to Monitored', () => {
  const src = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
  assert.match(src, /_drop_gateway_schedules\(\) \{/);
  const leave = src.slice(src.indexOf('\t\t\tleave)'), src.indexOf('\t\t\tsave_snapshot)'));
  assert.match(leave, /_drop_gateway_schedules/);
  const toMon = src.slice(
    src.indexOf('elif [ "$next_mode" = "monitor" ]'),
    src.indexOf('elif [ "$next_mode" = "adopt" ]')
  );
  assert.match(toMon, /_drop_gateway_schedules/);
});

test('a schedule saved without `mirror` defaults to mirrored; `mirror 0` round-trips', async () => {
  const router = createMockRouter({ uci: { flux: {} }, files: { [WIFISCHED_CRON_PATH]: '' } });
  try {
    await saveWifiSchedule({ ssid: 'A', enabled: true, days: ['mon'], offFrom: '22:00', offTo: '06:00' });
    await saveWifiSchedule({
      ssid: 'B',
      enabled: true,
      days: ['mon'],
      offFrom: '22:00',
      offTo: '06:00',
      mirror: false
    });
    const list = parseWifiSchedules(router.uci.flux as never);
    assert.deepEqual(
      list.map((s) => [s.ssid, s.mirror]),
      [
        ['A', true],
        ['B', false]
      ]
    );
  } finally {
    router.restore();
  }
});

test('ubus not-found on the AP flux config counts as empty, other errors abort', async () => {
  const router = createMockRouter({
    uci: { wireless: AP_WIRELESS },
    files: { [WIFISCHED_CRON_PATH]: '' },
    handlers: {
      'uci.get': (p, ctx) => (p.config === 'flux' ? ubusError(4) : { values: ctx.uci[String(p.config)] ?? {} })
    }
  });
  try {
    // No flux config yet: the copy is added (uci.add creates it).
    assert.equal(await mirrorSchedulesToAp([sched('wifisched_home', 'Home')], defaultUbusClient, true), 1);
  } finally {
    router.restore();
  }
  const denied = createMockRouter({
    uci: { wireless: AP_WIRELESS },
    handlers: {
      'uci.get': (p, ctx) => (p.config === 'flux' ? ubusError(6) : { values: ctx.uci[String(p.config)] ?? {} })
    }
  });
  try {
    await assert.rejects(mirrorSchedulesToAp([sched('wifisched_home', 'Home')], defaultUbusClient));
  } finally {
    denied.restore();
  }
});

test('Wi-Fi sync to an Adopted AP also copies the schedules; a copy failure is reported, never fatal', async () => {
  const { mockCall } = await import('../src/lib/mockUbus');
  const { resetAllBeaconSessions, signInBeacon } = await import('../src/lib/beaconSession');
  const { syncSingleAdoptedBeacon } = await import('../src/lib/meshSync');
  const apFlux: Record<string, Record<string, unknown>> = {};
  let apUciDenied = true;
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', country: 'IN' },
        a: {
          '.type': 'wifi-iface',
          device: 'radio0',
          mode: 'ap',
          network: 'lan',
          ssid: 'Home',
          encryption: 'psk2',
          key: 'Secret123!'
        }
      },
      flux: {
        wifisched_home: { '.type': 'wifisched', ssid: 'Home', days: ['mon'], off_from: '22:00', off_to: '06:00' }
      }
    },
    files: { [WIFISCHED_CRON_PATH]: '' },
    handlers: {
      'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux', profile_rev: 'rev-gw' }),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p: { body?: { id?: number; params?: unknown[] } }) => {
        const [, obj, method, args] = (p?.body?.params ?? []) as [unknown, string, string, Record<string, unknown>];
        const reply = (r: unknown, code = 0) => ({
          ok: true,
          scheme: 'https',
          response: { jsonrpc: '2.0', id: p?.body?.id ?? 1, result: code ? [code] : [0, r] }
        });
        if (obj === 'flux.mesh' && method === 'sync_wifi') return reply({ ok: true, profile_rev: 'rev-gw' });
        if (obj === 'flux.mesh' && method === 'status')
          return reply({ role: 'agent', mode: 'adopt', profile_rev: 'rev-gw' });
        if (obj === 'uci') {
          if (apUciDenied) return reply(null, 6);
          if (method === 'get') return reply({ values: args.config === 'flux' ? apFlux : router.uci.wireless });
          if (method === 'add') {
            apFlux[String(args.name)] = { '.type': String(args.type), ...(args.values as object) };
            return reply({ section: args.name });
          }
          return reply({});
        }
        if (obj === 'network.wireless' && method === 'status') return reply({});
        if (obj === 'file' && method === 'read') return reply({ data: '' });
        if (obj === 'file') return reply({ code: 0, stdout: '', stderr: '' });
        return mockCall('flux.ap', 'call', p as Record<string, unknown>);
      }
    }
  });
  resetAllBeaconSessions();
  try {
    await signInBeacon('192.168.1.2', 'root', 'secret');
    const denied = await syncSingleAdoptedBeacon('192.168.1.2');
    assert.equal(denied.ok, true, 'Wi-Fi itself synced');
    assert.ok(denied.scheduleError, 'the schedule copy failure is reported');

    apUciDenied = false;
    const ok = await syncSingleAdoptedBeacon('192.168.1.2');
    assert.equal(ok.ok, true);
    assert.equal(ok.scheduleError, undefined);
    assert.equal(apFlux[mirrorId('wifisched_home')]?.origin, 'gateway');
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});
