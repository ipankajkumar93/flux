// U-TD10: People groups, timed pause, bedtime schedules (table inet flux).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bedtimeDrafts,
  computePauseUntil,
  deletePerson,
  isPauseActive,
  parsePeopleState,
  pausePerson,
  personSectionId,
  resumePerson,
  saveBedtime,
  savePerson,
  toggledDays,
  validateBedtime,
  validatePersonName
} from '../src/lib/people';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { setVerifiedConfirmTiming } from '../src/lib/confirm';

test('person helpers validate names, MACs, times, and pause windows', () => {
  assert.equal(personSectionId('Maya & Co!'), 'p_maya_co');
  assert.ok(validatePersonName(''));
  assert.ok(validatePersonName('x'.repeat(49)));
  assert.equal(validatePersonName('Maya'), null);

  assert.equal(validateBedtime({ enabled: false, days: [], from: 'bad', to: 'bad' }), null);
  assert.ok(validateBedtime({ enabled: true, days: [], from: '21:00', to: '07:00' }));
  assert.ok(validateBedtime({ enabled: true, days: ['mon'], from: '25:00', to: '07:00' }));
  assert.ok(validateBedtime({ enabled: true, days: ['mon'], from: '21:00', to: '21:00' }));
  assert.equal(validateBedtime({ enabled: true, days: ['mon', 'fri'], from: '21:00', to: '07:00' }), null);

  const now = 1797700000;
  assert.equal(computePauseUntil('1h', now), now + 3600);
  assert.equal(computePauseUntil('forever', now), 0);
  const morning = computePauseUntil('morning', now);
  assert.ok(morning > now && morning - now <= 86400);
  // 07:00 in the ROUTER's zone, whatever the browser's: 2026-12-19 22:00 UTC.
  const t = Date.UTC(2026, 11, 19, 22, 0, 0) / 1000;
  assert.equal(computePauseUntil('morning', t, 0), Date.UTC(2026, 11, 20, 7, 0, 0) / 1000);
  assert.equal(
    computePauseUntil('morning', t, 19800),
    Date.UTC(2026, 11, 20, 1, 30, 0) / 1000,
    'IST: 03:30 local → 07:00 local'
  );
  assert.equal(
    computePauseUntil('morning', t, -18000),
    Date.UTC(2026, 11, 20, 12, 0, 0) / 1000,
    'EST: 17:00 local → next 07:00'
  );

  assert.equal(isPauseActive(undefined, now), false);
  assert.equal(isPauseActive({ id: 'a', personId: 'p', until: 0 }, now), true);
  assert.equal(isPauseActive({ id: 'a', personId: 'p', until: now + 60 }, now), true);
  assert.equal(isPauseActive({ id: 'a', personId: 'p', until: now - 1 }, now), false);
});

test('parsePeopleState ignores orphaned pauses/bedtimes and reports hardware flow offloading', () => {
  const st = parsePeopleState(
    {
      p_maya: { '.type': 'person', name: 'Maya', mac: ['aa:bb:cc:11:22:01', 'invalid', 'AA:BB:CC:11:22:01'] },
      pause_p_maya: { '.type': 'pause', person: 'p_maya', until: '1799999999' },
      pause_ghost: { '.type': 'pause', person: 'p_gone', until: '0' },
      bed_p_maya: {
        '.type': 'bedtime',
        person: 'p_maya',
        enabled: '1',
        days: ['fri', 'mon', 'bogus'],
        from: '21:00',
        to: '07:00'
      }
    },
    { '@defaults[0]': { '.type': 'defaults', flow_offloading_hw: '1' } }
  );
  assert.equal(st.people.length, 1);
  assert.deepEqual(st.people[0]?.macs, ['AA:BB:CC:11:22:01']);
  assert.ok(st.pauses.p_maya);
  assert.equal(st.pauses.p_gone, undefined);
  assert.deepEqual(st.bedtimes.p_maya?.days, ['mon', 'fri']);
  assert.equal(st.flowOffloadingHw, true);
  assert.equal(st.flowOffloading, false);
  assert.equal(parsePeopleState({}, { d: { '.type': 'defaults', flow_offloading: '1' } }).flowOffloading, true);
});

