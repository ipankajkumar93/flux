// Wireless screen logic split out in U-R5e: shared SSIDs, per-band checks before Apply (SSID, transmit
// power, management-path warnings), uplink warning, MAC filter input, broadcast check and Adopted AP sync.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { WifiRadio, WifiSsid } from '../src/lib/wireless';
import {
  addMacs,
  bandSsidProblem,
  collidingBands,
  defaultNewEnc,
  isManagedByGateway,
  riskSsids,
  txpowerProblem,
  uplinkWarning
} from '../src/lib/wirelessView';
import { mainOnEveryRadio } from '../src/lib/wifiOwner';
import { autoSyncGatewayMesh, verifyBroadcast, wirelessPreflight } from '../src/lib/wirelessRun';
import { addSharedSsidAcrossRadios, apLimitProblem, liveChannelNote } from '../src/lib/wireless';
import { countryChannelWarnings, otherPasswordWarning, ssidChangeWarnings } from '../src/lib/wirelessView';

const KEY = 'Str0ng!Passw0rd#';

function ssid(over: Partial<WifiSsid> = {}): WifiSsid {
  return {
    ifaceId: 'default_radio0',
    ifname: 'phy0-ap0',
    mode: 'ap',
    network: 'lan',
    ssid: 'Home',
    encryption: 'sae-mixed',
    key: KEY,
    disabled: false,
    hidden: false,
    roaming: false,
    wmm: true,
    isolate: false,
    macfilter: '',
    maclist: [],
    ...over
  };
}

function radio(over: Partial<WifiRadio> = {}): WifiRadio {
  const ssids = over.ssids ?? [ssid()];
  return {
    id: 'radio0',
    band: '24',
    bandLabel: '2.4 GHz',
    disabled: false,
    channel: 'auto',
    htmode: 'HE20',
    country: 'US',
    txpower: '',
    legalChannels: [],
    supportedHwmodes: [],
    supportedHtmodes: [],
    txpowerOptions: [],
    activeTxPower: null,
    uplinks: [],
    ifaceId: ssids[0]?.ifaceId ?? '',
    ssid: ssids[0]?.ssid ?? '',
    encryption: ssids[0]?.encryption ?? '',
    key: ssids[0]?.key ?? '',
    hidden: false,
    roaming: false,
    wmm: true,
    isolate: false,
    ...over,
    ssids
  };
}

test('mainOnEveryRadio: names on every radio, first radio order, no duplicates; none with one radio', () => {
  const a = radio({
    ssids: [ssid({ ssid: 'Home' }), ssid({ ssid: 'IoT', ifaceId: 'b' }), ssid({ ssid: 'Home', ifaceId: 'c' })]
  });
  const b = radio({ id: 'radio1', band: '5', bandLabel: '5 GHz', ssids: [ssid({ ssid: 'Home', ifaceId: 'd' })] });
  assert.deepEqual(
    mainOnEveryRadio([a, b]).map((x) => x.ssid),
    ['Home']
  );
  assert.deepEqual(mainOnEveryRadio([a]), []);
  assert.deepEqual(
    mainOnEveryRadio([radio({ ssids: [ssid({ ssid: '' })] }), radio({ ssids: [ssid({ ssid: '' })] })]),
    []
  );
});

test('collidingBands lists bands already using the name; empty name collides with nothing', () => {
  const rs = [radio(), radio({ id: 'radio1', bandLabel: '5 GHz', ssids: [ssid({ ssid: 'Other' })] })];
  assert.deepEqual(collidingBands(rs, 'Home'), ['2.4 GHz']);
  assert.deepEqual(collidingBands(rs, ''), []);
});

test('bandSsidProblem: first invalid SSID, unchanged saved key is not re-checked', () => {
  assert.equal(bandSsidProblem(radio(), undefined), '');
  assert.match(bandSsidProblem(radio({ ssids: [ssid({ ssid: '' })] }), undefined), /must be 1–32 bytes/);
  assert.match(bandSsidProblem(radio({ ssids: [ssid({ macfilter: 'allow' })] }), undefined), /at least one MAC/);
  const weak = radio({ ssids: [ssid({ key: 'password' })] }); // WPA-legal, below the 12-char policy
  assert.notEqual(bandSsidProblem(weak, undefined), '');
  assert.equal(bandSsidProblem(weak, weak), '', 'a saved key the user did not touch is not re-validated');
});

