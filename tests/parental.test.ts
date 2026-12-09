import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { loadParental, pauseDevice, scheduleDevice, clearDevice } from '../src/lib/parental';

test('parental.ts supports simultaneous Pause Internet and overnight Parental Schedule independently', async () => {
  const mac = 'AA:BB:CC:DD:EE:01';
  const router = createMockRouter({
    uci: {
      firewall: {}
    }
  });

  try {
    // 1. Add overnight schedule (21:00 -> 07:00 splits into two fw4 rules)
    await scheduleDevice(mac, 'Kid Tablet', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], '21:00', '07:00');
    let map = await loadParental();
    let rule = map[mac];
    assert.ok(rule);
    assert.equal(rule.paused, false);
    assert.equal(rule.scheduled, true);
    assert.equal(rule.mode, 'scheduled');
    assert.equal(rule.from, '21:00');
    assert.equal(rule.to, '07:00');
    assert.equal(rule.pauseIds.length, 0);
    assert.equal(rule.scheduleIds.length, 2);

    // 2. Pause Internet while schedule is active -> schedule must be preserved
    await pauseDevice(mac, 'Kid Tablet', rule.pauseIds);
    map = await loadParental();
    rule = map[mac];
    assert.ok(rule);
    assert.equal(rule.paused, true);
    assert.equal(rule.scheduled, true);
    assert.equal(rule.mode, 'paused');
    assert.equal(rule.from, '21:00');
    assert.equal(rule.to, '07:00');
    assert.equal(rule.pauseIds.length, 1);
    assert.equal(rule.scheduleIds.length, 2);
    assert.equal(rule.ids.length, 3);

    // 3. Edit schedule while paused -> pauseIds remain intact
    await scheduleDevice(mac, 'Kid Tablet', ['Mon', 'Fri'], '22:00', '06:30', rule.scheduleIds);
    map = await loadParental();
    rule = map[mac];
    assert.ok(rule);
    assert.equal(rule.paused, true);
    assert.equal(rule.scheduled, true);
    assert.equal(rule.from, '22:00');
    assert.equal(rule.to, '06:30');
    assert.deepEqual(rule.days, ['Mon', 'Fri']);
    assert.equal(rule.pauseIds.length, 1);
    assert.equal(rule.scheduleIds.length, 2);

    // 4. Resume Internet -> removes only pauseIds, schedule stays intact
    await clearDevice(rule.pauseIds);
    map = await loadParental();
    rule = map[mac];
    assert.ok(rule);
    assert.equal(rule.paused, false);
    assert.equal(rule.scheduled, true);
    assert.equal(rule.mode, 'scheduled');
    assert.equal(rule.from, '22:00');
    assert.equal(rule.to, '06:30');
    assert.equal(rule.pauseIds.length, 0);
    assert.equal(rule.scheduleIds.length, 2);
  } finally {
    router.restore();
  }
});

test('parental.ts preserves active Pause when turning off schedule, and clearDevice clears all or no-ops safely', async () => {
  const mac = 'AA:BB:CC:DD:EE:02';
  const router = createMockRouter({
    uci: {
      firewall: {}
    }
  });

  try {
    await scheduleDevice(mac, 'Console', ['Sat', 'Sun'], '09:00', '18:00');
    let rule = (await loadParental())[mac];
    await pauseDevice(mac, 'Console', rule.pauseIds);

    rule = (await loadParental())[mac];
    assert.equal(rule.paused, true);
    assert.equal(rule.scheduled, true);
    assert.equal(rule.pauseIds.length, 1);
    assert.equal(rule.scheduleIds.length, 1);

    // Turn off schedule while keeping pause active
    await clearDevice(rule.scheduleIds);
    rule = (await loadParental())[mac];
    assert.equal(rule.paused, true);
    assert.equal(rule.scheduled, false);
    assert.equal(rule.mode, 'paused');
    assert.equal(rule.pauseIds.length, 1);
    assert.equal(rule.scheduleIds.length, 0);

    // Re-add schedule then clear all via rule.ids ("Remove all limits")
    await scheduleDevice(mac, 'Console', ['Sat', 'Sun'], '10:00', '17:00', rule.scheduleIds);
    rule = (await loadParental())[mac];
    assert.equal(rule.ids.length, 2);

    await clearDevice(rule.ids);
    const mapAfterAll = await loadParental();
    assert.equal(mapAfterAll[mac], undefined);

    // Empty clearDevice should be a no-op
    const callsBefore = router.calls.length;
    await clearDevice([]);
    assert.equal(router.calls.length, callsBefore);
  } finally {
    router.restore();
  }
});

test('parental.ts handles same-day schedule, 7-day omission of weekdays, disabled UCI rules, and non-parental isolation', async () => {
  const mac = 'AA:BB:CC:DD:EE:03';
  const router = createMockRouter({
    uci: {
      firewall: {
        blk_other: { '.type': 'rule', name: 'Block: TV', src: 'lan', dest: 'wan', src_mac: mac, target: 'REJECT', enabled: '1' },
        disabled_pause: { '.type': 'rule', name: 'Parental Pause: Old', src: 'lan', dest: 'wan', src_mac: 'AA:BB:CC:DD:EE:04', target: 'REJECT', enabled: '0' }
      }
    }
  });

  try {
    // 7-day same-day schedule writes 1 rule without weekdays restriction
    await scheduleDevice(mac, 'Kid Laptop', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], '14:00', '16:30');
    const rule = (await loadParental())[mac];
    assert.equal(rule.scheduleIds.length, 1);
    assert.equal(rule.from, '14:00');
    assert.equal(rule.to, '16:30');
    assert.equal(router.uci.firewall[rule.scheduleIds[0]].weekdays, undefined);

    // Block rule for same MAC is untouched by Parental clearDevice
    await clearDevice(rule.ids);
    assert.ok(router.uci.firewall.blk_other);

    // Disabled UCI parental rule reports paused: false / mode: 'off'
    const map2 = await loadParental();
    assert.equal(map2['AA:BB:CC:DD:EE:04']?.paused, false);
    assert.equal(map2['AA:BB:CC:DD:EE:04']?.mode, 'off');
  } finally {
    router.restore();
  }
});
