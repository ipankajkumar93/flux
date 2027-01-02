import test from 'node:test';
import assert from 'node:assert/strict';
import { overlapShare } from '../src/lib/channelPick';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  loadWireless,
  saveWireless,
  addSsidToRadio,
  deleteSsid,
  setRadioChannel,
  radioProblem,
  widthOptionsForMode,
  htmodeOptions,
  htmodeWidthMhz
} from '../src/lib/wireless';
import { uciEncryption, joinNetwork, scan, type ScanResult } from '../src/lib/repeater';
import { isIotWifiIface } from '../src/lib/iotModel';
import { loadGuestState, createGuest } from '../src/lib/guest';
import { createIot, pmfFor, saveIotWifi, addOptional5gIot } from '../src/lib/iot';
import { readFileSync } from 'node:fs';

const wl = () => ({
  radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'VHT80', country: 'DE' },
  home: {
    '.type': 'wifi-iface',
    device: 'radio0',
    mode: 'ap',
    network: 'lan',
    ssid: 'Home',
    encryption: 'psk2',
    key: 'Secret123!abc'
  }
});
const pending = { wireless: [['set', 'home', 'ssid', 'LuciEdit']] as unknown[][] };
const has = (calls: { object: string; method: string }[], m: string) =>
  calls.some((c) => `${c.object}.${c.method}` === m);

// C-28: add/delete/channel go through the transaction wrapper (external-change check + revert on failure).
test('C-28 deleteSsid/addSsidToRadio/setRadioChannel refuse to stack on foreign pending edits', async () => {
  const r = createMockRouter({ uci: { wireless: wl() }, changes: pending });
  try {
    await assert.rejects(deleteSsid('home'), /outside Flux/);
    await assert.rejects(addSsidToRadio('radio0', 'X', 'psk2', 'Secret123!abc'), /outside Flux/);
    await assert.rejects(setRadioChannel('radio0', '40'), /outside Flux/);
    assert.ok(r.uci.wireless.home, 'nothing deleted');
    assert.ok(!has(r.calls, 'uci.revert'), 'foreign edits not reverted');
  } finally {
    r.restore();
  }
});

test('C-28 a failing addSsidToRadio reverts the staged wireless edits', async () => {
  const r = createMockRouter({ uci: { wireless: wl() } });
  r.handlers['uci.apply'] = () => ubusError(6);
  try {
    await assert.rejects(addSsidToRadio('radio0', 'Extra', 'psk2', 'Secret123!abc'));
    assert.ok(has(r.calls, 'uci.revert'));
  } finally {
    r.restore();
  }
});

// C-36
test('C-36 saveWireless keeps a channel committed meanwhile when the user did not change it', async () => {
  const r = createMockRouter({ uci: { wireless: wl() } });
  try {
    const radio = (await loadWireless()).find((x) => x.id === 'radio0')!;
    r.uci.wireless.radio0.channel = '149'; // changed in LuCI after this page loaded
    await saveWireless({ ...radio, txpower: '10' }, radio);
    assert.equal(r.uci.wireless.radio0.channel, '149');
    assert.equal(r.uci.wireless.radio0.txpower, '10');
    // HW-177: changing the same field on a stale baseline refuses instead of overwriting LuCI's '149'.
    await assert.rejects(() => saveWireless({ ...radio, channel: '44' }, radio), /changed outside Flux/i);
    assert.equal(r.uci.wireless.radio0.channel, '149');
    const reloaded = (await loadWireless()).find((x) => x.id === 'radio0')!;
    await saveWireless({ ...reloaded, channel: '44' }, reloaded);
    assert.equal(r.uci.wireless.radio0.channel, '44');
  } finally {
    r.restore();
  }
});

test('C-36 channel, htmode and country are validated in the lib before staging', async () => {
  assert.match(radioProblem({ channel: 'abc', htmode: '', country: '' }), /channel/i);
  assert.match(radioProblem({ channel: '36', htmode: 'bogus', country: '' }), /width/i);
  assert.match(radioProblem({ channel: '36', htmode: 'VHT80', country: 'GERMANY' }), /Country/);
  assert.equal(radioProblem({ channel: 'auto', htmode: 'HE80', country: 'de' }), '');
  const r = createMockRouter({ uci: { wireless: wl() } });
  try {
    const radio = (await loadWireless())[0]!;
    await assert.rejects(saveWireless({ ...radio, channel: '36; reboot' }, radio), /channel/i);
    await assert.rejects(setRadioChannel('radio0', 'x'), /channel/i);
    assert.ok(!has(r.calls, 'uci.set'), 'nothing staged');
  } finally {
    r.restore();
  }
});