test('txpowerProblem: empty is driver default; whole dBm up to the highest option (30 without options)', () => {
  assert.equal(txpowerProblem({ txpower: '', txpowerOptions: [] }), '');
  assert.equal(txpowerProblem({ txpower: '30', txpowerOptions: [] }), '');
  assert.match(txpowerProblem({ txpower: '31', txpowerOptions: [] }), /0–30 dBm/);
  assert.match(txpowerProblem({ txpower: '1.5', txpowerOptions: [] }), /0–30 dBm/);
  const opts = [
    { dbm: 10, mw: 10, active: false },
    { dbm: 20, mw: 100, active: true }
  ];
  assert.match(txpowerProblem({ txpower: '21', txpowerOptions: opts }), /0–20 dBm/);
  assert.equal(txpowerProblem({ txpower: ' 20 ', txpowerOptions: opts }), '');
});

test('riskSsids carries client counts only for known interfaces', () => {
  const r = radio({ ssids: [ssid({ disabled: true }), ssid({ ifaceId: 'x', ifname: 'phy0-ap1', ssid: 'B' })] });
  const out = riskSsids(r, radio(), { 'phy0-ap0': 3 });
  assert.deepEqual(out[0], { ssid: 'Home', network: 'lan', disabled: true, prevDisabled: false, connectedClients: 3 });
  assert.equal('connectedClients' in out[1]!, false);
});

test('uplinkWarning: one band, all bands, none', () => {
  const up = radio({ uplinks: ['wwan'] });
  const plain = radio({ id: 'radio1', bandLabel: '5 GHz' });
  assert.equal(uplinkWarning([up, plain], plain, false), '');
  assert.match(uplinkWarning([up, plain], up, false), /2\.4 GHz \(Wi-Fi uplink "wwan"\).*on this band/);
  assert.match(uplinkWarning([up, plain], undefined, true), /on these bands/);
});

test('addMacs: splits, upper-cases, skips duplicates; rejects the whole input on one bad MAC', () => {
  assert.deepEqual(addMacs(['AA:BB:CC:DD:EE:FF'], 'aa:bb:cc:dd:ee:ff, 11:22:33:44:55:66;77:88:99:aa:bb:cc'), {
    list: ['AA:BB:CC:DD:EE:FF', '11:22:33:44:55:66', '77:88:99:AA:BB:CC'],
    bad: ''
  });
  const before = ['AA:BB:CC:DD:EE:FF'];
  assert.deepEqual(addMacs(before, '11:22:33:44:55:66 nope'), { list: before, bad: 'NOPE' });
});

test('defaultNewEnc and isManagedByGateway', () => {
  assert.equal(defaultNewEnc('6'), 'sae');
  assert.equal(defaultNewEnc('5'), 'sae-mixed');
  assert.equal(isManagedByGateway({ role: 'agent', mode: 'adopted' }), true);
  assert.equal(isManagedByGateway({ role: 'agent', mode: 'monitor' }), false);
  assert.equal(isManagedByGateway({ role: 'controller' }), false);
  assert.equal(isManagedByGateway(null), false);
});

test('wirelessPreflight: invalid input stops before any router read; warnings for a LAN SSID being disabled', async () => {
  let reads = 0;
  const deps = {
    getAssociatedMacsByIfname: async () => {
      reads++;
      return { 'phy0-ap0': ['02:00:00:00:00:01', '02:00:00:00:00:02'] };
    },
    getExternalConflictWarning: async () => {
      reads++;
      return null;
    }
  };
  const bad = await wirelessPreflight(radio({ txpower: '99' }), undefined, false, [], deps);
  assert.match(bad.error, /Transmit power/);
  assert.equal(reads, 0);

  const ok = await wirelessPreflight(radio(), radio(), false, [], deps);
  assert.deepEqual(ok, { error: '', warnings: [] });

  const off = await wirelessPreflight(radio({ ssids: [ssid({ disabled: true })] }), radio(), false, [], deps);
  assert.equal(off.warnings.length, 1);
  assert.match(off.warnings[0]!, /Disabling LAN Wi-Fi "Home" \(2 device\(s\) connected\)/);

  reads = 0;
  const skipped = await wirelessPreflight(radio({ ssids: [ssid({ disabled: true })] }), radio(), true, [], deps);
  assert.deepEqual(skipped, { error: '', warnings: [] });
  assert.equal(reads, 0, 'the unsaved-changes Save path skips the prompt');
});

