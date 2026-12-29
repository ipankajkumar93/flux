// Setup Wizard split out in U-R5w: step checks, band rules, and the single apply-with-rollback finish.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { WanCfg } from '../src/lib/wan';
import type { WifiRadio } from '../src/lib/wireless';
import { UbusError } from '../src/lib/ubus';
import {
  bandScope,
  countryLabel,
  encForSelection,
  sixGhzNote,
  ssidHint,
  step1Problem,
  step2Problem,
  step3Problem,
  toggledBandIds,
  wizardLuciRows
} from '../src/lib/setupWizardView';
import { finishWizardRun, type SetupWizardDeps, type WizardChoices } from '../src/lib/setupWizardRun';

const r = (id: string, band: WifiRadio['band'], bandLabel: string) => ({ id, band, bandLabel }) as WifiRadio;
const r24 = r('radio0', '24', '2.4 GHz');
const r5 = r('radio1', '5', '5 GHz');
const r6 = r('radio2', '6', '6 GHz');

test('step checks', () => {
  assert.equal(step1Problem('', '', ''), '', 'blank host and password keep the current ones');
  assert.notEqual(step1Problem('bad name!', '', ''), '');
  assert.notEqual(step1Problem('gw', 'short', 'short'), '');
  assert.equal(step1Problem('gw', 'Str0ng-passw0rd!', 'x'), 'Passwords do not match');
  assert.equal(
    step2Problem({ proto: 'pppoe', username: ' ', ipaddr: '', netmask: '', gateway: '' }),
    'Enter PPPoE username'
  );
  assert.equal(
    step2Problem({ proto: 'static', username: '', ipaddr: '1.2.3.4', netmask: '255.255.255.0', gateway: 'x' }),
    'Enter valid static IP, mask, and gateway'
  );
  assert.equal(step2Problem({ proto: 'dhcp', username: '', ipaddr: '', netmask: '', gateway: '' }), '');
  assert.equal(step3Problem(0, 0, '', 'none', '', '?'), '', 'no radios: nothing to check');
  assert.equal(step3Problem(2, 0, 'x', 'none', '', '?'), 'Choose at least one Wi-Fi band');
  assert.equal(step3Problem(2, 1, '', 'none', '', '24'), 'Wi-Fi name must be 1–32 bytes');
  assert.equal(step3Problem(1, 1, 'Home', 'psk2', 'Str0ng-passw0rd!', '24'), '');
  assert.notEqual(step3Problem(1, 1, 'Home', 'psk2', 'Str0ng-passw0rd!', '6'), '');
});

test('band rules', () => {
  assert.equal(bandScope([r5]), '5');
  assert.equal(bandScope([r24, r5]), '?');
  assert.equal(encForSelection([r6], 'psk2'), 'sae');
  assert.equal(encForSelection([r6], 'none'), 'owe');
  assert.equal(encForSelection([r24, r6], 'psk2'), 'psk2');
  assert.deepEqual(toggledBandIds([r24, r5, r6], ['radio2'], 'radio0'), ['radio0', 'radio2']);
  assert.deepEqual(toggledBandIds([r24, r5, r6], ['radio0', 'radio2'], 'radio0'), ['radio2']);
  assert.equal(ssidHint([r24, r5], [r24, r5]), 'Applied across 2.4 GHz + 5 GHz for seamless roaming');
  assert.equal(ssidHint([], [r24]), 'Broadcast on 2.4 GHz');
  assert.equal(sixGhzNote(true, 2, 'psk2'), '6 GHz will use WPA3-SAE automatically.');
  assert.equal(sixGhzNote(true, 2, 'none'), '6 GHz will use OWE (open network) automatically.');
  assert.equal(sixGhzNote(true, 1, 'psk2'), '');
  assert.equal(countryLabel([{ code: 'IN', name: 'India' }], 'IN'), 'IN — India');
  assert.equal(countryLabel([], ''), 'Driver default');
  assert.equal(wizardLuciRows(4).length, 4);
});

const wan = { proto: 'dhcp' } as WanCfg;
const choices = (o: Partial<WizardChoices> = {}): WizardChoices => ({
  hostname: ' ',
  zonename: 'UTC',
  timezone: 'UTC',
  wan,
  radios: [r24],
  selected: [r24],
  ssid: ' Home ',
  wifiEnc: 'psk2',
  wifiKey: 'Str0ng-passw0rd!',
  country: 'IN',
  newPass: '',
  ...o
});
function fake(o: { stageFail?: boolean; applyCode?: number } = {}) {
  const log: string[] = [];
  const deps = {
    loadSystem: async () => ({ id: 'sys', hostname: 'gw', zonename: 'UTC', timezone: 'UTC' }),
    stageSystem: async (s: { hostname: string }) => void log.push(`system:${s.hostname}`),
    stageWan: async () => {
      log.push('wan');
      if (o.stageFail) throw new Error('bad wan');
    },
    stagePrimarySsidAcrossRadios: async (_s: unknown, ssid: string, ...rest: unknown[]) =>
      void log.push(`wifi:${ssid}:${rest.length}`),
    stageRadiosCountry: async () => void log.push('country'),
    uciApplyRollback: async () => {
      log.push('apply');
      if (o.applyCode !== undefined) throw new UbusError(o.applyCode, 'x');
    },
    uciRevert: async () => void log.push('revert'),
    setPassword: async () => void log.push('password'),
    startRollbackConfirm: (label: string) => void log.push(`confirm:${label}`),
    syncAdoptedBeacons: async () => {},
    go: (p: string) => void log.push(`go:${p}`),
    toast: (m: string) => void log.push(`toast:${m}`)
  };
  return { deps: deps as unknown as SetupWizardDeps, log };
}

test('finish: stage everything, apply once with rollback, password after the apply', async () => {
  const f = fake();
  await finishWizardRun(choices({ newPass: 'Str0ng-passw0rd!' }), f.deps);
  assert.deepEqual(f.log, [
    'system:OpenWrt',
    'wan',
    'wifi:Home:4',
    'apply',
    'password',
    'confirm:Setup Wizard settings'
  ]);
});

test('finish: no band chosen still stages the country; unchanged settings are not an error', async () => {
  const f = fake({ applyCode: 5 });
  await finishWizardRun(choices({ selected: [] }), f.deps);
  assert.deepEqual(f.log, [
    'system:OpenWrt',
    'wan',
    'country',
    'apply',
    'toast:Nothing to change: your router already has these settings.',
    'go:overview'
  ]);
});

test('finish: a staging failure reverts and never applies or changes the password', async () => {
  const f = fake({ stageFail: true });
  await finishWizardRun(choices({ newPass: 'Str0ng-passw0rd!' }), f.deps);
  assert.deepEqual(f.log.slice(0, 3), ['system:OpenWrt', 'wan', 'revert']);
  assert.ok(!f.log.includes('apply') && !f.log.includes('password'));
  assert.match(f.log.at(-1)!, /^toast:Could not finish setup/);
});

test('finish: an apply error other than "nothing to change" is reported, password untouched', async () => {
  const f = fake({ applyCode: 4 });
  await finishWizardRun(choices({ newPass: 'Str0ng-passw0rd!' }), f.deps);
  assert.ok(!f.log.includes('password'));
  assert.match(f.log.at(-1)!, /^toast:Could not finish setup/);
});