// C-37
test('C-37 EHT320 is not offered on 5 GHz', () => {
  assert.ok(!htmodeOptions('', '5').includes('EHT320'));
  assert.ok(htmodeOptions('', '6').includes('EHT320'));
  assert.ok(!widthOptionsForMode('BE', '5').some((o) => o.value === 'EHT320'));
});

// C-35
test('C-35 channel overlap is width aware', () => {
  assert.equal(htmodeWidthMhz('VHT80'), 80);
  assert.equal(overlapShare('5', 36, 40, 80), 1);
  assert.equal(overlapShare('5', 36, 40, 20), 0.5, 'an 80 MHz neighbour probably reaches it');
  assert.equal(overlapShare('5', 36, 149, 80), 0);
  assert.equal(overlapShare('24', 1, 3, 20), 1);
  assert.equal(overlapShare('24', 1, 6, 20), 0);
  const src = readFileSync('src/screens/ChannelScanner.svelte', 'utf8');
  assert.match(src, /applying/);
  assert.match(src, /waitForRadiosHealthy/);
});

// C-27
test('C-27 scan encryption mapping is explicit, not "everything is psk2"', () => {
  assert.equal(uciEncryption({ enabled: false }).encryption, 'none');
  assert.equal(uciEncryption({ enabled: true, authentication: ['owe'] }).encryption, 'owe');
  assert.equal(uciEncryption({ enabled: true, wpa: [1], authentication: ['psk'] }).encryption, 'psk');
  assert.equal(uciEncryption({ enabled: true, wpa: [1, 2], authentication: ['psk'] }).encryption, 'psk-mixed');
  assert.equal(uciEncryption({ enabled: true, wpa: [2], authentication: ['psk'] }).encryption, 'psk2');
  assert.equal(uciEncryption({ enabled: true, wpa: [3], authentication: ['sae'] }).encryption, 'sae');
  assert.ok(uciEncryption({ enabled: true, wpa: [2], authentication: ['8021x'] }).unsupported);
  assert.ok(uciEncryption({ enabled: true, wpa: [], authentication: ['none'] }).unsupported);
});

test('C-27 scan keeps hidden networks nameless and dedupes by SSID and band', async () => {
  const r = createMockRouter({
    uci: {
      wireless: { radio0: { '.type': 'wifi-device', band: '5g' }, radio1: { '.type': 'wifi-device', band: '2g' } }
    }
  });
  r.handlers['iwinfo.scan'] = () => ({
    results: [
      { ssid: 'Net', bssid: 'aa', signal: -50, encryption: { enabled: true, wpa: [2], authentication: ['psk'] } },
      { ssid: '', bssid: 'bb', signal: -60, encryption: { enabled: true, wpa: [2], authentication: ['psk'] } }
    ]
  });
  try {
    const res = await scan();
    assert.equal(res.filter((x) => x.ssid === 'Net').length, 2, 'same name on two bands kept');
    assert.ok(res.filter((x) => x.hidden).every((x) => x.ssid === ''));
    assert.ok(!res.some((x) => x.ssid === '(hidden)'));
  } finally {
    r.restore();
  }
});

const up: ScanResult = {
  ssid: 'Up',
  signal: 3,
  locked: true,
  bssid: '',
  radio: 'radio0',
  bandLabel: '5 GHz',
  encryption: 'psk2'
};
test('C-27/C-28 joinNetwork refuses unsupported/hidden-without-name and foreign pending edits', async () => {
  const r = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface' } },
      firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
      wireless: wl()
    }
  });
  try {
    await assert.rejects(joinNetwork({ ...up, unsupported: 'no' }, 'UplinkPass1!'), /no/);
    await assert.rejects(joinNetwork({ ...up, ssid: '', hidden: true }, 'UplinkPass1!'), /name/i);
  } finally {
    r.restore();
  }
  const r2 = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface' } },
      firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
      wireless: wl()
    },
    changes: pending
  });
  try {
    await assert.rejects(joinNetwork(up, 'UplinkPass1!'), /outside Flux/);
    assert.ok(!has(r2.calls, 'uci.revert'));
  } finally {
    r2.restore();
  }
});

