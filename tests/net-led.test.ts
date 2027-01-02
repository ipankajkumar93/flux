// LED Config > Internet status light: which LEDs make a light, saving the choice and waiting for the router. What
// the router does with it is tested by scripts/test/net-led-checks.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apCallBody, createMockRouter, ubusError, type MockRouter } from './helpers/mockRouter';
import {
  autoLight,
  lightLabel,
  loadNetLed,
  pickColour,
  readNetLedNow,
  saveNetLed,
  stateColours,
  statusLights,
  tellAccessPoints,
  testNetLed,
  type StatusLight
} from '../src/lib/netLed';
import { setAllLeds, type SysfsLedInfo } from '../src/lib/system';
import { setSession } from '../src/lib/ubus';

const read = (p: string) => readFileSync(p, 'utf8');
const FAST = { budgetMs: 20, stepMs: 5 };
const STATE = '/tmp/flux-netled.json';

const hw = (...names: string[]): SysfsLedInfo[] =>
  names.map((sysfs) => ({ sysfs, activeTrigger: 'none', triggers: [{ value: 'timer', label: 'timer' }] }));

interface LightCase {
  what: string;
  leds: { name: string; timer: boolean }[];
  ruled: string[];
  lights: unknown[];
  auto: string | null;
}
test('LED names become lights, and the free one that suits is picked: the same cases as on the router', () => {
  const cases = JSON.parse(read('tests/fixtures/net-led-lights.json')) as LightCase[];
  assert.ok(cases.length > 5);
  for (const c of cases) {
    const lights = statusLights(
      c.leds.map((l) => ({
        sysfs: l.name,
        activeTrigger: 'none',
        triggers: l.timer ? [{ value: 'timer', label: 'timer' }] : []
      }))
    );
    assert.deepEqual(JSON.parse(JSON.stringify(lights)), c.lights, c.what);
    assert.equal(autoLight(lights, c.ruled)?.main ?? null, c.auto, c.what);
  }
  assert.equal(
    lightLabel(statusLights(hw('blue:status', 'red:status', 'green:status'))[0]!),
    'Status (blue, green, red)'
  );
});

const LIGHT: StatusLight = statusLights(hw('blue:status', 'green:status', 'red:status'))[0]!;

/** What net-led.uc writes about colours. */
const shownColours = (s: Record<string, unknown>) => ({
  can: LIGHT.can,
  colours: {
    online: s.colour_online ?? 'green',
    nonet: s.colour_nonet ?? 'blue',
    down: s.colour_down ?? 'red'
  }
});

/** A router whose service follows flux.netled, unless `deaf`. */
function lab(flux: Record<string, object> = {}, deaf = false): MockRouter {
  const router = createMockRouter({ uci: { flux, system: {} } });
  const plain = router.handlers['file.read'];
  router.handlers['file.read'] = (p, ctx) => {
    if (p.path !== STATE) return plain ? plain(p, ctx) : ubusError(4);
    const s = router.uci.flux?.netled;
    if (deaf || s?.enabled === '0') return ubusError(4);
    return {
      data: JSON.stringify({ state: 'nonet', shows: s.style, style: s.style, main: s.main, ...shownColours(s) })
    };
  };
  setSession('a'.repeat(32));
  return router;
}

test('on by default; on writes the light, off keeps the choice', async () => {
  const router = lab();
  try {
    assert.deepEqual(await loadNetLed(), { on: true, dark: false, style: 'colour', main: '', colours: {} });
    await saveNetLed(true, LIGHT, 'colour', {}, FAST);
    const s = router.uci.flux!.netled!;
    assert.deepEqual(
      [s.enabled, s.style, s.main, s.leds, s.colour_nonet],
      ['1', 'colour', 'green:status', ['blue:status', 'green:status', 'red:status'], undefined]
    );
    assert.equal((await readNetLedNow())?.state, 'nonet');
    await saveNetLed(false, LIGHT, 'colour', {}, FAST);
    assert.equal(router.uci.flux!.netled!.enabled, '0');
    assert.equal((await loadNetLed())?.main, 'green:status');
    assert.equal(await readNetLedNow(), null);
  } finally {
    router.restore();
  }
});

test('no internet: a real yellow LED, else blue, else red and green together', () => {
  const nonet = (...names: string[]) => stateColours(statusLights(hw(...names))[0]!).nonet;
  assert.equal(nonet('red:a', 'green:a', 'blue:a', 'amber:a'), 'yellow');
  assert.equal(nonet('red:a', 'green:a', 'blue:a'), 'blue');
  assert.equal(nonet('red:a', 'green:a'), 'yellow');
  assert.equal(nonet('rgb:a'), 'blue');
  assert.deepEqual(statusLights(hw('red:a', 'green:a'))[0]!.can, ['green', 'yellow', 'red']);
  assert.deepEqual(statusLights(hw('red:a', 'green:a', 'white:a'))[0]!.can, ['green', 'yellow', 'red', 'white']);
  assert.equal(
    stateColours(statusLights(hw('red:a', 'green:a'))[0]!, { down: 'purple' }).down,
    'red',
    'not possible here'
  );
});

