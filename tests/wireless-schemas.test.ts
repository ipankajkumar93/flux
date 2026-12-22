// U-R3b: wireless.ts reads schema-checked replies (uci wireless, iwinfo info/htmodes/hwmodes/txpowerlist/
// freqlist/countrylist). Wrong-typed fields drop out, a non-object uci reply is MALFORMED.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { checkWirelessRadioHealth, loadCountryList, loadWireless, radioIdsOf } from '../src/lib/wireless';
import { UbusError, UBUS_MALFORMED } from '../src/lib/ubus';

const wirelessUci = {
  radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'DE' },
  ap0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', ssid: 'Home', encryption: 'sae', key: 'secret123' }
};
const status = {
  radio0: {
    up: true,
    pending: false,
    config: { band: '5g', channel: 36 },
    interfaces: [{ section: 'ap0', ifname: 'phy0-ap0', config: { mode: 'ap', ssid: 'Home' } }]
  }
};

test('loadWireless: odd iwinfo field types are dropped or converted, valid ones still read', async () => {
  const router = createMockRouter({
    uci: { wireless: wirelessUci },
    handlers: {
      'network.wireless.status': () => status,
      'iwinfo.freqlist': () => ({
        results: [
          { channel: 36, mhz: '5180' },
          { channel: 40, mhz: 5200, restricted: true }
        ]
      }),
      'iwinfo.txpowerlist': () => ({ results: 'none' }),
      'iwinfo.info': () => ({ txpower: '17', hwmodes: ['a', 7, 'ax'], htmodes: ['HE80', 5, 'NOHT'] }),
      'iwinfo.htmodes': () => ({ htmodes: [] }),
      'iwinfo.hwmodes': () => ({ hwmodes: [] })
    }
  });
  try {
    const [r] = await loadWireless();
    assert.ok(r);
    assert.equal(r.band, '5');
    assert.equal(r.ssids[0]?.ifname, 'phy0-ap0');
    assert.deepEqual(r.legalChannels, [{ channel: '36', mhz: 5180 }]);
    assert.deepEqual(r.txpowerOptions, []);
    assert.equal(r.activeTxPower, 17);
    assert.deepEqual(r.supportedHwmodes, ['a', 'ax']);
    assert.deepEqual(r.supportedHtmodes, ['HE80']);
  } finally {
    router.restore();
  }
});

test('loadWireless: a uci reply that is not an object is UbusError MALFORMED, not "no radios"', async () => {
  const router = createMockRouter({
    handlers: { 'uci.get': () => 'garbage', 'network.wireless.status': () => ({}) }
  });
  try {
    await assert.rejects(loadWireless(), (e: unknown) => e instanceof UbusError && e.code === UBUS_MALFORMED);
  } finally {
    router.restore();
  }
});

test('loadCountryList drops entries whose code or name is not a string', async () => {
  const router = createMockRouter({
    handlers: {
      'iwinfo.countrylist': () => ({
        results: [{ iso3166: 'DE', country: 'Germany' }, { iso3166: 5, country: 'Bad' }, { iso3166: 'XX' }]
      })
    }
  });
  try {
    assert.deepEqual(await loadCountryList('radio0'), [{ code: 'DE', name: 'Germany' }]);
  } finally {
    router.restore();
  }
});

test('checkWirelessRadioHealth: channel as a numeric string counts as on air; a bad iwinfo reply counts as down', async () => {
  let reply: unknown = { channel: '36' };
  const router = createMockRouter({
    uci: { wireless: wirelessUci },
    handlers: { 'network.wireless.status': () => status, 'iwinfo.info': () => reply }
  });
  try {
    assert.deepEqual(await checkWirelessRadioHealth(['radio0'], 0), []);
    reply = 'garbage';
    const w = await checkWirelessRadioHealth(['radio0'], 0);
    assert.equal(w.length, 1);
    assert.match(w[0] ?? '', /not broadcasting \(Home\)/);
  } finally {
    router.restore();
  }
});

test('radioIdsOf lists enabled wifi-device sections only', async () => {
  const router = createMockRouter({
    uci: {
      wireless: { ...wirelessUci, radio1: { '.type': 'wifi-device', band: '2g', disabled: '1' } }
    }
  });
  try {
    assert.deepEqual(await radioIdsOf(), ['radio0']);
  } finally {
    router.restore();
  }
});
