// Every value for a time, a day or a schedule is checked again where it is saved: a form can be changed in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setAutoChannelMode } from '../src/lib/autoChannel';
import { parentalPlan } from '../src/lib/deviceDrawer';
import { validateMonitorConfig, type MonitorConfig } from '../src/lib/monitor';
import { scheduleDevice, scheduleProblem } from '../src/lib/parental';
import { validateBedtime, type DayKey } from '../src/lib/people';
import { addCronTask } from '../src/lib/services';
import { saveSnapshotSchedule } from '../src/lib/snapshots';
import type { UbusClient } from '../src/lib/ubus';
import { isClockTime, isLeaseTime } from '../src/lib/validate';
import { validateWifiSchedule } from '../src/lib/wifiSchedule';

const BAD_TIMES = ['', '25:00', '24:00', '21:60', '7:00', '21:00:00', '21:00\n', 'noon', "21:00'"];
/** A router that must not be asked anything. */
const untouched = new Proxy({}, { get: (_t, name) => () => assert.fail(`${String(name)} was called`) }) as UbusClient;

test('a time of day is 00:00 to 23:59 and nothing else', () => {
  for (const ok of ['00:00', '09:05', '23:59']) assert.equal(isClockTime(ok), true, ok);
  for (const bad of BAD_TIMES) assert.equal(isClockTime(bad), false, JSON.stringify(bad));
});

test('blocked hours of a device: an impossible time or day never reaches the firewall, the old rules stay', async () => {
  assert.equal(scheduleProblem(['Mon'], '21:00', '07:00'), '');
  for (const bad of BAD_TIMES) {
    assert.notEqual(scheduleProblem(['Mon'], bad, '07:00'), '', JSON.stringify(bad));
    assert.notEqual(scheduleProblem(['Mon'], '21:00', bad), '', JSON.stringify(bad));
    assert.equal(parentalPlan({ enabled: true, days: ['Mon'], from: bad, to: '07:00' }, null).kind, 'error');
    await assert.rejects(
      scheduleDevice('AA:BB:CC:DD:EE:01', 'Tab', ['Mon'], bad, '07:00', ['old'], untouched),
      /start and end/
    );
  }
  for (const days of [[], ['Foo'], ['Mon', 'mon']])
    await assert.rejects(
      scheduleDevice('AA:BB:CC:DD:EE:01', 'Tab', days, '21:00', '07:00', ['old'], untouched),
      /one day/
    );
});

test('bedtime and Wi-Fi schedule: bad times and unknown days', () => {
  const day = (d: string) => d as DayKey;
  for (const bad of BAD_TIMES) {
    assert.ok(validateBedtime({ enabled: true, days: ['mon'], from: bad, to: '07:00' }), JSON.stringify(bad));
    assert.ok(validateWifiSchedule({ ssid: 'Home', enabled: true, days: ['mon'], offFrom: '23:00', offTo: bad }));
  }
  assert.ok(validateBedtime({ enabled: true, days: [day('someday')], from: '21:00', to: '07:00' }));
  assert.ok(
    validateWifiSchedule({ ssid: 'Home', enabled: true, days: [day('someday')], offFrom: '23:00', offTo: '07:00' })
  );
});

test('choices from a list: a value that is not in it is refused', async () => {
  const cfg: MonitorConfig = {
    persistFlash: false,
    probeEnabled: true,
    probeIntervalMin: 5,
    probeTarget: '1.1.1.1',
    speedBackend: 'auto',
    iperfServer: '',
    speedCron: 'daily',
    speedCronTime: '04:15'
  };
  assert.equal(validateMonitorConfig(cfg), null);
  assert.match(validateMonitorConfig({ ...cfg, speedCron: 'monthly' as 'daily' })!, /in the list/);
  assert.match(validateMonitorConfig({ ...cfg, speedCronTime: '25:00' })!, /24-hour/);
  for (const min of [0, 61, 2.5])
    assert.match(validateMonitorConfig({ ...cfg, probeIntervalMin: min })!, /between 1 and 60/);
  await assert.rejects(saveSnapshotSchedule('yearly' as 'daily'), /in the list/);
  await assert.rejects(setAutoChannelMode('always' as 'auto', untouched), /in the list/);
});

test('a scheduled task is checked where it is written, not only in the form', async () => {
  await assert.rejects(addCronTask({ schedule: '0 25 * * *', command: '/bin/true' }), /not a valid hour/);
  await assert.rejects(addCronTask({ schedule: '0 4 * 13 *', command: '/bin/true' }), /not a valid month/);
  await assert.rejects(addCronTask({ schedule: '0 4 * * *', command: '/bin/true\n* * * * * /bin/false' }), /one line/);
  await assert.rejects(addCronTask({ schedule: '0 4 * * *', command: '  ' }), /one line/);
});

test('lease time: two minutes or more, and a number dnsmasq can count in', () => {
  for (const ok of ['120', '2m', '1h', '12h', '7d', '1w', 'infinite']) assert.equal(isLeaseTime(ok), true, ok);
  for (const bad of ['', '0', '1s', '119', '1m', '9999999w', '99999999999', '12 hours', '-1h', '5x'])
    assert.equal(isLeaseTime(bad), false, bad);
});