test('two states never share a colour: they swap', () => {
  const start = stateColours(LIGHT);
  assert.deepEqual(pickColour(start, 'nonet', 'red'), { online: 'green', nonet: 'red', down: 'blue' });
  assert.deepEqual(pickColour(start, 'nonet', 'cyan'), { online: 'green', nonet: 'cyan', down: 'red' });
});

test('chosen colours are saved and read back; the normal ones are not written; an unknown one is ignored', async () => {
  const router = lab({ netled: { '.type': 'netled', red: 'red:status', amber: 'x:status' } });
  try {
    await saveNetLed(true, LIGHT, 'colour', { online: 'blue', nonet: 'purple', down: 'red' }, FAST);
    assert.deepEqual((await loadNetLed())?.colours, { online: 'blue', nonet: 'purple', down: 'red' });
    const s = router.uci.flux!.netled!;
    assert.deepEqual([s.red, s.amber], [undefined, undefined], 'options of older versions are gone');
    s.colour_online = '<b>';
    assert.deepEqual((await loadNetLed())?.colours, { nonet: 'purple', down: 'red' });
    await saveNetLed(true, LIGHT, 'colour', stateColours(LIGHT), FAST);
    assert.deepEqual((await loadNetLed())?.colours, {});
  } finally {
    router.restore();
  }
});

test('Steady keeps the colours and is saved; Blinking and the "One colour" of Flux 0.4.2 read as Blinking', async () => {
  const router = lab();
  try {
    await saveNetLed(true, LIGHT, 'steady', { nonet: 'purple' }, FAST);
    const now = () => router.uci.flux!.netled!;
    assert.deepEqual([now().style, now().colour_nonet], ['steady', 'purple']);
    assert.equal((await loadNetLed())?.style, 'steady');
    assert.equal((await readNetLedNow())?.style, 'steady');
    await saveNetLed(true, LIGHT, 'colour', { nonet: 'purple' }, FAST);
    assert.deepEqual([now().style, now().colour_nonet], ['colour', 'purple']);
    now().style = 'blink';
    assert.equal((await loadNetLed())?.style, 'colour');
    assert.equal((await readNetLedNow())?.style, 'colour');
  } finally {
    router.restore();
  }
});

test('Steady is a success only when the router shows it', async () => {
  const router = lab();
  const real = router.handlers['file.read']!;
  router.handlers['file.read'] = (p, ctx) => {
    const r = real(p, ctx) as { data?: string };
    return r.data ? { data: r.data.replace(/steady/g, 'colour') } : r;
  };
  try {
    await assert.rejects(saveNetLed(true, LIGHT, 'steady', {}, FAST), /did not respond/);
  } finally {
    router.restore();
  }
});

test('changing to a light without colours drops the old colours', async () => {
  const router = lab();
  try {
    await saveNetLed(true, LIGHT, 'colour', { nonet: 'purple' }, FAST);
    assert.equal(router.uci.flux!.netled!.colour_nonet, 'purple');
    await saveNetLed(true, statusLights(hw('white:power'))[0]!, 'colour', {}, FAST);
    const s = router.uci.flux!.netled!;
    assert.deepEqual([s.main, s.colour_nonet, s.leds], ['white:power', undefined, ['white:power']]);
  } finally {
    router.restore();
  }
});

test('a router that does not follow is an error, not a success', async () => {
  const router = lab({}, true);
  try {
    await assert.rejects(saveNetLed(true, LIGHT, 'colour', {}, FAST), /did not respond/);
  } finally {
    router.restore();
  }
});

test("someone else's pending changes stop it; a failed write leaves nothing behind", async () => {
  const router = lab();
  try {
    router.handlers['uci.changes'] = () => ({ changes: { flux: [['set', 'monitor', 'x', '1']] } });
    await assert.rejects(saveNetLed(true, LIGHT, 'colour', {}, FAST), /Pending LuCI changes/);
    assert.equal(router.uci.flux?.netled, undefined);
    delete router.handlers['uci.changes'];
    router.handlers['uci.apply'] = () => ubusError(9);
    await assert.rejects(saveNetLed(true, LIGHT, 'colour', {}, FAST));
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'revert' && c.params.config === 'flux'));
  } finally {
    router.restore();
  }
});

test('a user who may not read the setting sees no card; any other failure is an error', async () => {
  const router = lab();
  try {
    router.handlers['uci.get'] = () => ubusError(6);
    assert.equal(await loadNetLed(), null);
    router.handlers['uci.get'] = () => ubusError(9);
    await assert.rejects(loadNetLed());
  } finally {
    router.restore();
  }
});

