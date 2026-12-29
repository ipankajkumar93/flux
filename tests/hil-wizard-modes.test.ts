// HIL HW-15: an unchanged Setup Wizard renamed every band to the first band's name ("All unified"
// was preselected with the first band's values). HW-16: on an access point it offered WAN choices for
// the disabled WAN and wrote Wi-Fi settings into networks that are off; on an Adopted AP it would
// override the Gateway's Wi-Fi profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initialWifiPick, unifyNotice, wizardScope, wizardWifiRadios } from '../src/lib/setupWizardView';
import { finishWizardRun, setupWizardDeps, type SetupWizardDeps, type WizardChoices } from '../src/lib/setupWizardRun';

const radio = (id: string, ssid: string, key = 'k3y-0123456789', encryption = 'sae-mixed', off = false) => ({
  id, disabled: false, ssids: [{ ssid, key, encryption, disabled: off }]
});

// User decision 2026-12-23 (replaces HW-15's first-band pick): All unified always starts selected, and
// unifyNotice warns when that would change bands that differ now (the HW-15 rename risk, made visible).
test('initialWifiPick: All unified always; unifyNotice says what would change', () => {
  assert.deepEqual(initialWifiPick([radio('radio0', 'Home'), radio('radio1', 'Home')]), ['radio0', 'radio1']);
  assert.deepEqual(initialWifiPick([radio('radio0', 'Home-24'), radio('radio1', 'Home-5')]), ['radio0', 'radio1'], 'own names too');
  assert.deepEqual(initialWifiPick([]), []);
  assert.equal(unifyNotice([radio('radio0', 'Home'), radio('radio1', 'Home')]), null, 'nothing changes');
  assert.deepEqual(unifyNotice([radio('radio0', 'Home-24'), radio('radio1', 'Home-5')]), { names: ['Home-24', 'Home-5'], namesDiffer: true });
  assert.deepEqual(unifyNotice([radio('radio0', 'Home'), radio('radio1', 'Home', 'other-password-1')]), { names: ['Home'], namesDiffer: false }, 'own passwords');
  assert.deepEqual(unifyNotice([radio('radio0', 'Home'), radio('radio1', 'Home', 'k3y-0123456789', 'psk2')]), { names: ['Home'], namesDiffer: false }, 'own security');
  assert.equal(unifyNotice([radio('radio0', 'Home')]), null, 'one band');
});

