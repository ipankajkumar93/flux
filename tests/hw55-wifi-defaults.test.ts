// HIL HW-55: saving an SSID never adds default-valued on/off options (hidden/isolate/disabled '0'):
// on = '1', turned off = option removed, already off = untouched (a LuCI-set '0' stays as it is).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { readFileSync } from 'node:fs';
import { addSharedSsidAcrossRadios, addSsidToRadio, loadWireless, saveWireless } from '../src/lib/wireless';
import { createGuest } from '../src/lib/guest';
import { createIot } from '../src/lib/iot';

const wl = (home: Record<string, string> = {}) => ({
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'IN' },
  home: {
    '.type': 'wifi-iface',
    device: 'radio1',
    mode: 'ap',
    network: 'lan',
    ssid: 'Home',
    encryption: 'psk2',
    key: 'Secret123!abc',
    ...home
  }
});
const radio1 = async () => (await loadWireless()).find((x) => x.id === 'radio1')!;

test('HW-55: a radio change on an SSID without hidden/isolate/disabled adds none of them', async () => {
  const r = createMockRouter({ uci: { wireless: wl() } });
  try {
    const radio = await radio1();
    await saveWireless({ ...radio, channel: '149' }, radio);
    for (const k of ['hidden', 'isolate', 'disabled'])
      assert.equal(r.uci.wireless.home[k], undefined, `no ${k} written`);
    assert.equal(r.uci.wireless.radio1.channel, '149');
  } finally {
    r.restore();
  }
});

test('HW-55: turned on writes 1; turned off again removes the option (section back as it was)', async () => {
  const r = createMockRouter({ uci: { wireless: wl() } });
  try {
    const before = JSON.stringify(r.uci.wireless.home);
    let radio = await radio1();
    await saveWireless({ ...radio, ssids: radio.ssids.map((s) => ({ ...s, hidden: true, isolate: true })) }, radio);
    assert.equal(r.uci.wireless.home.hidden, '1');
    assert.equal(r.uci.wireless.home.isolate, '1');
    radio = await radio1();
    await saveWireless({ ...radio, ssids: radio.ssids.map((s) => ({ ...s, hidden: false, isolate: false })) }, radio);
    assert.equal(r.uci.wireless.home.hidden, undefined);
    assert.equal(r.uci.wireless.home.isolate, undefined);
    assert.equal(JSON.stringify(r.uci.wireless.home), before);
  } finally {
    r.restore();
  }
});

test('HW-55: an explicit 0 set elsewhere (LuCI) is left alone when the user does not change it', async () => {
  const r = createMockRouter({ uci: { wireless: wl({ hidden: '0', isolate: '0' }) } });
  try {
    const radio = await radio1();
    await saveWireless({ ...radio, ssids: radio.ssids.map((s) => ({ ...s, ssid: 'Home2' })) }, radio);
    assert.equal(r.uci.wireless.home.ssid, 'Home2');
    assert.equal(r.uci.wireless.home.hidden, '0');
    assert.equal(r.uci.wireless.home.isolate, '0');
  } finally {
    r.restore();
  }
});

// U-HW55b: creating a wifi-iface writes only non-default flags (HIL R2: Add SSID wrote disabled='0', isolate='0').
const FLAGS = ['disabled', 'hidden', 'isolate'] as const;
const created = (r: ReturnType<typeof createMockRouter>, before: string[]) =>
  Object.entries(r.uci.wireless)
    .filter(([k, s]) => !before.includes(k) && (s as Record<string, unknown>)['.type'] === 'wifi-iface')
    .map(([, s]) => s as Record<string, unknown>);
const twoRadios = () => ({
  radio0: { '.type': 'wifi-device', band: '2g', channel: '6', htmode: 'HE20', country: 'IN' },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'IN' }
});
const routerCfg = () => ({
  network: { lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } },
  dhcp: {},
  firewall: {},
  wireless: twoRadios()
});

