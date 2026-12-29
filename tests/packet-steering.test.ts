import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { GATEWAY_ONLY_PAGES, resolveRoute } from '../src/lib/nav';
import { PLATFORM_SCRIPT, countCores, loadSteering, saveSteering, steeringMode } from '../src/lib/packetSteering';
import { createMockRouter, ubusError, type MockUciSection } from './helpers/mockRouter';

const stat = (cores: number) =>
  `cpu  9 0 9 9 0 0 0 0 0 0\n${Array.from({ length: cores }, (_, i) => `cpu${i} 9 0 9 9 0 0 0 0 0 0\n`).join('')}intr 5 0\n`;

function lab(cores: number, globals?: MockUciSection, ownScript = false) {
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface' }, ...(globals ? { glob: { '.type': 'globals', ...globals } } : {}) }
    }
  });
  router.handlers['file.read'] = (p) => (p.path === '/proc/stat' ? { data: stat(cores) } : ubusError(4));
  router.handlers['file.stat'] = (p) => (ownScript && p.path === PLATFORM_SCRIPT ? { type: 'file' } : ubusError(4));
  return router;
}
type Lab = ReturnType<typeof lab>;
const writes = (r: Lab) => r.calls.filter((c) => c.object === 'uci' && ['set', 'add', 'apply'].includes(c.method));
async function using(r: Lab, run: () => Promise<void>) {
  try {
    await run();
  } finally {
    r.restore();
  }
}

test('cores are counted from the lines of the single cores', () => {
  assert.equal(countCores(stat(1)), 1);
  assert.equal(countCores(stat(12)), 12);
  assert.equal(countCores(''), 0);
});

test('the saved value reads as what the router does with it', () => {
  assert.deepEqual(
    ['', '0', '1', '2'].map((v) => steeringMode(v, false)),
    ['auto', 'off', 'auto', 'all']
  );
  // bcm4908 and bcm53xx: only 1 is on
  assert.deepEqual(
    ['', '0', '1', '2'].map((v) => steeringMode(v, true)),
    ['off', 'off', 'auto', 'off']
  );
});

test('one core: off, no choices, and nothing can be saved', async () => {
  const router = lab(1, { packet_steering: '2' });
  await using(router, async () => {
    assert.deepEqual(await loadSteering(), { cores: 1, mode: 'off', choices: [] });
    await assert.rejects(saveSteering('all'), /does not offer/);
    assert.equal(writes(router).length, 0);
  });
});

test('several cores: Automatic without a saved value; every choice is saved with a rollback', async () => {
  const router = lab(4, {});
  await using(router, async () => {
    assert.deepEqual(await loadSteering(), { cores: 4, mode: 'auto', choices: ['auto', 'all', 'off'] });
    for (const [mode, value] of [
      ['all', '2'],
      ['off', '0'],
      ['auto', '1']
    ] as const) {
      await saveSteering(mode);
      assert.equal(router.uci.network!.glob!.packet_steering, value);
    }
    const applies = router.calls.filter((c) => c.object === 'uci' && c.method === 'apply');
    assert.equal(applies.length, 3);
    assert.ok(applies.every((c) => c.params.rollback === true));
  });
});

test('no globals section yet: it is made', async () => {
  const router = lab(2);
  await using(router, async () => {
    await saveSteering('off');
    assert.equal(router.uci.network!.globals!['.type'], 'globals');
    assert.equal(router.uci.network!.globals!.packet_steering, '0');
  });
});

test('a model with its own script has no "All cores"', async () => {
  const router = lab(4, { packet_steering: '1' }, true);
  await using(router, async () => {
    assert.deepEqual(await loadSteering(), { cores: 4, mode: 'auto', choices: ['auto', 'off'] });
    await assert.rejects(saveSteering('all'), /does not offer/);
    assert.equal(writes(router).length, 0);
  });
});

test('changes someone else has pending stop it; a failed write leaves nothing staged', async () => {
  const router = lab(4, {});
  await using(router, async () => {
    router.handlers['uci.changes'] = () => ({ changes: { network: [['set', 'lan', 'ipaddr', '10.0.0.1']] } });
    await assert.rejects(saveSteering('off'), /Pending LuCI changes/);
    assert.equal(writes(router).length, 0);
    delete router.handlers['uci.changes'];
    router.handlers['uci.set'] = () => ubusError(9);
    await assert.rejects(saveSteering('off'));
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'revert' && c.params.config === 'network'));
    assert.ok(!router.calls.some((c) => c.method === 'apply'));
  });
});

test('unknown is an error, never a guess; a login that may not read it sees no card', async () => {
  const router = lab(4, {});
  await using(router, async () => {
    router.handlers['file.stat'] = () => ubusError(7);
    await assert.rejects(loadSteering());
    router.handlers['file.read'] = () => ({ data: '' });
    await assert.rejects(loadSteering(), /how many CPU cores/);
    router.handlers['file.read'] = () => ubusError(6);
    assert.equal(await loadSteering(), null);
  });
});

test('has its own tab, also on an Adopted AP; the select is locked with one core', () => {
  assert.deepEqual(resolveRoute('packet-steering'), { id: 'traffic-performance', tab: 'packet-steering' });
  assert.ok(!('packet-steering' in GATEWAY_ONLY_PAGES));
  const card = readFileSync('src/components/traffic/PacketSteering.svelte', 'utf8');
  assert.match(card, /disabled=\{busy \|\| single \|\| \$session\.readOnly\}/);
});