test('Wi-Fi & Mesh, Beacons and the wizard put Unified Wi-Fi / All unified first and select it', () => {
  const w = readFileSync('src/screens/Wireless.svelte', 'utf8');
  assert.match(w, /return i >= 0 \? i : radios\.length === 1 \? 0 : 'all';/);
  assert.ok(w.indexOf("tr('wireless.unifiedWiFi'") < w.indexOf('{#each radios as rr, i (rr.id)}'), 'Unified Wi-Fi tab first');
  const b = readFileSync('src/components/apDetail/ApWifiTab.svelte', 'utf8');
  assert.ok(b.indexOf("tr('wireless.unifiedWiFi'") < b.indexOf('{#each radios as rr, idx (rr.id)}'), 'Beacons: Unified Wi-Fi first');
  assert.match(b, /return i >= 0 \? i : isMonitored && radios\.length > 1 \? 'all' : 0;/);
  const z = readFileSync('src/components/setupWizard/WizStepWifi.svelte', 'utf8');
  assert.ok(z.indexOf("'wireless.unifiedWiFi'") > 0 && z.indexOf("'wireless.unifiedWiFi'") < z.indexOf("'wizStepWifi.only'"), 'Unified Wi-Fi first');
  assert.match(z, /\{#if unify && allBandsSelected\}/);
});

test('HW-16 wizardWifiRadios + wizardScope per mode', () => {
  const all = [radio('radio0', 'OpenWrt', '', 'none', true), radio('radio1', 'OpenWrt', '', 'none', true)];
  assert.deepEqual(wizardWifiRadios(all), [], 'networks that are off are not offered');
  assert.deepEqual(wizardWifiRadios([radio('radio0', 'A'), { ...radio('radio1', 'B'), disabled: true }]).map((r) => r.id), ['radio0']);
  assert.deepEqual(wizardScope(false, false, 2, 2), { internet: true, wifi: 'own' }, 'router / Gateway');
  assert.deepEqual(wizardScope(true, false, 0, 2), { internet: false, wifi: 'off' }, 'wired AP, Wi-Fi off');
  assert.deepEqual(wizardScope(true, false, 2, 2), { internet: false, wifi: 'own' }, 'Monitored AP: its own Wi-Fi');
  assert.deepEqual(wizardScope(true, true, 2, 2), { internet: false, wifi: 'gateway' }, 'Adopted AP');
  assert.deepEqual(wizardScope(false, false, 0, 0), { internet: true, wifi: 'own' }, 'no radios at all');
});

function runWith(scope: WizardChoices['scope']) {
  const calls: string[] = [];
  const deps: SetupWizardDeps = {
    ...setupWizardDeps,
    loadSystem: async () => ({ id: 'sys', hostname: 'h', zonename: 'UTC', timezone: 'UTC' }) as never,
    stageSystem: async () => { calls.push('system'); },
    stageWan: async () => { calls.push('wan'); },
    stagePrimarySsidAcrossRadios: async () => { calls.push('wifi'); },
    stageRadiosCountry: async () => { calls.push('country'); },
    uciApplyRollback: async () => { calls.push('apply'); return {} as never; },
    uciRevert: async () => {},
    setPassword: async () => {},
    startRollbackConfirm: () => {},
    syncAdoptedBeacons: async () => {},
    go: () => {},
    toast: () => {}
  } as unknown as SetupWizardDeps;
  const c = {
    hostname: 'h', zonename: 'UTC', timezone: 'UTC', wan: {} as never, radios: [{ id: 'radio0' }] as never,
    selected: [{ id: 'radio0' }] as never, ssid: 'S', wifiEnc: 'sae-mixed', wifiKey: 'k3y-0123456789', country: 'IN', newPass: '',
    ...(scope ? { scope } : {})
  } as WizardChoices;
  return finishWizardRun(c, deps).then(() => calls);
}

test('HW-16 finishWizardRun stages only what the mode allows', async () => {
  assert.deepEqual(await runWith(undefined), ['system', 'wan', 'wifi', 'apply'], 'router: everything (unchanged default)');
  assert.deepEqual(await runWith({ internet: false, wifi: 'own' }), ['system', 'wifi', 'apply'], 'Monitored AP: no WAN');
  assert.deepEqual(await runWith({ internet: false, wifi: 'off' }), ['system', 'country', 'apply'], 'Wi-Fi off: country only');
  assert.deepEqual(await runWith({ internet: false, wifi: 'gateway' }), ['system', 'apply'], 'Adopted AP: neither Wi-Fi nor country');
});

test('HW-15/16 the screen uses the helpers', () => {
  const src = readFileSync('src/screens/SetupWizard.svelte', 'utf8');
  assert.match(src, /selectedRadioIds = initialWifiPick\(on\.length \? on : off\)/);
  assert.match(src, /wizardWifiRadios\(radios\)/);
  assert.match(src, /fromLan=\{!scope\.internet\}/);
  assert.match(src, /mode=\{scope\.wifi\}/);
  assert.match(src, /countryFromGateway=\{scope\.wifi === 'gateway'\}/);
});

test('HW-19 the wizard reports the Adopted-AP sync (shared autoSyncGatewayMesh), not a silent call', () => {
  const src = readFileSync('src/lib/setupWizardRun.ts', 'utf8');
  assert.match(src, /syncAdoptedBeacons: \(\): Promise<void> => autoSyncGatewayMesh\(\)/);
  assert.doesNotMatch(src, /from '\.\/meshSync'/);
});