test('People CRUD registers firewall.flux_fw, reloads fw4, and removes orphaned pause/bedtime on delete', async () => {
  const router = createMockRouter({ uci: { flux: {}, firewall: {} } });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    await assert.rejects(() => savePerson({ name: 'Empty', macs: ['not-a-mac'] }), /at least one device/i);

    const pid = await savePerson({ name: 'Maya', macs: ['aa:bb:cc:11:22:01', 'AA:BB:CC:11:22:02'] });
    assert.equal(pid, 'p_maya');
    assert.equal(router.uci.firewall.flux_fw?.path, '/usr/share/flux/fw-include.sh');

    await pausePerson(pid, '1h', undefined, { nowSec: 1797700000, offsetSec: 0 });
    assert.equal(router.uci.flux.pause_p_maya?.until, String(1797703600));

    await saveBedtime(pid, { enabled: true, days: ['mon', 'fri'], from: '21:00', to: '07:00' });
    assert.equal(router.uci.flux.bed_p_maya?.from, '21:00');

    await resumePerson(pid);
    assert.equal(router.uci.flux.pause_p_maya, undefined);

    await pausePerson(pid, 'forever');
    await deletePerson(pid);
    assert.equal(router.uci.flux.p_maya, undefined);
    assert.equal(router.uci.flux.pause_p_maya, undefined);
    assert.equal(router.uci.flux.bed_p_maya, undefined);
  } finally {
    router.restore();
  }
});

test('ParentalPeople surfaces hw offload warning, DST/IPv6 notes, and read-only guard', () => {
  const ui = readFileSync('src/components/parental/ParentalPeople.svelte', 'utf8');
  assert.match(ui, /flowOffloadingHw/);
  assert.match(ui, /IPv6 privacy addresses/);
  assert.match(ui, /daylight-saving change/);
  assert.match(ui, /peopleState\.flowOffloadingHw \|\| peopleState\.flowOffloading/, 'software offloading warns too');
  assert.doesNotMatch(ui, /stop immediately when paused/, 'not true with offloading');
  assert.match(ui, /if \(readOnly\) return;/);
  assert.match(ui, /<Modal/);
  assert.match(readFileSync('src/screens/ParentalControls.svelte', 'utf8'), /<ParentalPeople/);
});

test('router clock: luci epoch + procd localtime offset; browser fallback when unsynced or missing', async () => {
  const { readRouterClock, CLOCK_SANE_SEC } = await import('../src/lib/people');
  let router = createMockRouter({
    uci: {},
    handlers: {
      'luci.getUnixtime': () => ({ result: 1797700000 }),
      'system.info': () => ({ localtime: 1797700000 + 19800 + 2 })
    }
  });
  try {
    assert.deepEqual(await readRouterClock(), { nowSec: 1797700000, offsetSec: 19800, fromRouter: true });
  } finally {
    router.restore();
  }
  router = createMockRouter({ uci: {}, handlers: { 'luci.getUnixtime': () => ({ result: 1000 }) } });
  try {
    const c = await readRouterClock();
    assert.equal(c.fromRouter, false, 'a 1970 clock (before NTP) is not trusted');
    assert.ok(c.nowSec > CLOCK_SANE_SEC);
  } finally {
    router.restore();
  }
});