test('a state file that is broken or unknown never reads as online', async () => {
  const router = lab();
  try {
    for (const [data, want] of [
      ['', null],
      ['[', null],
      ['null', null],
      ['{"state":"<b>"}', 'checking']
    ] as const) {
      router.handlers['file.read'] = () => ({ data });
      assert.equal((await readNetLedNow())?.state ?? null, want, data);
    }
  } finally {
    router.restore();
  }
});

test('"Turn all LEDs off" and on include the light, also when nothing was ever saved', async () => {
  const router = lab();
  try {
    await setAllLeds(false);
    assert.equal(router.uci.flux!.netled!.dark, '1');
    assert.equal((await loadNetLed())?.on, true);
    await setAllLeds(true);
    assert.equal(router.uci.flux!.netled!.dark, undefined);
  } finally {
    router.restore();
  }
});

test('on an Adopted AP only the light is saved; on/off and style stay the Gateway’s', async () => {
  const router = lab({ netled: { '.type': 'netled', enabled: '0', style: 'blink' } });
  try {
    router.handlers['file.read'] = () => ({
      data: JSON.stringify({
        state: 'checking',
        shows: 'off',
        style: 'blink',
        main: router.uci.flux?.netled?.main,
        gateway: '192.168.1.1'
      })
    });
    await saveNetLed(null, LIGHT, 'colour', {}, FAST);
    const s = router.uci.flux!.netled!;
    assert.deepEqual([s.enabled, s.style, s.main], ['0', 'blink', 'green:status']);
    const now = await readNetLedNow();
    assert.deepEqual([now?.state, now?.gateway], ['off', '192.168.1.1']);
  } finally {
    router.restore();
  }
});

test('Adopted APs are told to look now; Monitored APs are not, and one that is away does no harm', async () => {
  const router = lab();
  try {
    router.handlers['flux.mesh.nodes'] = () => ({
      nodes: [
        { ip: '192.168.1.1', self: true, role: 'controller' },
        { ip: '192.168.1.2', role: 'agent', mode: 'adopt' },
        { ip: '192.168.1.3', role: 'agent', mode: 'monitor' }
      ]
    });
    const told: string[] = [];
    router.handlers['flux.ap.call'] = (p) => {
      const { params } = apCallBody(p);
      told.push(`${String(p.ip)} ${params.slice(1, 3).join('.')} ${JSON.stringify(params[3])}`);
      return ubusError(7);
    };
    assert.equal(await tellAccessPoints(), 1);
    assert.deepEqual(
      told.filter((t) => t.includes('192.168.1.3')),
      []
    );
    router.handlers['flux.mesh.nodes'] = () => ubusError(7);
    assert.equal(await tellAccessPoints(), 0);
  } finally {
    router.restore();
  }
});

test('the test button runs only the fixed command', async () => {
  const router = lab();
  try {
    await testNetLed();
    const run = router.calls.find((c) => c.method === 'exec');
    assert.deepEqual([run?.params.command, run?.params.params], ['/usr/libexec/flux/net-led.uc', ['test']]);
  } finally {
    router.restore();
  }
});

test('packaged, started at boot, carried over a firmware upgrade, cleaned up, with exact permissions', () => {
  const mk = read('openwrt/Makefile');
  assert.match(mk, /INSTALL_BIN\) \.\/files\/usr\/libexec\/flux\/net-led\.uc /);
  assert.match(mk, /INSTALL_BIN\) \.\/files\/etc\/init\.d\/flux-netled /);
  assert.match(mk, /uci -q delete flux\.netled/);
  assert.match(read('openwrt/files/etc/uci-defaults/90-flux'), /flux-netled enable/);
  assert.match(read('openwrt/files/lib/upgrade/flux.sh'), /\/etc\/init\.d\/flux-netled/);
  const acl = read('openwrt/files/usr/share/rpcd/acl.d/flux.json');
  assert.deepEqual(acl.match(/[^"]*net-?led[^"]*/g), ['/tmp/flux-netled.json', '/usr/libexec/flux/net-led.uc test']);
  const mesh = read('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh');
  assert.match(mesh, /flux-netled reload/); // joining and leaving
  assert.match(read('openwrt/files/etc/init.d/flux-netled'), /START=97/); // after OpenWrt's own LED service (96)
});

test('toasts sit at the top right; the back-to-top button makes way for the bar with buttons', () => {
  const css = read('src/app.css');
  assert.match(css, /\.toasts\{position:fixed;top:72px;right:22px/);
  assert.match(css, /body:has\(\.unsaved-bar[^)]*\) \.to-top\{bottom:/);
});
