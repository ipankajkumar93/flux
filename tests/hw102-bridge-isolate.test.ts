// HW-102: client isolation must set bridge_isolate '1' next to isolate '1' on non-main networks
// (Guest, IoT, segments, accessMapFix, Config Health) so devices cannot reach each other across bands,
// and remove bridge_isolate when isolation is turned off.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { applyMismatchFix, planMismatchFix } from '../src/lib/accessMapFix';
import { auditRouterSnapshot, applyAuditFixes, type RouterRawSnapshot } from '../src/lib/audit';
import { setVerifiedConfirmTiming } from '../src/lib/confirm';
import { createGuest, saveGuest } from '../src/lib/guest';
import { addOptional5gIot, createIot, saveIotWifi } from '../src/lib/iot';
import { buildSegmentWriteOps, type Segment, type UciBundle } from '../src/lib/segmentsModel';
import { createMockRouter } from './helpers/mockRouter';

const baseRadios = {
  radio0: { '.type': 'wifi-device', band: '2g', channel: '6' },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36' }
};

test('HW-102: createGuest sets bridge_isolate next to isolate; saveGuest toggles it off', async () => {
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan' } },
      firewall: { lan: { '.type': 'zone', name: 'lan', network: ['lan'] }, wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
      wireless: { ...baseRadios }
    }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    await createGuest('Guest', 'GuestPass123!', 'psk2');
    const guestIfaces = Object.entries(router.uci.wireless).filter(([, s]) => s['.type'] === 'wifi-iface' && s.network === 'guest');
    assert.equal(guestIfaces.length, 2);
    for (const [, s] of guestIfaces) {
      assert.equal(s.isolate, '1');
      assert.equal(s.bridge_isolate, '1');
    }
    const [id] = guestIfaces[0]!;
    await saveGuest({ ifaceId: id, ssid: 'Guest', key: 'GuestPass123!', encryption: 'psk2', disabled: false, isolate: false, device: 'radio0', band: '24', bandLabel: '2.4 GHz' });
    assert.equal(router.uci.wireless[id]?.isolate, '0');
    assert.equal(router.uci.wireless[id]?.bridge_isolate, undefined);

    await saveGuest({ ifaceId: id, ssid: 'Guest', key: 'GuestPass123!', encryption: 'psk2', disabled: false, isolate: true, device: 'radio0', band: '24', bandLabel: '2.4 GHz' });
    assert.equal(router.uci.wireless[id]?.isolate, '1');
    assert.equal(router.uci.wireless[id]?.bridge_isolate, '1');
  } finally {
    router.restore();
  }
});

test('HW-102: createIot, addOptional5gIot and saveIotWifi manage bridge_isolate', async () => {
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan' } },
      firewall: { lan: { '.type': 'zone', name: 'lan', network: ['lan'] }, wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
      wireless: { ...baseRadios }
    }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    await createIot({ ssid: 'IoT', key: 'IotPass1234!', encryption: 'psk2', enable5g: false });
    const iotIfaces = Object.entries(router.uci.wireless).filter(([, s]) => s['.type'] === 'wifi-iface' && s.network === 'iot');
    assert.equal(iotIfaces.length, 2);
    for (const [, s] of iotIfaces) {
      assert.equal(s.isolate, '1');
      assert.equal(s.bridge_isolate, '1');
    }
    const [id] = iotIfaces[0]!;
    await saveIotWifi({ ifaceId: id, ssid: 'IoT', key: 'IotPass1234!', encryption: 'psk2', disabled: false, isolate: false, device: 'radio0', band: '24', bandLabel: '2.4 GHz' });
    assert.equal(router.uci.wireless[id]?.bridge_isolate, undefined);

    await addOptional5gIot(
      { ifaceId: id, ssid: 'IoT-5', key: 'IotPass1234!', encryption: 'psk2', disabled: false, isolate: true, device: 'radio0', band: '24', bandLabel: '2.4 GHz' },
      'radio1'
    );
    const added = Object.values(router.uci.wireless).find((s) => s.ssid === 'IoT-5');
    assert.equal(added?.isolate, '1');
    assert.equal(added?.bridge_isolate, '1');
  } finally {
    router.restore();
  }
});