test('writes refuse on failed reads, unknown ids and duplicate names; expired pauses are pruned', async () => {
  const router = createMockRouter({
    uci: {
      flux: {
        p_a: { '.type': 'person', name: 'Ana', mac: ['aa:bb:cc:00:00:01'] },
        p_b: { '.type': 'person', name: 'Ben', mac: ['aa:bb:cc:00:00:02'] },
        pause_p_b: { '.type': 'pause', person: 'p_b', until: '1797600000' }
      },
      firewall: {}
    }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    await assert.rejects(() => savePerson({ name: ' ana ', macs: ['aa:bb:cc:00:00:09'] }), /already has this name/);
    await assert.rejects(() => savePerson({ id: 'p_zz', name: 'Zed', macs: ['aa:bb:cc:00:00:09'] }), /Unknown person/);
    await assert.rejects(() => deletePerson('p_zz'), /Unknown person/);
    await assert.rejects(() => resumePerson('p_zz'), /Unknown person/);
    await pausePerson('p_a', '1h', undefined, { nowSec: 1797700000, offsetSec: 0 });
    assert.equal(router.uci.flux.pause_p_b, undefined, 'expired pause removed');
    assert.equal(router.uci.flux.pause_p_a?.until, '1797703600');
  } finally {
    router.restore();
  }
  const failing = createMockRouter({ uci: {}, handlers: { 'uci.get': () => ubusError(6) } });
  try {
    await assert.rejects(() => savePerson({ name: 'New', macs: ['aa:bb:cc:00:00:09'] }));
    await assert.rejects(() => resumePerson('p_a'));
    assert.ok(!failing.calls.some((c) => c.method === 'add' || c.method === 'delete' || c.method === 'set'));
  } finally {
    failing.restore();
  }
});

test('DST watcher: cron line only while an enabled bedtime exists; crontab untouched when already right', async () => {
  const { TZWATCH_CRON_LINE, hasActiveBedtime } = await import('../src/lib/people');
  let cron = '0 3 * * * /bin/true # mine\n';
  const writes: string[] = [];
  const router = createMockRouter({
    uci: { flux: { p_a: { '.type': 'person', name: 'Ana', mac: ['aa:bb:cc:00:00:01'] } }, firewall: {} },
    handlers: {
      'file.read': (p) => (p.path === '/etc/crontabs/root' ? { data: cron } : ubusError(4)),
      'file.write': (p) => {
        if (p.path === '/etc/crontabs/root') {
          cron = String(p.data);
          writes.push(cron);
        }
        return {};
      }
    }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    await saveBedtime('p_a', { enabled: true, days: ['mon'], from: '21:00', to: '07:00' });
    assert.ok(cron.includes(TZWATCH_CRON_LINE));
    assert.ok(cron.includes('/bin/true # mine'), 'other jobs kept');
    await saveBedtime('p_a', { enabled: true, days: ['tue'], from: '21:00', to: '07:00' });
    assert.equal(writes.length, 1, 'no rewrite (and no cron restart) when the line is already there');
    await saveBedtime('p_a', { enabled: false, days: ['tue'], from: '21:00', to: '07:00' });
    assert.ok(!cron.includes('flux-tzwatch'), 'removed with the last enabled bedtime');
  } finally {
    router.restore();
  }
  const two = {
    a: { '.type': 'bedtime', person: 'p_a', enabled: '1' },
    b: { '.type': 'bedtime', person: 'p_b', enabled: '0' }
  };
  assert.equal(hasActiveBedtime(two), true);
  assert.equal(hasActiveBedtime(two, 'p_a'), false, 'deleting the only active person drops the watcher');
  assert.equal(hasActiveBedtime({}, '', true), true);
});

test('editCrontab edits the crontab of the router it is given (an AP), never the Gateway by accident', async () => {
  const { editCrontab } = await import('../src/lib/services');
  const apWrites: string[] = [];
  const ap = {
    call: async (obj: string, method: string, params: Record<string, unknown>) => {
      if (obj === 'file' && method === 'read') return { data: 'old # ap\n' };
      if (obj === 'file' && method === 'write') apWrites.push(String(params.data));
      if (obj === 'file' && method === 'exec') return { code: 0, stdout: '', stderr: '' };
      return {};
    }
  } as unknown as import('../src/lib/ubus').UbusClient;
  const gw = createMockRouter({ uci: {} });
  try {
    await editCrontab((c) => c + 'new # x\n', ap);
    assert.deepEqual(apWrites, ['old # ap\nnew # x\n']);
    assert.ok(!gw.calls.some((c) => c.object === 'file'), 'the Gateway is not touched');
  } finally {
    gw.restore();
  }
});

test('bedtime form: the saved bedtime, or school nights switched off; days stay in week order', () => {
  const st = {
    people: [
      { id: 'maya', name: 'Maya', macs: [] },
      { id: 'leo', name: 'Leo', macs: [] }
    ],
    pauses: {},
    bedtimes: {
      maya: { id: 'b1', personId: 'maya', enabled: true, days: ['sat' as const], from: '22:30', to: '08:00' }
    },
    flowOffloadingHw: false,
    flowOffloading: false
  };
  const d = bedtimeDrafts(st);
  assert.deepEqual(d.maya, { enabled: true, days: ['sat'], from: '22:30', to: '08:00' });
  assert.deepEqual(d.leo, { enabled: false, days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '21:00', to: '07:00' });
  d.maya!.days.push('sun');
  assert.deepEqual(st.bedtimes.maya.days, ['sat'], 'editing the form leaves the loaded state alone');
  assert.deepEqual(toggledDays(['sat'], 'tue'), ['tue', 'sat']);
  assert.deepEqual(toggledDays(['tue', 'sat'], 'tue'), ['sat']);
});
