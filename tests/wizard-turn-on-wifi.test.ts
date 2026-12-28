// U-WIZ-WIFION: OpenWrt's first Wi-Fi config is off on every band; the Setup Wizard can turn it on. Wi-Fi that was
// turned off on purpose stays off unless the user switches it on (HW-16).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { alsoTurnedOn, isFactoryWifi, turnOnCountryProblem, wizardOffRadios } from '../src/lib/setupWizardView';
import { finishWizardRun, setupWizardDeps, type SetupWizardDeps, type WizardChoices } from '../src/lib/setupWizardRun';
import { loadWireless, stagePrimarySsidAcrossRadios, stageRadiosOn } from '../src/lib/wireless';

const KEY = 'Str0ng-passw0rd!';
/** /etc/config/wireless as 25.12's mac80211.uc writes it on a clean flash. */
const factory = () => ({
  radio0: { '.type': 'wifi-device', band: '2g', channel: '1', htmode: 'HE20' },
  default_radio0: {
    '.type': 'wifi-iface',
    device: 'radio0',
    mode: 'ap',
    network: 'lan',
    ssid: 'OpenWrt',
    encryption: 'none',
    disabled: '1'
  },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80' },
  default_radio1: {
    '.type': 'wifi-iface',
    device: 'radio1',
    mode: 'ap',
    network: 'lan',
    ssid: 'OpenWrt',
    encryption: 'none',
    disabled: '1'
  }
});

test('a fresh router is told apart from Wi-Fi that was set up and then turned off', async () => {
  const r = createMockRouter({ uci: { wireless: factory() } });
  try {
    const radios = await loadWireless();
    assert.equal(wizardOffRadios(radios).length, 2);
    assert.equal(isFactoryWifi(radios), true);
    r.uci.wireless.default_radio0.ssid = 'Home';
    assert.equal(isFactoryWifi(await loadWireless()), false, 'own name');
    r.uci.wireless.default_radio0.ssid = 'OpenWrt';
    r.uci.wireless.default_radio0.key = KEY;
    assert.equal(isFactoryWifi(await loadWireless()), false, 'own password');
    delete r.uci.wireless.default_radio1.disabled;
    const mixed = await loadWireless();
    assert.deepEqual(wizardOffRadios(mixed), [], 'one band is on: the wizard edits that one, as before');
    assert.equal(isFactoryWifi(mixed), false);
  } finally {
    r.restore();
  }
  assert.equal(isFactoryWifi([]), false, 'no radios');
});

test('turning on needs a real country', () => {
  assert.notEqual(turnOnCountryProblem(''), '');
  assert.notEqual(turnOnCountryProblem('00'), '', 'world is no country');
  assert.equal(turnOnCountryProblem('IN'), '');
});

test('only the chosen band is turned on; on means no disabled option', async () => {
  const r = createMockRouter({ uci: { wireless: factory() } });
  try {
    const radios = await loadWireless();
    const chosen = radios.filter((x) => x.id === 'radio0');
    await stagePrimarySsidAcrossRadios(chosen, 'Home', 'sae-mixed', KEY, 'IN', radios);
    await stageRadiosOn(chosen);
    const w = r.uci.wireless;
    assert.equal('disabled' in w.default_radio0, false);
    assert.deepEqual(
      [w.default_radio0.ssid, w.default_radio0.encryption, w.default_radio0.key],
      ['Home', 'sae-mixed', KEY]
    );
    assert.equal(w.default_radio1.disabled, '1', 'the other band stays off');
    assert.equal(w.default_radio1.ssid, 'OpenWrt');
    assert.equal(w.radio1.country, 'IN', 'the country goes to every radio');
  } finally {
    r.restore();
  }
});

test('a radio that is off itself is turned on, also when its network already matches', async () => {
  const wl: Record<string, Record<string, unknown>> = factory();
  wl.radio0 = { ...wl.radio0, disabled: '1' };
  wl.default_radio0 = { ...wl.default_radio0, ssid: 'Home', encryption: 'sae-mixed', key: KEY };
  wl.guest = {
    '.type': 'wifi-iface',
    device: 'radio0',
    mode: 'ap',
    network: 'guest',
    ssid: 'Guest',
    encryption: 'none'
  };
  const r = createMockRouter({ uci: { wireless: wl } as never });
  try {
    const chosen = (await loadWireless()).filter((x) => x.id === 'radio0');
    assert.deepEqual(alsoTurnedOn(chosen), ['Guest'], 'said in advance');
    await stagePrimarySsidAcrossRadios(chosen, 'Home', 'sae-mixed', KEY, 'IN', chosen);
    await stageRadiosOn(chosen);
    assert.equal('disabled' in r.uci.wireless.radio0, false);
    assert.equal('disabled' in r.uci.wireless.default_radio0, false);
  } finally {
    r.restore();
  }
});

function run(o: { turnOn?: boolean; failOn?: boolean }) {
  const log: string[] = [];
  const note = (s: string) => async () => void log.push(s);
  const deps = {
    ...setupWizardDeps,
    loadSystem: async () => ({ id: 'sys', hostname: 'h', zonename: 'UTC', timezone: 'UTC' }),
    stageSystem: note('system'),
    stageWan: note('wan'),
    stagePrimarySsidAcrossRadios: note('wifi'),
    stageRadiosCountry: note('country'),
    stageRadiosOn: async (rs: { id: string }[]) => {
      log.push(`on:${rs.map((x) => x.id).join()}`);
      if (o.failOn) throw new Error('refused');
    },
    verifyBroadcast: (ids: string[]) => void log.push(`check:${ids.join()}`),
    uciApplyRollback: note('apply'),
    uciRevert: note('revert'),
    startRollbackConfirm: () => void log.push('confirm'),
    toast: (m: string) => void log.push(`toast:${m}`)
  } as unknown as SetupWizardDeps;
  const choices = {
    hostname: 'h',
    zonename: 'UTC',
    timezone: 'UTC',
    wan: {},
    radios: [{ id: 'radio0' }, { id: 'radio1' }],
    selected: [{ id: 'radio0' }],
    ssid: 'Home',
    wifiEnc: 'sae-mixed',
    wifiKey: KEY,
    country: 'IN',
    newPass: '',
    scope: { internet: true, wifi: 'own' },
    ...(o.turnOn ? { turnOn: true } : {})
  } as unknown as WizardChoices;
  return finishWizardRun(choices, deps).then(() => log);
}

test('one apply with rollback, then the chosen bands are checked; a failure stages nothing', async () => {
  assert.deepEqual(await run({ turnOn: true }), [
    'system',
    'wan',
    'wifi',
    'on:radio0',
    'apply',
    'check:radio0',
    'confirm'
  ]);
  assert.deepEqual(await run({}), ['system', 'wan', 'wifi', 'apply', 'confirm'], 'Wi-Fi already on: as before');
  const failed = await run({ turnOn: true, failOn: true });
  assert.ok(failed.includes('revert') && !failed.includes('apply'), failed.join(' '));
});