test('HW-55b: Add SSID (one band) creates no default-valued flags; isolate only when asked', async () => {
  const r = createMockRouter({ uci: { wireless: twoRadios() } });
  try {
    await addSsidToRadio('radio0', 'Extra', 'psk2', 'Secret123!abc', false, 'lan', '24');
    const [plain] = created(r, ['radio0', 'radio1']);
    for (const k of FLAGS) assert.equal(plain?.[k], undefined, `no ${k}`);
    const before = Object.keys(r.uci.wireless);
    await addSsidToRadio('radio0', 'Iso', 'psk2', 'Secret123!abc', true, 'lan', '24');
    const [iso] = created(r, before);
    assert.equal(iso?.isolate, '1');
    assert.equal(iso?.disabled, undefined);
    assert.equal(iso?.hidden, undefined);
  } finally {
    r.restore();
  }
});

test('HW-55b: Add SSID on all bands creates no default-valued flags', async () => {
  const r = createMockRouter({ uci: { wireless: twoRadios() } });
  try {
    await addSharedSsidAcrossRadios(await loadWireless(), 'Everywhere', 'psk2', 'Secret123!abc');
    const made = created(r, ['radio0', 'radio1']);
    assert.ok(made.length >= 2);
    for (const s of made) for (const k of FLAGS) assert.equal(s[k], undefined, `no ${k}`);
  } finally {
    r.restore();
  }
});

test('HW-55b: Guest and IoT keep their meaningful isolate=1 (and the IoT 5 GHz off) but no 0 flags', async () => {
  const g = createMockRouter({ uci: routerCfg() });
  try {
    await createGuest('Guests', 'Secret123!abc', 'psk2');
    const made = created(g, ['radio0', 'radio1']);
    assert.ok(made.length >= 1);
    for (const s of made) {
      assert.equal(s.isolate, '1');
      assert.equal(s.disabled, undefined);
      assert.equal(s.hidden, undefined);
    }
  } finally {
    g.restore();
  }
  const i = createMockRouter({ uci: routerCfg() });
  try {
    await createIot({ encryption: 'psk2', key: 'Secret123!abc' });
    const made = created(i, ['radio0', 'radio1']);
    const on = made.find((s) => s.device === 'radio0');
    const off = made.find((s) => s.device === 'radio1');
    assert.equal(on?.isolate, '1');
    assert.equal(on?.disabled, undefined, '2.4 GHz is on without disabled=0');
    assert.equal(off?.disabled, '1', '5 GHz stays optional (off)');
    for (const s of made) assert.equal(s.hidden, undefined);
  } finally {
    i.restore();
  }
});

test('HW-55b: segments and station uplinks create without the 0 flags (edits still write them)', () => {
  const seg = readFileSync('src/lib/segmentsModel.ts', 'utf8');
  assert.match(
    seg,
    /!\(\(k === 'hidden' \|\| k === 'isolate'\) && v === '0'\)[\s\S]*op: 'add', config: 'wireless', type: 'wifi-iface', name: wName, values: addVals/
  );
  for (const f of ['src/lib/apMode.ts', 'src/lib/repeater.ts']) {
    const src = readFileSync(f, 'utf8');
    assert.match(
      src,
      /const \{ disabled: _on, \.\.\.newSta \} = (staCfg|cfg);\n\s*await (?:client\.)?uciAdd\('wireless', 'wifi-iface', [^,]+, newSta\);/,
      f
    );
  }
});

test('HW-55c: the mesh Wi-Fi apply on an AP writes no default-valued disabled/hidden/isolate', () => {
  const src = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
  assert.doesNotMatch(src, /c\.set\("wireless", (targetSec|k), "disabled", "0"\)/);
  assert.doesNotMatch(src, /"(hidden|isolate)", spec\.(hidden|isolate) \? "1" : "0"/);
  assert.match(src, /if \(spec\.hidden\) c\.set\("wireless", targetSec, "hidden", "1"\); else c\.delete\("wireless", targetSec, "hidden"\);/);
  assert.match(src, /if \(spec\.isolate\) c\.set\("wireless", targetSec, "isolate", "1"\); else c\.delete\("wireless", targetSec, "isolate"\);/);
});
