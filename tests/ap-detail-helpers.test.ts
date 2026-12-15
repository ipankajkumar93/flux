// U-R5a: logic taken out of components/ApDetailPage.svelte into src/lib (beacon detail tabs and Wi-Fi panels).
import test from 'node:test';
import assert from 'node:assert/strict';
import { radioDirty, radioSsidsProblem, ssidProblem, ssidsOnEveryRadio } from '../src/lib/apWifi';
import { AP_TAB_LUCI, MONITORED_ONLY_TABS, tabForMode, type DetailTab } from '../src/lib/apDetailTabs';
import { errorText } from '../src/lib/errors';
import type { WifiRadio, WifiSsid } from '../src/lib/wireless';

function ssid(name: string, over: Partial<WifiSsid> = {}): WifiSsid {
  return {
    ifaceId: `if_${name}`,
    mode: 'ap',
    network: 'lan',
    ssid: name,
    encryption: 'psk2',
    key: 'correct-horse-battery',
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

function radio(id: string, band: WifiRadio['band'], ssids: WifiSsid[]): WifiRadio {
  return {
    id,
    band,
    bandLabel: band,
    disabled: false,
    channel: 'auto',
    htmode: 'HE20',
    country: 'DE',
    txpower: '',
    legalChannels: [],
    supportedHwmodes: [],
    supportedHtmodes: [],
    txpowerOptions: [],
    activeTxPower: null,
    ssids,
    uplinks: [],
    ifaceId: ssids[0]?.ifaceId ?? '',
    ssid: ssids[0]?.ssid ?? '',
    encryption: ssids[0]?.encryption ?? 'none',
    key: ssids[0]?.key ?? '',
    hidden: false,
    roaming: false,
    wmm: true,
    isolate: false
  };
}

test('ssidProblem: names the network kind, then defers to the key rules', () => {
  assert.equal(ssidProblem('', 'psk2', 'correct-horse-battery', '24'), 'SSID must be 1–32 bytes');
  assert.equal(
    ssidProblem('x'.repeat(33), 'psk2', 'correct-horse-battery', '24', 'IoT SSID'),
    'IoT SSID must be 1–32 bytes'
  );
  assert.equal(ssidProblem('Home', 'psk2', 'correct-horse-battery', '24'), '');
  assert.match(ssidProblem('Home', 'psk2', 'short', '24'), /\S/);
  assert.match(ssidProblem('Home', 'psk2', 'correct-horse-battery', '6'), /6 GHz/);
});

test('radioSsidsProblem: the first bad SSID on the radio, or empty when all are fine', () => {
  assert.equal(radioSsidsProblem(radio('radio0', '24', [ssid('A'), ssid('B')])), '');
  assert.equal(radioSsidsProblem(radio('radio0', '24', [ssid('A'), ssid('')])), 'SSID must be 1–32 bytes');
});

test('radioDirty: only true when a loaded copy exists and differs', () => {
  const r = radio('radio0', '5', [ssid('A')]);
  const orig = JSON.stringify(r);
  assert.equal(radioDirty(r, orig), false);
  assert.equal(radioDirty(r, undefined), false);
  r.channel = '36';
  assert.equal(radioDirty(r, orig), true);
});

test('ssidsOnEveryRadio: names on every radio, once each, in first-radio order', () => {
  const r24 = radio('radio0', '24', [ssid('Home'), ssid('Guest'), ssid('Home', { ifaceId: 'dup' }), ssid('')]);
  const r5 = radio('radio1', '5', [ssid('Guest'), ssid('Home'), ssid('Only5')]);
  assert.deepEqual(
    ssidsOnEveryRadio([r24, r5]).map((s) => s.ssid),
    ['Home', 'Guest']
  );
  assert.deepEqual(ssidsOnEveryRadio([r24]), []);
  assert.deepEqual(ssidsOnEveryRadio([]), []);
});

test('tabForMode: Monitored-only tabs fall back to Overview on an Adopted AP', () => {
  for (const tab of MONITORED_ONLY_TABS) {
    assert.equal(tabForMode(tab, false), 'overview');
    assert.equal(tabForMode(tab, true), tab);
  }
  for (const tab of ['overview', 'clients', 'wifi', 'software', 'admin', 'diag'] as DetailTab[]) {
    assert.equal(tabForMode(tab, false), tab);
  }
});

test('every tab has a LuCI location', () => {
  for (const tab of Object.keys(AP_TAB_LUCI) as DetailTab[]) assert.ok(AP_TAB_LUCI[tab].length > 0, tab);
});

test('errorText: message of an Error or message-bearing object, else the fallback', () => {
  assert.equal(errorText(new Error('boom'), 'fallback'), 'boom');
  assert.equal(errorText({ message: 'from ubus' }, 'fallback'), 'from ubus');
  assert.equal(errorText(new Error(''), 'fallback'), 'fallback');
  assert.equal(errorText('text', 'fallback'), 'fallback');
  assert.equal(errorText(null, 'fallback'), 'fallback');
  assert.equal(errorText({ message: 42 }, 'fallback'), 'fallback');
});
