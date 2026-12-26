// Automatic channel (user request 2026-12-26): the browser side and the packaging. The router script
// itself runs in scripts/test/autochan-checks.sh on OpenWrt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  bandName,
  loadAutoChannel,
  parseAutoChannelState,
  radioVerdict,
  setAutoChannelEverywhere,
  setAutoChannelMode,
  type AutoChannelRadio,
  type AutoChannelRouter
} from '../src/lib/autoChannel';
import { setSession, defaultUbusClient } from '../src/lib/ubus';
import type { MeshTarget } from '../src/lib/meshTargets';

const NOW = 1_800_000_000;
const state = (radios: unknown, checked = NOW - 60) => JSON.stringify({ v: 1, checked, radios });
const ap = (over: Partial<MeshTarget> = {}): MeshTarget => ({
  ip: '192.168.1.2',
  name: 'Bedroom',
  kind: 'adopt',
  signedIn: true,
  ...over
});

function router(flux: Record<string, Record<string, unknown>>, file: () => unknown = () => ({ data: '' })) {
  const s = { cron: '0 4 * * * /usr/bin/mine\n' };
  const r = createMockRouter({
    uci: { flux } as never,
    handlers: {
      'luci.getUnixtime': () => ({ result: NOW }),
      'file.read': (p: Record<string, unknown>) => (p.path === '/tmp/flux-autochan.json' ? file() : { data: s.cron }),
      'file.write': (p: Record<string, unknown>) => {
        s.cron = String(p.data);
        return {};
      },
      'file.exec': () => ({ code: 0, stdout: '' })
    }
  });
  setSession('a'.repeat(32));
  return { r, s };
}

test('reads what the router measured; anything unusable is "no reading"', () => {
  const [b24, b5] = parseAutoChannelState(
    state({
      radio1: { band: '5', channel: 153, fixed: 'uplink', samples: [3] },
      radio0: { band: '24', channel: 1, fixed: '', samples: [60, 70, 80, 50], better: { from: 1, ch: 11, at: NOW } }
    }),
    NOW
  );
  assert.deepEqual([b24?.id, b24?.busy, b24?.settled, b24?.better, b24?.moved], ['radio0', 65, true, 11, null]);
  assert.deepEqual([b5?.fixed, b5?.settled, b5?.better], ['uplink', false, null]);
  assert.deepEqual(parseAutoChannelState('', NOW), []);
  assert.deepEqual(parseAutoChannelState('[1]', NOW), []);
  assert.deepEqual(parseAutoChannelState(state({ radio0: 'x' }), NOW), []);
  assert.deepEqual(
    parseAutoChannelState(state({ radio0: { band: '24', channel: 1 } }, NOW - 7200), NOW),
    [],
    'too old'
  );
});

test('every state of a radio has one plain sentence', () => {
  const base: AutoChannelRadio = {
    id: 'radio0',
    band: '24',
    channel: 1,
    busy: 10,
    settled: true,
    fixed: '',
    better: null,
    noneBetter: false,
    moved: null
  };
  const say = (o: Partial<AutoChannelRadio>, mode: 'suggest' | 'auto' = 'suggest') => {
    const v = radioVerdict({ ...base, ...o }, mode);
    return `${v.tone}: ${v.text}`;
  };
  assert.match(say({}), /^ok: Clear enough/);
  assert.match(say({ busy: null }), /^off: Measuring/);
  assert.match(say({ busy: 70 }), /^warn: Busy$/);
  assert.match(say({ busy: 70, noneBetter: true }), /no other channel is clearly better/);
  assert.match(say({ busy: 70, better: 11 }), /^warn: Clearer channel available$/);
  assert.match(say({ busy: 70, better: 11 }, 'auto'), /Moves to channel 11 tonight/);
  assert.match(say({ better: 11, fixed: 'uplink' }), /^off: Stays: .*internet over Wi-Fi/);
  assert.match(say({ fixed: 'backhaul' }), /links your routers/);
  assert.match(say({ moved: { from: 1, to: 11, at: 1, ok: false } }), /Channel 11 did not start, so it went back to 1/);
  assert.match(say({ moved: { from: 1, to: 11, at: 1, ok: true } }), /^ok/);
  assert.deepEqual(['24', '5', '6', 'x'].map(bandName), ['2.4 GHz', '5 GHz', '6 GHz', 'x']);
});

test('suggest is the default; the first run and "off" are not errors', async () => {
  const { r } = router({}, () => ubusError(4));
  try {
    const [self] = await loadAutoChannel('This router', []);
    assert.deepEqual(self, { ip: '', name: 'This router', mode: 'suggest', radios: [], problem: '' });
  } finally {
    r.restore();
  }
  const off = router({ autochan: { '.type': 'autochan', mode: 'off' } }, () => ubusError(2));
  try {
    assert.equal((await loadAutoChannel('This router', []))[0]?.mode, 'off');
  } finally {
    off.r.restore();
  }
});