test('C-28 a failing join reverts what it staged', async () => {
  const r = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface' } },
      firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
      wireless: wl()
    }
  });
  r.handlers['uci.apply'] = () => ubusError(6);
  try {
    await assert.rejects(joinNetwork(up, 'UplinkPass1!'));
    assert.ok(has(r.calls, 'uci.revert'));
  } finally {
    r.restore();
  }
});

test('C-26 the Extend Wi-Fi screen verifies the uplink before showing Done', () => {
  const src = readFileSync('src/screens/ExtendWifi.svelte', 'utf8');
  assert.match(src, /waitForUplink/);
});

// C-31
test('C-31 IoT PMF follows the encryption', async () => {
  assert.equal(pmfFor('sae'), '2');
  assert.equal(pmfFor('owe'), '2');
  assert.equal(pmfFor('sae-mixed'), '1');
  assert.equal(pmfFor('psk2'), '0');
  const r = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } },
      dhcp: {},
      firewall: {},
      wireless: { radio0: { '.type': 'wifi-device', band: '2g' } }
    }
  });
  try {
    await createIot({ encryption: 'sae', key: 'Secret123!abc' });
    const ifc = Object.values<Record<string, unknown>>(r.uci.wireless).find((s) => s['.type'] === 'wifi-iface');
    assert.equal(ifc!.ieee80211w, '2');
    await saveIotWifi({
      ifaceId: Object.keys(r.uci.wireless).find((k) => k.startsWith('wifinet'))!,
      ssid: 'I',
      key: 'Secret123!abc',
      encryption: 'sae-mixed',
      disabled: false,
      isolate: true,
      device: 'radio0',
      band: '24',
      bandLabel: '2.4 GHz'
    });
    assert.equal(
      Object.values<Record<string, unknown>>(r.uci.wireless).find((s) => s['.type'] === 'wifi-iface')!.ieee80211w,
      '1'
    );
  } finally {
    r.restore();
  }
});

// C-32
test('C-32 Guest/IoT are classified by network, not by SSID name', async () => {
  assert.equal(isIotWifiIface({ '.type': 'wifi-iface', mode: 'ap', network: 'lan', ssid: 'My IoT' }), false);
  assert.equal(isIotWifiIface({ '.type': 'wifi-iface', mode: 'ap', network: 'iot', ssid: 'x' }), true);
  const r = createMockRouter({
    uci: {
      network: {},
      dhcp: {},
      wireless: {
        radio0: { '.type': 'wifi-device', band: '2g' },
        a: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Guestroom' },
        b: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'guest', ssid: 'Visitors' }
      }
    }
  });
  try {
    const st = await loadGuestState();
    assert.deepEqual(
      st.guests.map((g) => g.ifaceId),
      ['b']
    );
  } finally {
    r.restore();
  }
});

// C-34
test('C-34 a failed read inside the create transaction aborts instead of re-adding sections', async () => {
  const base = {
    network: {
      lan: { '.type': 'interface', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
      guest: { '.type': 'interface' },
      iot: { '.type': 'interface' }
    },
    dhcp: {},
    firewall: {},
    wireless: { radio0: { '.type': 'wifi-device', band: '2g' } }
  };
  for (const fn of [
    () => createGuest(),
    () => createIot(),
    () =>
      addOptional5gIot(
        {
          ifaceId: 'x',
          ssid: 's',
          key: 'k',
          encryption: 'psk2',
          disabled: false,
          isolate: true,
          device: 'radio0',
          band: '24',
          bandLabel: ''
        },
        'radio0'
      )
  ]) {
    const r = createMockRouter({ uci: structuredClone(base) });
    const orig = r.handlers['uci.get'];
    r.handlers['uci.get'] = (p: { config?: string }, ctx) =>
      p?.config === 'firewall' || p?.config === 'wireless'
        ? ubusError(6)
        : orig
          ? orig(p, ctx)
          : { values: (r.uci as Record<string, unknown>)[p.config ?? ''] };
    try {
      await assert.rejects(fn());
      assert.ok(!has(r.calls, 'uci.add'), 'nothing staged after the failed read');
    } finally {
      r.restore();
    }
  }
});

// C-33
test('C-33 Guest screen re-reads after apply and toggle', () => {
  const src = readFileSync('src/screens/GuestNetwork.svelte', 'utf8');
  assert.equal((src.match(/await load\(\)/g) ?? []).length >= 2, true);
  assert.doesNotMatch(src, /originals\[i\] = snap/);
});
