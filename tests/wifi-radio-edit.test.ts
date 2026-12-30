// Country and transmit power in the Unified Wi-Fi forms (user request 2026-12-29): one country for all bands, power per
// band, the same UCI options as the band tabs, only changed values written.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countriesDiffer,
  countryOf,
  newRadioEdit,
  powerOf,
  radioEditDirty,
  radioEditProblem,
  radioEditWarnings,
  stageRadioEdit
} from '../src/lib/wifiRadioEdit';
import { addSharedSsidAcrossRadios, loadWireless, updateSharedSsidAcrossRadios } from '../src/lib/wireless';
import { defaultUbusClient } from '../src/lib/ubus';
import { createMockRouter } from './helpers/mockRouter';

const KEY = 'qv7Rk2mW#z9pLx4';
const wifi = (more: Record<string, Record<string, unknown>> = {}) => ({
  radio0: { '.type': 'wifi-device', band: '2g', channel: '1', country: 'DE', ...more.radio0 },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36', country: 'DE', txpower: '20', ...more.radio1 },
  a0: {
    '.type': 'wifi-iface',
    device: 'radio0',
    mode: 'ap',
    network: 'lan',
    ssid: 'Home',
    encryption: 'psk2',
    key: KEY
  },
  a1: {
    '.type': 'wifi-iface',
    device: 'radio1',
    mode: 'ap',
    network: 'lan',
    ssid: 'Home',
    encryption: 'psk2',
    key: KEY
  }
});
async function withRouter(
  more: Record<string, Record<string, unknown>>,
  fn: (r: ReturnType<typeof createMockRouter>) => Promise<void>
) {
  const router = createMockRouter({ uci: { wireless: wifi(more) } });
  try {
    await fn(router);
  } finally {
    router.restore();
  }
}
const wrote = (r: ReturnType<typeof createMockRouter>) =>
  r.calls.filter((c) => c.object === 'uci' && ['set', 'add', 'delete'].includes(c.method));

test('an untouched form shows the router values, is not dirty and writes nothing', () =>
  withRouter({}, async (router) => {
    const radios = await loadWireless();
    const e = newRadioEdit();
    assert.deepEqual(
      radios.map((r) => [r.id, powerOf(r, e)]),
      [
        ['radio0', ''],
        ['radio1', '20']
      ]
    );
    assert.equal(countryOf(radios, e), 'DE');
    assert.equal(radioEditDirty(radios, e), false);
    await stageRadioEdit(radios, e);
    assert.equal(wrote(router).length, 0);
  }));

test('editing a unified network updates the power that is there; the other band keeps its own', () =>
  withRouter({}, async (router) => {
    const radios = await loadWireless();
    const e = { country: null, txpower: { radio1: '14' } };
    assert.equal(radioEditDirty(radios, e), true);
    await updateSharedSsidAcrossRadios(radios, 'Home', 'Home', 'psk2', KEY, defaultUbusClient, (c) =>
      stageRadioEdit(radios, e, c)
    );
    assert.equal(router.uci.wireless.radio1?.txpower, '14');
    assert.equal(router.uci.wireless.radio0?.txpower, undefined);
    assert.equal(router.uci.wireless.radio0?.country, 'DE');
    const again = await loadWireless();
    assert.deepEqual(
      again.map((r) => powerOf(r, newRadioEdit())),
      ['', '14'],
      'a new form starts from the new value'
    );
  }));

test('back to automatic removes the option; choosing the same value again is no change', () =>
  withRouter({}, async (router) => {
    const radios = await loadWireless();
    assert.equal(radioEditDirty(radios, { country: 'de', txpower: { radio1: '20', radio0: '' } }), false);
    await stageRadioEdit(radios, { country: null, txpower: { radio1: '' } });
    assert.equal(router.uci.wireless.radio1?.txpower, undefined);
  }));

test('creating: the network, both powers and one country go in one change', () =>
  withRouter({}, async (router) => {
    const radios = await loadWireless();
    const e = { country: 'US', txpower: { radio0: '10', radio1: '17' } };
    await addSharedSsidAcrossRadios(radios, 'Everywhere', 'psk2', KEY, defaultUbusClient, (c) =>
      stageRadioEdit(radios, e, c)
    );
    const w = router.uci.wireless;
    assert.deepEqual(
      [w.radio0?.country, w.radio1?.country, w.radio0?.txpower, w.radio1?.txpower],
      ['US', 'US', '10', '17']
    );
    assert.equal(Object.values(w).filter((s) => s.ssid === 'Everywhere').length, 2);
    assert.equal(
      router.calls.filter((c) => c.object === 'uci' && c.method === 'apply').length,
      1,
      'one apply, one rollback'
    );
  }));

test('bands with different countries: said, and saving gives all of them one', () =>
  withRouter({ radio0: { country: '' }, radio1: { country: 'FR' } }, async (router) => {
    const radios = await loadWireless();
    assert.equal(countriesDiffer(radios), true);
    assert.equal(countryOf(radios, newRadioEdit()), 'FR');
    await stageRadioEdit(radios, newRadioEdit());
    assert.deepEqual([router.uci.wireless.radio0?.country, router.uci.wireless.radio1?.country], ['FR', 'FR']);
  }));

test('a value changed meanwhile in LuCI is not overwritten unless it was changed here too', () =>
  withRouter({}, async (router) => {
    const radios = await loadWireless();
    router.uci.wireless.radio1!.txpower = '8';
    await stageRadioEdit(radios, { country: null, txpower: { radio0: '12' } });
    assert.deepEqual([router.uci.wireless.radio0?.txpower, router.uci.wireless.radio1?.txpower], ['12', '8']);
  }));

test('bad values are named with their band and never reach the router', () =>
  withRouter({}, async (router) => {
    const radios = await loadWireless();
    for (const bad of ['99', '-1', '1.5', '10; reboot']) {
      const e = { country: null, txpower: { radio1: bad } };
      assert.match(radioEditProblem(radios, e), /^5 GHz: /, bad);
      await assert.rejects(stageRadioEdit(radios, e));
    }
    await assert.rejects(stageRadioEdit(radios, { country: "D'", txpower: {} }));
    assert.equal(wrote(router).length, 0);
  }));

test('a new country warns about fixed channels it may forbid', () =>
  withRouter({}, async () => {
    const radios = await loadWireless();
    assert.deepEqual(radioEditWarnings(radios, newRadioEdit()), []);
    const w = radioEditWarnings(radios, { country: 'JP', txpower: {} });
    assert.equal(w.length, 1, 'channel 1 is allowed everywhere');
    assert.match(w[0]!, /5 GHz is set to channel 36.*JP/);
  }));