test('wirelessPreflight adds a foreign pending-edit warning', async () => {
  const res = await wirelessPreflight(radio(), radio(), false, [], {
    getAssociatedMacsByIfname: async () => ({}),
    getExternalConflictWarning: async () => 'LuCI has pending wireless changes'
  });
  assert.deepEqual(res.warnings, ['LuCI has pending wireless changes']);
});

test('verifyBroadcast toasts each radio warning as an error', async () => {
  const toasts: string[] = [];
  verifyBroadcast(['radio0'], {
    waitForRadiosHealthy: async (ids: string[]) => ids.map((i) => `${i} down`),
    toast: (m: string, k?: string) => void toasts.push(`${k}:${m}`)
  } as never);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(toasts, ['error:radio0 down']);
});

test('autoSyncGatewayMesh: silent with no Adopted APs or without flux-mesh; reports partial and full sync', async () => {
  const run = async (res: unknown, fail = false) => {
    const toasts: string[] = [];
    await autoSyncGatewayMesh({
      syncAdoptedBeacons: async () => {
        if (fail) throw new Error('no flux-mesh');
        return res;
      },
      checkBeaconRadios: async (ip: string) => (ip === '10.0.0.2' ? ['5 GHz not broadcasting'] : []),
      toast: (m: string, k?: string) => void toasts.push(`${k}:${m}`)
    } as never);
    await new Promise((r) => setTimeout(r, 0));
    return toasts;
  };
  assert.deepEqual(await run({ attempted: 0, syncedIps: [], outOfSyncIps: [] }), []);
  assert.deepEqual(await run(null, true), []);
  assert.deepEqual(await run({ attempted: 2, syncedIps: ['10.0.0.3'], outOfSyncIps: ['10.0.0.4'] }), [
    'info:1/2 Adopted APs synced. 1 marked Out of sync (open Beacons to sync).'
  ]);
  const full = await run({ attempted: 1, syncedIps: ['10.0.0.2'], outOfSyncIps: [] });
  assert.deepEqual(
    full.sort(),
    ['error:Adopted AP 10.0.0.2: 5 GHz not broadcasting', 'success:Wi-Fi synced to 1 Adopted AP.'].sort()
  );
});

// HW-92 (WIFI-04): nothing said that the same name had another password on the other band.
test('otherPasswordWarning: names the bands where the same Wi-Fi has another password', () => {
  const here = radio();
  const five = (over: Partial<WifiSsid>) =>
    radio({ id: 'radio1', band: '5', bandLabel: '5 GHz', ssids: [ssid({ ifaceId: 'five', ifname: 'phy1-ap0', ...over })] });
  assert.equal(otherPasswordWarning([here, five({})], 'radio0', ssid()), '', 'same password');
  assert.match(otherPasswordWarning([here, five({ key: 'other-Passw0rd!' })], 'radio0', ssid()), /another password on 5 GHz/);
  assert.match(otherPasswordWarning([here, five({ encryption: 'none' })], 'radio0', ssid()), /5 GHz/, 'open there');
  assert.equal(otherPasswordWarning([here, five({ ssid: 'Else', key: 'x' })], 'radio0', ssid()), '', 'another name');
  assert.equal(
    otherPasswordWarning([here, five({ encryption: 'owe', key: '' })], 'radio0', ssid({ encryption: 'none' })),
    '',
    'open and enhanced open have no password'
  );
  assert.equal(otherPasswordWarning([here, five({ ssid: '' })], 'radio0', ssid({ ssid: '', key: 'x' })), '');
});

// HW-93 (WIFI-11, WIFI-15): connected devices were cut off without a word.
test('ssidChangeWarnings: joining again, and connected devices missing from the allow list', () => {
  const macs = { 'phy0-ap0': ['AA:00:00:00:00:01', 'AA:00:00:00:00:02'] };
  const warn = (over: Partial<WifiSsid>, was: Partial<WifiSsid> = {}, m: Record<string, string[]> = macs) =>
    ssidChangeWarnings(radio({ ssids: [ssid(over)] }), radio({ ssids: [ssid(was)] }), [], m);
  assert.deepEqual(warn({}), [], 'nothing changed');
  assert.match(warn({ ssid: 'New' })[0]!, /"Home" must join again.*now: 2/);
  assert.match(warn({ key: 'Other-Passw0rd!' })[0]!, /must join again/);
  assert.deepEqual(warn({ ssid: 'New' }, {}, {}), [], 'nobody connected');
  assert.deepEqual(warn({ ssid: 'New', disabled: true }), [], 'turned off: the other check says so');
  assert.match(warn({ macfilter: 'allow', maclist: ['aa:00:00:00:00:01'] })[0]!, /not on the allow list of "Home": 1/);
  assert.deepEqual(warn({ macfilter: 'allow', maclist: macs['phy0-ap0'] }), [], 'everybody is listed');
  assert.deepEqual(warn({ macfilter: 'deny', maclist: ['AA:00:00:00:00:01'] }), [], 'a block is meant to cut off');
  const same = { macfilter: 'allow' as const, maclist: ['AA:00:00:00:00:01'] };
  assert.deepEqual(warn({ ...same, hidden: true }, same), [], 'the list did not change');
  assert.deepEqual(ssidChangeWarnings(radio({ disabled: true, ssids: [ssid({ ssid: 'New' })] }), radio(), [], macs), []);
});