test('Adopted APs are listed with their own reason; Monitored APs keep their own settings', async () => {
  const { r } = router({}, () => ({ data: state({ radio0: { band: '24', channel: 6, samples: [5] } }) }));
  const client = (reply: () => unknown) => ({
    ...defaultUbusClient,
    call: (async (o: string, m: string, p: Record<string, unknown>) => {
      if (o === 'uci') return { values: {} };
      if (o === 'file' && m === 'read' && p.path === '/tmp/flux-autochan.json') return reply();
      return {};
    }) as typeof defaultUbusClient.call
  });
  const fail = (code: number) => () => {
    throw Object.assign(new Error('no'), { code });
  };
  const byIp: Record<string, () => unknown> = { a: () => ({ data: state({}) }), b: fail(6), c: fail(7) };
  try {
    const list = await loadAutoChannel(
      'This router',
      [
        ap({ ip: 'a' }),
        ap({ ip: 'b' }),
        ap({ ip: 'c' }),
        ap({ ip: 'd', signedIn: false }),
        ap({ ip: 'e', kind: 'mon' })
      ],
      (ip) => client(byIp[ip]!)
    );
    assert.deepEqual(
      list.map((x) => `${x.ip}:${x.problem}`),
      [':', 'a:', 'b:update', 'c:failed', 'd:signIn']
    );
    assert.equal(list[0]?.radios[0]?.channel, 6);
  } finally {
    r.restore();
  }
});

test('the mode is saved with exactly one cron line; off removes it and leaves other lines alone', async () => {
  const { r, s } = router({});
  try {
    await setAutoChannelMode('auto');
    assert.equal(r.uci.flux?.autochan?.mode, 'auto');
    await setAutoChannelMode('suggest');
    assert.equal(r.uci.flux?.autochan?.mode, 'suggest');
    assert.match(
      s.cron,
      /^0 4 \* \* \* \/usr\/bin\/mine\n\*\/15 \* \* \* \* \/usr\/libexec\/flux\/auto-channel\.uc .*# flux-autochan\n$/
    );
    await setAutoChannelMode('off');
    assert.equal(s.cron, '0 4 * * * /usr/bin/mine\n');
  } finally {
    r.restore();
  }
});

test('a refused change is taken back and reported', async () => {
  const { r } = router({ autochan: { '.type': 'autochan', mode: 'suggest' } });
  try {
    r.handlers['uci.apply'] = () => ubusError(6);
    await assert.rejects(setAutoChannelMode('auto'));
    assert.ok(
      r.calls.some((c) => c.object === 'uci' && c.method === 'revert'),
      'staged value reverted'
    );
  } finally {
    r.restore();
  }
});

test('access points that could not be changed are named', async () => {
  const { r } = router({});
  const row = (over: Partial<AutoChannelRouter>): AutoChannelRouter => ({
    ip: 'x',
    name: 'x',
    mode: 'suggest',
    radios: [],
    problem: '',
    ...over
  });
  const away = { ...defaultUbusClient, findExternalUciChanges: () => Promise.reject(new Error('away')) };
  try {
    const missed = await setAutoChannelEverywhere(
      'auto',
      [
        row({ ip: '' }),
        row({ name: 'Old', problem: 'update' }),
        row({ name: 'Out', problem: 'signIn' }),
        row({ name: 'Away', ip: 'z' }),
        row({ name: 'Fine', ip: 'y' })
      ],
      (ip) => (ip === 'z' ? away : defaultUbusClient)
    );
    assert.deepEqual(missed, ['Old', 'Out', 'Away']);
  } finally {
    r.restore();
  }
});

test('packaging: installed, started by cron unless turned off, removed again, readable by the page', () => {
  const read = (p: string) => readFileSync(p, 'utf8');
  const mk = read('openwrt/Makefile');
  assert.match(mk, /INSTALL_BIN\) \.\/files\/usr\/libexec\/flux\/auto-channel\.uc/);
  assert.match(mk, /uci -q delete flux\.autochan/);
  assert.match(mk, /\/tmp\/flux-autochan\.json/);
  const line = /echo '(.*# flux-autochan)'/.exec(read('openwrt/files/etc/uci-defaults/90-flux'))?.[1];
  assert.ok(
    line && read('src/lib/autoChannel.ts').includes(line.replace(' # flux-autochan', ' ${CRON_MARK}')),
    'one and the same cron line'
  );
  const acl = JSON.parse(read('openwrt/files/usr/share/rpcd/acl.d/flux.json'));
  assert.deepEqual(acl.flux.read.file['/tmp/flux-autochan.json'], ['read']);
  assert.match(read('scripts/hil/deploy.sh'), /auto-channel\.uc \/usr\/libexec\/flux\/auto-channel\.uc 755/);
});

test('a router list that cannot be read is an error, not "no access points"', async () => {
  let fail: number | null = 7;
  const r = createMockRouter({
    uci: { flux: {} } as never,
    handlers: {
      'flux.mesh.nodes': () => {
        if (fail !== null) return ubusError(fail);
        return { nodes: [{ name: 'Bedroom', ip: '192.168.1.2', role: 'agent', mode: 'adopt', online: true }] };
      },
      'luci.getUnixtime': () => ({ result: NOW }),
      'file.read': () => ({ data: '' })
    }
  });
  setSession('a'.repeat(32));
  await assert.rejects(loadAutoChannel('This router'), 'a time-out must not hide the access point');
  fail = 3;
  assert.equal((await loadAutoChannel('This router')).length, 1, 'no flux-mesh on the router: only itself');
  fail = null;
  assert.deepEqual(
    (await loadAutoChannel('This router')).map((x) => x.name),
    ['This router', 'Bedroom']
  );
  r.restore();
});