test('HW-102: buildSegmentWriteOps sets bridge_isolate when isolated and removes it when turned off', () => {
  const seg: Segment = {
    slug: 'kids',
    name: 'Kids',
    preset: 'kids',
    vlanId: null,
    gatewayIp: '192.168.30.1',
    netmask: '255.255.255.0',
    dhcpEnabled: true,
    dhcpStart: 100,
    dhcpLimit: 150,
    dhcpLeasetime: '12h',
    dhcpDns: '',
    internetAccess: true,
    interSegment: 'none',
    routerAdmin: false,
    wifiIsolate: true,
    ssids: [{ ssid: 'Kids', encryption: 'psk2', key: 'KidsPass123!', radios: ['radio0'], hidden: false, isolate: true, ieee80211w: '0' }],
    ports: {}
  };
  const baseUci: UciBundle = {
    network: { lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } },
    dhcp: {},
    firewall: { lan: { '.type': 'zone', name: 'lan', network: ['lan'] }, wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
    wireless: { ...baseRadios }
  };
  const onOps = buildSegmentWriteOps(seg, baseUci, [], 'br-lan');
  const addWifi = onOps.find((o) => o.op === 'add' && o.config === 'wireless');
  assert.equal(addWifi && 'values' in addWifi ? addWifi.values.bridge_isolate : undefined, '1');

  const secName = addWifi && 'name' in addWifi && addWifi.name ? addWifi.name : 'seg_kids_radio0_1';
  const offOps = buildSegmentWriteOps(
    {
      ...seg,
      wifiIsolate: false,
      ssids: [{ ...seg.ssids[0]!, isolate: false }]
    },
    {
      ...baseUci,
      wireless: { ...baseRadios, [secName]: { '.type': 'wifi-iface', device: 'radio0', network: 'seg_kids', isolate: '1', bridge_isolate: '1' } }
    },
    [],
    'br-lan'
  );
  assert.ok(offOps.some((o) => o.op === 'delete' && o.config === 'wireless' && o.section === secName && o.option === 'bridge_isolate'));
});

test('HW-102: accessMapFix sets bridge_isolate only on non-main networks', async () => {
  const router = createMockRouter({
    uci: {
      wireless: {
        w_guest: { '.type': 'wifi-iface', mode: 'ap', network: 'guest', ssid: 'GuestNet', isolate: '1' },
        w_lan: { '.type': 'wifi-iface', mode: 'ap', network: 'lan', ssid: 'MainNet', isolate: '0' }
      }
    }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    const mg = { zone: 'guest', code: 'no-isolation' as const, severity: 'warn' as const, other: 'GuestNet' };
    await applyMismatchFix(mg, planMismatchFix(mg)!);
    assert.equal(router.uci.wireless.w_guest?.bridge_isolate, '1');

    const ml = { zone: 'lan', code: 'no-isolation' as const, severity: 'warn' as const, other: 'MainNet' };
    await applyMismatchFix(ml, planMismatchFix(ml)!);
    assert.equal(router.uci.wireless.w_lan?.isolate, '1');
    assert.equal(router.uci.wireless.w_lan?.bridge_isolate, undefined);
  } finally {
    router.restore();
  }
});

test('HW-102: Config Health reports missing-bridge-isolate on non-main isolated SSIDs and fixes it', async () => {
  const snap: RouterRawSnapshot = {
    ip: '192.168.1.1',
    name: 'OpenWrt',
    role: 'gateway',
    wireless: {
      ...baseRadios,
      g0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'guest', ssid: 'Guest', isolate: '1' },
      l0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home', isolate: '1' }
    },
    firewall: {},
    dhcp: {},
    network: {},
    uhttpd: {},
    sqm: {}
  };
  const findings = auditRouterSnapshot(snap, { gatewayIp: '192.168.1.1' }).findings.filter(
    (f) => f.ruleId === 'missing-bridge-isolate'
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.meta?.section, 'g0');
  assert.equal(findings[0]?.fixable, true);

  const router = createMockRouter({
    uci: { wireless: structuredClone(snap.wireless!) }
  });
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 1 });
  try {
    const res = await applyAuditFixes(findings, { gatewayIp: '192.168.1.1' });
    assert.equal(res.applied, 1);
    assert.equal(router.uci.wireless.g0?.bridge_isolate, '1');
    assert.equal(router.uci.wireless.l0?.bridge_isolate, undefined);
  } finally {
    router.restore();
  }
});

test('HW-102: the access points only get main networks, so flux.mesh never writes bridge_isolate', () => {
  const mesh = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
  assert.doesNotMatch(mesh, /bridge_isolate/); // it would cut Wi-Fi devices of the main network off from the wired ones
});