// HW-95 (WIFI-07): a new country can forbid the set channel; that band then stays off.
test('countryChannelWarnings: fixed channels that a new country may forbid, on every band', () => {
  const five = radio({ id: 'radio1', band: '5', bandLabel: '5 GHz', channel: '149' });
  const all = (over: Partial<WifiRadio>, others = [five]) => countryChannelWarnings(radio(over), radio(), others);
  assert.deepEqual(all({ channel: '13' }), [], 'same country');
  assert.equal(all({ channel: '13', country: 'DE' }).length, 2);
  assert.match(all({ channel: '13', country: 'DE' })[0]!, /2\.4 GHz is set to channel 13.*in DE/);
  assert.match(all({ channel: '6', country: 'DE' })[0]!, /5 GHz is set to channel 149/);
  assert.deepEqual(all({ channel: '6', country: 'DE' }, []), [], 'channels 1 to 11 work everywhere');
  assert.deepEqual(all({ channel: 'auto', country: 'DE' }, [radio({ ...five, channel: 'auto' })]), []);
  assert.deepEqual(all({ channel: '6', country: '' }), []);
});

// HW-95 (WIFI-06, WIFI-20): the page showed only the set channel.
test('liveChannelNote: the channel that runs, and why it is another one', () => {
  const note = (over: Partial<WifiRadio>) => liveChannelNote(radio({ savedChannel: '36', activeChannel: 36, ...over }));
  const legal = ['36', '44', '149'].map((channel) => ({ channel, mhz: null }));
  assert.equal(note({}), '');
  assert.match(note({ activeChannel: 44 }), /channel 44, not 36.*radar/);
  assert.match(note({ activeChannel: 149, uplinks: ['Upstairs'] }), /channel 149: the Wi-Fi uplink "Upstairs"/);
  assert.equal(note({ uplinks: ['Upstairs'] }), '', 'both on the set channel');
  assert.equal(note({ savedChannel: 'auto' }), 'Running on channel 36.');
  assert.match(note({ savedChannel: '13', activeChannel: 0, legalChannels: legal }), /Channel 13 is not allowed/);
  assert.equal(note({ activeChannel: 0 }), '', 'still starting');
  assert.equal(note({ activeChannel: 44, disabled: true }), '');
});

// HW-94 (WIFI-16): one network too many was written, and the radio then ran without some of them.
test('the number of networks a radio can run: refused with the number, before anything is written', async () => {
  const two = radio({ apLimit: 2, ssids: [ssid(), ssid({ ifaceId: 'b', ssid: 'Guest' })] });
  assert.match(apLimitProblem(two, 1), /2\.4 GHz can run 2 Wi-Fi networks/);
  assert.equal(apLimitProblem(two), '');
  assert.equal(apLimitProblem(radio(), 99), '', 'the router does not say');
  const off = radio({ apLimit: 1, ssids: [ssid(), ssid({ ifaceId: 'b', ssid: 'Guest', disabled: true })] });
  assert.equal(apLimitProblem(off), '', 'networks that are off do not count');
  const deps = { getAssociatedMacsByIfname: async () => ({}), getExternalConflictWarning: async () => null };
  const on = { ...off, ssids: off.ssids.map((s) => ({ ...s, disabled: false })) };
  assert.match((await wirelessPreflight(on, off, false, [], deps)).error, /can run 1 Wi-Fi/);
  const over = { ...on, apLimit: 1 };
  assert.equal((await wirelessPreflight(over, over, false, [], deps)).error, '', 'an old excess does not block other changes');
  await assert.rejects(addSharedSsidAcrossRadios([two], 'New', 'psk2', KEY), /can run 2 Wi-Fi/);
});
