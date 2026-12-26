import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readSource } from './helpers/source';
import { createMockRouter, ubusError, type MockUciSection } from './helpers/mockRouter';
import { getAssociatedCountsByIfname } from '../src/lib/mgmtGuard';
import {
  loadWireless, saveWireless, setRadioChannel, addSsidToRadio, deleteSsid,
  syncPrimarySsidAcrossRadios, addSharedSsidAcrossRadios, updateSharedSsidAcrossRadios,
  deleteSharedSsidAcrossRadios, checkWirelessRadioHealth,
  parseTxpowerList, txpowerRangeHint, bandEncOptions, channelOptions, channelOptionLabel,
  wifiModeFromHtmode, supportedWifiModes, widthOptionsForMode, switchWifiMode,
  keyProblem, pwStrength, ssidProblem
} from '../src/lib/wireless';
import { defaultUbusClient } from '../src/lib/ubus';
import { loadGuests, loadGuestState, renumberGuestSubnet, saveGuest, setAllGuestsEnabled, createGuest } from '../src/lib/guest';
import { loadIot } from '../src/lib/iot';
import { scan, joinNetwork } from '../src/lib/repeater';
import { loadApState, applyWiredAp, applyWirelessWds, applyRouterMode, finalizeApServices, defaultRouterRestoreIp } from '../src/lib/apMode';
import {
  toSlug, collectOwnedSections, suggestFreeVlan, suggestFreeSubnet,
  validateSegment, extractSegmentsFromUci, buildSegmentWriteOps, buildSegmentDeleteOps,
  type Segment,
  type UciBundle
} from '../src/lib/segmentsModel';
import {
  detectSwitchInventory, buildEnableVlanModeOps, buildDisableVlanModeOps, buildSegmentVlanAndPortOps
} from '../src/lib/vlanAdapters';
import { loadSegmentsSnapshot } from '../src/lib/segments';

test('wireless pure helpers handle 2.4/5/6 GHz bands, channels, txpower sentinels, HT/VHT/HE/EHT modes, and passwords', () => {
  const tx = parseTxpowerList([
    { dbm: 255, mw: 99999, active: false },
    { dbm: 20, mw: 100, active: true },
    { dbm: 10, mw: 10, active: false }
  ]);
  assert.deepEqual(tx, [{ dbm: 10, mw: 10, active: false }, { dbm: 20, mw: 100, active: true }]);
  assert.match(txpowerRangeHint({ txpowerOptions: tx, activeTxPower: 20 }), /10–20 dBm/);

  assert.deepEqual(bandEncOptions('6').map((o) => o.v), ['sae', 'owe']);
  assert.match(keyProblem('psk2', 'ValidPass12!', '6') || '', /6 GHz requires/);
  assert.match(keyProblem('sae-mixed', 'Short1A!', '5') || '', /at least 12 characters/);
  assert.equal(pwStrength('ValidPass123!').label, 'Strong');
  assert.equal(pwStrength('Bad$Pass`1').label, 'Invalid char');

  const chs = channelOptions('5', '36', [{ channel: '36', mhz: 5180 }, { channel: '149', mhz: 5745 }]);
  assert.equal(channelOptionLabel(chs[0]), 'auto');
  assert.equal(channelOptionLabel(chs[1]), '36 (5180 MHz)');

  assert.equal(wifiModeFromHtmode('EHT320'), 'BE');
  assert.equal(wifiModeFromHtmode('HE80'), 'AX');
  assert.equal(wifiModeFromHtmode('VHT80'), 'AC');
  assert.equal(wifiModeFromHtmode('HT40'), 'N');
  assert.equal(wifiModeFromHtmode('NOHT'), 'Legacy');

  assert.deepEqual(supportedWifiModes(['b', 'g', 'n', 'ax'], ['HT20', 'HE40'], '24'), ['Legacy', 'N', 'AX']);
  assert.equal(widthOptionsForMode('AX', '5', ['HE20', 'HE40', 'HE80'], 'HE80').some((w) => w.value === 'HE80'), true);
  assert.equal(switchWifiMode('HE80', 'AC', '5', ['VHT20', 'VHT40', 'VHT80']), 'VHT80');
  assert.equal(switchWifiMode('HE80', 'Legacy', '24', []), 'NOHT');
});

test('wireless.ts loads radios, validates and saves SSIDs/shared SSIDs, and reverts on failure', async () => {
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'US' },
        default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home-5G', encryption: 'sae-mixed', key: 'ValidPass12!', wmm: '1' },
        radio1: { '.type': 'wifi-device', band: '2g', channel: '6', htmode: 'HE20', country: 'US' },
        default_radio1: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home-2G', encryption: 'sae-mixed', key: 'ValidPass12!', wmm: '1' }
      }
    },
    handlers: {
      'network.wireless.status': () => ({
        radio0: { config: { band: '5g', channel: 36 }, interfaces: [{ section: 'default_radio0', ifname: 'phy0-ap0' }] },
        radio1: { config: { band: '2g', channel: 6 }, interfaces: [{ section: 'default_radio1', ifname: 'phy1-ap0' }] }
      }),
      'iwinfo.freqlist': (p) => p.device === 'phy0-ap0'
        ? { results: [{ channel: 36, mhz: 5180 }, { channel: 52, mhz: 5260, restricted: true }] }
        : { results: [{ channel: 1, mhz: 2412 }, { channel: 6, mhz: 2437 }] },
      'iwinfo.txpowerlist': () => ({ results: [{ dbm: 10, mw: 10 }, { dbm: 20, mw: 100, active: true }] }),
      'iwinfo.info': () => ({ txpower: 20, hwmodes: ['a', 'n', 'ac', 'ax'], htmodes: ['HE20', 'HE40', 'HE80'] }),
      'iwinfo.htmodes': () => ({ htmodes: ['HE20', 'HE40', 'HE80'] }),
      'iwinfo.hwmodes': () => ({ hwmodes: ['a', 'n', 'ac', 'ax'] })
    }
  });

  try {
    const radios = await loadWireless();
    assert.equal(radios.length, 2);
    assert.equal(radios[0].band, '24');
    assert.equal(radios[1].band, '5');
    assert.deepEqual(radios[1].legalChannels, [{ channel: '36', mhz: 5180 }]);

    // Bad txpower rejected before staging
    await assert.rejects(() => saveWireless({ ...radios[1], txpower: '28' }, radios[1]), /0 to 20 dBm/);
    assert.match(ssidProblem({ ...radios[1].ssids[0], macfilter: 'allow', maclist: [] }, '5'), /Add at least one MAC/);

    await saveWireless({
      ...radios[1],
      channel: '36',
      ssids: [{ ...radios[1].ssids[0], encryption: 'none', roaming: true }]
    }, radios[1]);
    assert.equal(router.uci.wireless.default_radio0.key, undefined);
    assert.equal(router.uci.wireless.default_radio0.ieee80211r, '1');

    await addSsidToRadio('radio0', 'Extra-5G', 'sae-mixed', 'ValidPass12!', true, 'lan', '5');
    assert.ok(router.uci.wireless.wifinet0);
    assert.equal(router.uci.wireless.wifinet0.ieee80211r, '1');
    assert.equal(router.uci.wireless.wifinet0.ft_over_ds, '0');

    const updated = await loadWireless();
    await addSharedSsidAcrossRadios(updated, 'SharedWiFi', 'sae-mixed', 'ValidPass12!');
    const afterAdd = await loadWireless();
    assert.equal(afterAdd.every((r) => r.ssids.some((s) => s.ssid === 'SharedWiFi' && s.roaming)), true);

    await addSsidToRadio('radio0', 'OpenLobby', 'none', '', false, 'lan', '5');
    const openSec = Object.values(router.uci.wireless ?? {}).find((s) => s?.ssid === 'OpenLobby');
    assert.equal(openSec!.ieee80211r, undefined, 'off = option removed (HW-55 rule), never written as 0');

    await updateSharedSsidAcrossRadios(afterAdd, 'SharedWiFi', 'SharedWiFi2', 'sae-mixed', 'ValidPass123!');
    await deleteSharedSsidAcrossRadios(await loadWireless(), 'SharedWiFi2');
    assert.equal((await loadWireless()).some((r) => r.ssids.some((s) => s.ssid === 'SharedWiFi2')), false);

    await deleteSsid('wifinet0');
    assert.equal(router.uci.wireless.wifinet0, undefined);
  } finally {
    router.restore();
  }
});

test('guest.ts provisions isolated guest stack on 2.4/5 GHz radios (skipping 6 GHz) and toggles guests', async () => {
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface' } },
      dhcp: { lan: { '.type': 'dhcp' } },
      firewall: { lan: { '.type': 'zone', name: 'lan' } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '2g', channel: '6' },
        radio1: { '.type': 'wifi-device', band: '5g', channel: '36' },
        radio2: { '.type': 'wifi-device', band: '6g', channel: '5' }
      }
    }
  });
  try {
    await createGuest('Home-Guest', 'GuestPass1!', 'sae-mixed');
    assert.equal(router.uci.network.guest.ipaddr, '192.168.3.1');
    assert.equal(router.uci.dhcp.guest.interface, 'guest');
    assert.equal(router.uci.firewall.guest.input, 'REJECT');

    const guests = await loadGuests();
    assert.equal(guests.length, 2); // 2.4 & 5 GHz only, skips 6 GHz
    assert.equal(guests.every((g) => g.isolate), true);

    await setAllGuestsEnabled(guests, false);
    assert.equal((await loadGuests()).every((g) => g.disabled), true);

    await saveGuest({ ...guests[0], ssid: 'Visitors', encryption: 'none', disabled: false });
    assert.equal(router.uci.wireless[guests[0].ifaceId].ssid, 'Visitors');
  } finally {
    router.restore();
  }
});

test('repeater.ts scans across radios, maps encryption, and joins upstream network on wwan', async () => {
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface' } },
      firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '36' },
        radio1: { '.type': 'wifi-device', band: '2g', channel: '6' }
      }
    },
    handlers: {
      'iwinfo.scan': (p) => ({
        results: p.device === 'radio0'
          ? [{ ssid: 'Upstream', bssid: '11:22:33:44:55:66', signal: -52, encryption: { enabled: true, authentication: ['sae', 'psk'] } }]
          : [{ ssid: 'Upstream', bssid: '11:22:33:44:55:67', signal: -74, encryption: { enabled: true, authentication: ['psk'] } }]
      })
    }
  });
  try {
    const res = await scan();
    // C-27: one result per SSID and radio, strongest first (the radio decides which band you join on).
    assert.equal(res.length, 2);
    assert.equal(res[0].radio, 'radio0');
    assert.equal(res[0].encryption, 'sae-mixed');

    await joinNetwork(res[0], 'UplinkPass1!');
    assert.equal(router.uci.network.wwan.proto, 'dhcp');
    assert.ok(router.uci.firewall.wan.network!.includes('wwan'));
    assert.ok(Object.values(router.uci.wireless ?? {}).some((s) => s.mode === 'sta' && s.network === 'wwan'));
  } finally {
    router.restore();
  }
});

test('apMode.ts detects router/wired_ap/WDS modes and transitions safely with 90s rollback', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        cfg_br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] },
        lan: { '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
        wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' },
        wan6: { '.type': 'interface', proto: 'dhcpv6' }
      },
      dhcp: { lan: { '.type': 'dhcp', ignore: '0' } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g' },
        default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', ssid: 'Main', encryption: 'sae-mixed', key: 'ValidPass1!' }
      }
    },
    handlers: {
      'rc.list': () => ({ firewall: { enabled: true }, odhcpd: { enabled: true } }),
      'network.interface.dump': () => ({ interface: [{ interface: 'lan', 'ipv4-address': [{ address: '192.168.1.1' }] }] })
    }
  });
  try {
    const st1 = await loadApState();
    assert.equal(st1.currentMode, 'router');
    assert.equal(st1.canBridgeWanPort, true);

    await applyWiredAp({
      state: st1, lanProto: 'static', lanIp: '192.168.1.2', lanNetmask: '255.255.255.0',
      lanGateway: '192.168.1.1', lanDns: '192.168.1.1', includeWanPort: true,
      disableServices: true, syncWifi: true, wifiSsid: 'Main', wifiEncryption: 'sae-mixed',
      wifiKey: 'ValidPass12!', fastRoaming: true
    });
    assert.equal(router.uci.network.wan.disabled, '1');
    assert.ok(router.uci.network.cfg_br.ports!.includes('eth1'));
    assert.equal(router.uci.dhcp.lan.ignore, '1');
    // Firewall & odhcpd MUST NOT be stopped/disabled before rollback confirmation!
    assert.equal(
      router.calls.some((c) => c.object === 'rc' && c.method === 'init' && (c.params.name === 'firewall' || c.params.name === 'odhcpd') && (c.params.action === 'stop' || c.params.action === 'disable')),
      false
    );
    await finalizeApServices(true);
    assert.equal(router.calls.some((c) => c.object === 'rc' && c.method === 'init' && c.params.name === 'firewall' && c.params.action === 'disable'), true);
    assert.equal(router.calls.some((c) => c.object === 'rc' && c.method === 'init' && c.params.name === 'odhcpd' && c.params.action === 'disable'), true);

    const apSrc = readSource('src/screens/AccessPoint.svelte');
    const shellSrc = readFileSync('src/components/Shell.svelte', 'utf8');
    assert.ok(apSrc.includes('finalizeApServices') && apSrc.includes('ap_svc'));
    assert.ok(shellSrc.includes('ap_svc'));

    const st2 = await loadApState();
    assert.equal(st2.currentMode, 'wired_ap');
    assert.equal(st2.wanInLanBridge, true);
    assert.equal(defaultRouterRestoreIp(st2), '192.168.1.2');
    assert.equal(defaultRouterRestoreIp({ lanIp: '', lanGateway: '192.168.1.1' }), '192.168.1.1');

    await applyWirelessWds({
      state: st2,
      uplink: { ssid: 'RootAP', signal: 4, locked: true, bssid: 'AA:BB:CC:DD:EE:FF', radio: 'radio0', bandLabel: '5 GHz', encryption: 'sae-mixed' },
      uplinkKey: 'ValidPass1!',
      lanProto: 'dhcp', lanIp: '', lanNetmask: '255.255.255.0', lanGateway: '', lanDns: '', disableServices: false
    });
    const st3 = await loadApState();
    assert.equal(st3.currentMode, 'wireless_wds');

    await applyRouterMode(st3, '192.168.1.1', '255.255.255.0');
    const st4 = await loadApState();
    assert.equal(st4.currentMode, 'router');
    assert.equal(st4.wanInLanBridge, false);

    // Unused/disconnected wwan sta iface when wired WAN is up must not falsely show Wireless AP mode
    router.uci.wireless.radio1 = { '.type': 'wifi-device', band: '2g', disabled: '1' };
    router.uci.wireless.stale_sta = { '.type': 'wifi-iface', device: 'radio1', mode: 'sta', network: 'wwan', ssid: 'Old' };
    router.handlers['network.interface.dump'] = () => ({
      interface: [
        { interface: 'wan', up: true, 'ipv4-address': [{ address: '203.0.113.47' }] },
        { interface: 'lan', up: true, 'ipv4-address': [{ address: '192.168.1.1' }] }
      ]
    });
    assert.equal((await loadApState()).currentMode, 'router');
  } finally {
    router.restore();
  }
});

test('segmentsModel, vlanAdapters, and segments snapshot cover DSA, swconfig, single-NIC, PVID, and GbE port speeds', async () => {
  assert.equal(toSlug('Guest Wi-Fi #1!'), 'guest_wi_fi');
  assert.equal(suggestFreeVlan([10, 20], 10), 30);

  const dsaUci = {
    network: {
      cfg_br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3'] },
      lan: { '.type': 'interface', device: 'br-lan.1', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
      lan_vlan_1: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: ['lan1:u*', 'lan2:u*', 'lan3:u*'] }
    },
    dhcp: { lan: { '.type': 'dhcp' } },
    wireless: { radio0: { '.type': 'wifi-device', band: '5g' } },
    firewall: { lan: { '.type': 'zone', name: 'lan' } }
  };

  const invDsa = detectSwitchInventory({}, dsaUci.network);
  assert.equal(invDsa.model, 'dsa');
  assert.equal(invDsa.needsVlanMigration, false);
  assert.equal(invDsa.mgmtVlanId, 1);

  const flatInv = detectSwitchInventory({}, {
    cfg_br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] },
    lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1' }
  });
  assert.equal(flatInv.needsVlanMigration, true);
  assert.equal(buildEnableVlanModeOps(flatInv).length, 2);
  assert.equal(buildDisableVlanModeOps(invDsa).length, 2);

  // swconfig detection + single-NIC detection
  const invSw = detectSwitchInventory(
    { switch: { switch0: { ports: [{ num: 0, device: 'eth0' }, { num: 1, role: 'lan' }, { num: 2, role: 'lan' }] } } },
    { lan: { '.type': 'interface', ifname: 'eth0.1' }, v1: { '.type': 'switch_vlan', device: 'switch0', vlan: '1', ports: '0t 1 2' } }
  );
  assert.equal(invSw.model, 'swconfig');
  assert.deepEqual(invSw.lanPorts, ['1', '2']);
  assert.equal(detectSwitchInventory({}, { lan: { '.type': 'interface', device: 'eth0' } }).model, 'none');

  assert.equal(suggestFreeSubnet(dsaUci as unknown as UciBundle, 20), '192.168.21.1');

  const seg: Segment = {
    slug: 'iot', name: 'IoT', preset: 'iot', vlanId: 20, gatewayIp: '192.168.20.1', netmask: '255.255.255.0',
    dhcpEnabled: true, dhcpStart: 100, dhcpLimit: 100, dhcpLeasetime: '12h', dhcpDns: '1.1.1.3',
    internetAccess: true, interSegment: 'lan_to_seg', routerAdmin: false, wifiIsolate: true,
    ssids: [{ ssid: 'Home-IoT', encryption: 'psk2', key: 'ValidPass12!', radios: ['radio0'], hidden: false, isolate: true, ieee80211w: '1' }],
    ports: { lan3: 'untagged' }
  };

  const val = validateSegment(seg, {
    uci: dsaUci, vlanRows: invDsa.vlanRows,
    radios: [{ id: 'radio0', bandLabel: '5 GHz', band: '5', maxSsids: 4, existingOtherSsids: 1 }],
    hasSwitchVlan: true, mgmtVlanId: 1, mgmtIfaceName: 'lan', mgmtUntaggedPorts: ['lan1', 'lan2', 'lan3'],
    isEdit: false, existingSegments: []
  });
  assert.equal(val.errors.length, 0);
  assert.equal(val.warnings.length, 1);

  // Moving last mgmt port must fail validation
  const badLastMgmt = validateSegment({ ...seg, ports: { lan1: 'untagged' } }, {
    uci: dsaUci, vlanRows: invDsa.vlanRows, radios: [{ id: 'radio0', bandLabel: '5 GHz', band: '5', maxSsids: 4, existingOtherSsids: 0 }],
    hasSwitchVlan: true, mgmtVlanId: 1, mgmtIfaceName: 'lan', mgmtUntaggedPorts: ['lan1'],
    isEdit: false, existingSegments: []
  });
  assert.match(badLastMgmt.errors[0], /last untagged port/);

  // Write + extract + delete round-trip
  const vlanOps = buildSegmentVlanAndPortOps(seg.slug, seg.vlanId, seg.ports, invDsa);
  const writeOps = buildSegmentWriteOps(seg, dsaUci, vlanOps, 'br-lan');
  assert.ok(writeOps.some((o) => o.config === 'network' && o.name === 'seg_iot'));
  assert.ok(writeOps.some((o) => o.config === 'firewall' && o.name === 'seg_iot_lan'));

  const appliedUci: UciBundle & Record<string, Record<string, MockUciSection>> = structuredClone(dsaUci);
  appliedUci.network.seg_iot = { '.type': 'interface', device: 'br-lan.20', ipaddr: '192.168.20.1', netmask: '255.255.255.0' };
  appliedUci.network.seg_iot_vlan = { '.type': 'bridge-vlan', device: 'br-lan', vlan: '20', ports: ['lan3:u*'] };
  appliedUci.dhcp.seg_iot = { '.type': 'dhcp', interface: 'seg_iot', start: '100', limit: '100', leasetime: '12h', dhcp_option: ['6,1.1.1.3'] };
  appliedUci.wireless.seg_iot_radio0_1 = { '.type': 'wifi-iface', device: 'radio0', network: 'seg_iot', ssid: 'Home-IoT', encryption: 'psk2', key: 'ValidPass1!', isolate: '1' };
  appliedUci.firewall.seg_iot = { '.type': 'zone', name: 'IoT', network: ['seg_iot'] };
  appliedUci.firewall.seg_iot_wan = { '.type': 'forwarding', src: 'IoT', dest: 'wan' };
  appliedUci.firewall.seg_iot_lan = { '.type': 'forwarding', src: 'lan', dest: 'IoT' };

  const extracted = extractSegmentsFromUci(appliedUci, detectSwitchInventory({}, appliedUci.network).vlanRows);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].slug, 'iot');
  assert.equal(extracted[0].interSegment, 'lan_to_seg');
  assert.equal(collectOwnedSections('iot', appliedUci).firewall.length, 3);
  assert.ok(buildSegmentDeleteOps('iot', appliedUci).length >= 6);

  // loadSegmentsSnapshot integration including GbE port link speed formatting
  const router = createMockRouter({
    uci: appliedUci,
    handlers: {
      'luci-rpc.getBoardJSON': () => ({ network: { lan: { ports: ['lan1', 'lan2', 'lan3'] } } }),
      'luci-rpc.getNetworkDevices': () => ({
        lan1: { up: true, link: { carrier: true, speed: 2500 } },
        lan2: { up: true, link: { carrier: true, speed: 1000 } },
        lan3: { up: true, link: { carrier: true, speed: 100 } }
      }),
      'network.interface.dump': () => ({ interface: [{ interface: 'lan', 'ipv4-address': [{ address: '192.168.1.1' }] }] })
    }
  });
  try {
    const snap = await loadSegmentsSnapshot();
    assert.equal(snap.portStates.lan1.speed, '2.5GbE');
    assert.equal(snap.portStates.lan2.speed, '1GbE');
    assert.equal(snap.portStates.lan3.speed, '100M');
  } finally {
    router.restore();
  }
});

test('mgmtGuard, segments, and apMode handle 25.12 luci-rpc wireless fallback and CIDR netmasks', async () => {
  const router = createMockRouter({
    objects: { iwinfo: { devices: {}, info: {} } },
    uci: {
      network: {
        cfg_br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1'] },
        lan: { '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: '192.168.10.1/22' }
      },
      dhcp: { lan: { '.type': 'dhcp' } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g' },
        wifinet0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', ssid: 'TestNet' }
      },
      firewall: {}
    },
    handlers: {
      'network.wireless.status': () => ubusError(2), // 25.12 INVALID_ARGUMENT fallback trigger
      'luci-rpc.getWirelessDevices': () => ({
        radio0: { interfaces: [{ ifname: 'phy0-ap0', section: 'wifinet0' }] }
      }),
      'iwinfo.devices': () => ({ devices: ['phy0-ap0'] }),
      'iwinfo.info': () => ({ max_ap: 8 }),
      'hostapd.phy0-ap0.get_clients': () => ({ clients: { 'AA:BB:CC:DD:EE:01': {}, 'AA:BB:CC:DD:EE:02': {} } })
    }
  });
  try {
    const counts = await getAssociatedCountsByIfname();
    assert.equal(counts['phy0-ap0'], 2);

    const ap = await loadApState();
    assert.equal(ap.lanIp, '192.168.10.1');
    assert.equal(ap.lanNetmask, '255.255.252.0');

    const snap = await loadSegmentsSnapshot();
    assert.equal(snap.radios[0].maxSsids, 8);
  } finally {
    router.restore();
  }
});

test('wireless.ts, guest.ts, and repeater.ts cover rollback/concurrent-edit guards, subnet clash renumbering, and scan failures', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', ipaddr: '192.168.3.1', netmask: '255.255.255.0' },
        guest: { '.type': 'interface', ipaddr: '192.168.3.1', netmask: '255.255.255.0' }
      },
      dhcp: { guest: { '.type': 'dhcp', interface: 'guest', start: '100', limit: '150' } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '36' },
        radio1: { '.type': 'wifi-device', band: '2g', channel: '6' },
        guest0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'guest', ssid: 'Guest5', encryption: 'psk2', key: 'GuestPass1!' }
      },
      firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } }
    },
    handlers: {
      'iwinfo.scan': (p) => {
        if (p.device === 'radio0') return ubusError(4); // partial radio error must not abort scan on radio1
        return { results: [{ ssid: 'Neighbor2G', bssid: '11:22:33:44:55:88', signal: -60, encryption: { enabled: true, authentication: ['psk'] } }] };
      }
    }
  });

  try {
    // Guest clash detection + automatic renumbering
    const gState = await loadGuestState();
    assert.match(gState.subnetClash, /lan \(192\.168\.3\.1\)/);
    const nextGuestIp = await renumberGuestSubnet();
    assert.notEqual(nextGuestIp, '192.168.3.1');
    assert.equal(router.uci.network.guest.ipaddr, nextGuestIp);

    // Concurrent LuCI edit blocks guest changes
    router.stagedChanges.wireless = [['set', 'guest0', 'ssid', 'Other']];
    await assert.rejects(() => saveGuest({ ...gState.guests[0], ssid: 'Blocked' }), /Pending uncommitted changes exist outside Flux/);
    delete router.stagedChanges.wireless;

    // Radio channel rollback change
    await setRadioChannel('radio0', '149');
    assert.equal(router.uci.wireless.radio0.channel, '149');
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'apply' && c.params.rollback === true));

    // Partial scan resilience + bad key rejection on joinNetwork
    const nets = await scan();
    assert.equal(nets.length, 1);
    assert.equal(nets[0].ssid, 'Neighbor2G');
    await assert.rejects(() => joinNetwork(nets[0], 'short'), /8/);

    // All radios failing scan propagates error
    router.handlers['iwinfo.scan'] = () => ubusError(7);
    await assert.rejects(() => scan());

    // syncPrimarySsidAcrossRadios deletes key on Open/OWE, uses runWirelessTx revert on failure, and health-checks radios
    delete router.uci.wireless.guest0;
    router.uci.wireless.radio0_ap = { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Old', encryption: 'psk2', key: 'Secret1234' };
    router.uci.wireless.radio1_ap = { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Old', encryption: 'psk2', key: 'Secret1234' };
    const loadedRadios = await loadWireless();
    await syncPrimarySsidAcrossRadios(loadedRadios, 'OpenHome', 'none', '');
    assert.equal(router.uci.wireless.radio0_ap.key, undefined);
    assert.equal(router.uci.wireless.radio1_ap.encryption, 'none');

    // Revert staged wireless changes atomically if apply fails inside syncPrimarySsidAcrossRadios
    router.handlers['uci.apply'] = () => ubusError(7);
    const callsBeforeErr = router.calls.length;
    await assert.rejects(() => syncPrimarySsidAcrossRadios(loadedRadios, 'Broken', 'sae-mixed', 'ValidPass12!'));
    assert.ok(router.calls.slice(callsBeforeErr).some((c) => c.object === 'uci' && c.method === 'revert' && c.params.config === 'wireless'));
    delete router.handlers['uci.apply'];

    router.handlers['network.wireless.status'] = () => ({
      radio0: { up: false, pending: false, config: { band: '5g', disabled: '0' } },
      radio1: { up: false, pending: true, config: { band: '2g', disabled: '0' } }
    });
    const healthWarns = await checkWirelessRadioHealth(['radio0', 'radio1'], 0);
    assert.equal(healthWarns.length, 1);
    assert.match(healthWarns[0], /5 GHz \(radio0\)/);
  } finally {
    router.restore();
  }
});

test('saveWireless with radioOnly updates channel/width/txpower/disabled without touching SSIDs or country', async () => {
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'US', txpower: '20', disabled: '0' },
        ap0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'GatewayMain', encryption: 'sae-mixed', key: 'SecretPass12!' }
      },
      network: {
        guest: { '.type': 'interface', proto: 'static', ipaddr: '192.168.5.1', netmask: '255.255.255.0' },
        iot: { '.type': 'interface', proto: 'static', ipaddr: '192.168.6.1', netmask: '255.255.255.0' }
      },
      firewall: {
        iot: { '.type': 'zone', name: 'iot', network: ['iot'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }
      }
    },
    handlers: {
      'network.wireless.status': () => ({ radio0: { up: true, config: { band: '5g', channel: '36', htmode: 'HE80' } } })
    }
  });
  try {
    const origList = await loadWireless(defaultUbusClient);
    const orig = origList[0];
    const modified = {
      ...orig,
      channel: '149',
      htmode: 'HE160',
      txpower: '17',
      country: 'GB',
      disabled: true,
      ssids: orig.ssids.map((s) => ({ ...s, ssid: 'HijackedSSID', key: 'WrongKey99!' }))
    };
    await saveWireless(modified, orig, defaultUbusClient, { radioOnly: true });
    assert.equal(router.uci.wireless.radio0.channel, '149');
    assert.equal(router.uci.wireless.radio0.htmode, 'HE160');
    assert.equal(router.uci.wireless.radio0.txpower, '17');
    assert.equal(router.uci.wireless.radio0.disabled, '1');
    // Country and SSID credentials MUST remain untouched when radioOnly=true
    assert.equal(router.uci.wireless.radio0.country, 'US');
    assert.equal(router.uci.wireless.ap0.ssid, 'GatewayMain');
    assert.equal(router.uci.wireless.ap0.key, 'SecretPass12!');
    // Exactly one uci.apply call (no stacked second apply call)
    assert.equal(router.calls.filter((c) => c.object === 'uci' && c.method === 'apply').length, 1);

    // Parameterized Guest & IoT loaders accept explicit client for Monitored APs
    router.uci.wireless.guest0 = { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'guest', ssid: 'Remote-Guest', encryption: 'sae-mixed', key: 'Guest1234!', isolate: '1' };
    router.uci.wireless.iot0 = { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'iot', ssid: 'Remote-IoT', encryption: 'psk2', key: 'Iot12345!', isolate: '1' };
    const gs = await loadGuestState(defaultUbusClient);
    assert.equal(gs.guests[0].ssid, 'Remote-Guest');
    const iot = await loadIot(defaultUbusClient);
    assert.equal(iot.nets[0].ssid, 'Remote-IoT');
  } finally {
    router.restore();
  }
});

test('radio health: an "up" radio whose SSIDs are not on the air is reported, with a country hint', async () => {
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: { '.type': 'wifi-device', band: '2g', channel: '1', country: 'IN' },
        radio1: { '.type': 'wifi-device', band: '5g', channel: '149' }
      }
    },
    handlers: {
      // Seen on 25.12.6 with no country: netifd says up, hostapd could not set ch149, iwinfo channel 0.
      'network.wireless.status': () => ({
        radio0: { up: true, pending: false, config: { band: '2g' }, interfaces: [{ section: 'a', ifname: 'phy0-ap0', config: { mode: 'ap', ssid: 'Home' } }] },
        radio1: { up: true, pending: false, config: { band: '5g', channel: '149' }, interfaces: [
          { section: 'b', ifname: 'phy1-ap0', config: { mode: 'ap', ssid: 'Home' } },
          { section: 'c', ifname: 'phy1-sta0', config: { mode: 'sta', ssid: 'Uplink' } }
        ] }
      }),
      'iwinfo.info': (p: Record<string, unknown>) => ({ channel: p.device === 'phy1-ap0' ? 0 : 1 })
    }
  });
  try {
    const warns = await checkWirelessRadioHealth(['radio0', 'radio1'], 0);
    assert.equal(warns.length, 1);
    assert.match(warns[0], /5 GHz: 1 of 1 Wi-Fi network not broadcasting \(Home\)/);
    assert.match(warns[0], /No Wi-Fi country is set/);
    router.uci.wireless.radio1.country = 'IN';
    const withCountry = await checkWirelessRadioHealth(['radio1'], 0);
    assert.doesNotMatch(withCountry[0], /No Wi-Fi country/);
  } finally {
    router.restore();
  }
});

test('removeIsolatedWifiNetwork: SSIDs only by default; full removal never touches shared zones or bridges', async () => {
  const { removeIsolatedWifiNetwork } = await import('../src/lib/wifiNetTx');
  const fresh = () => ({
    wireless: {
      g1: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'guest', ssid: 'G' },
      g2: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'guest', ssid: 'G' },
      m: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home' }
    },
    network: {
      lan: { '.type': 'interface', device: 'br-lan' },
      guest: { '.type': 'interface', device: 'br-guest', proto: 'static' },
      br_guest: { '.type': 'device', name: 'br-guest', type: 'bridge' }
    },
    dhcp: { lan: { '.type': 'dhcp', interface: 'lan' }, guest: { '.type': 'dhcp', interface: 'guest' } },
    firewall: {
      lanz: { '.type': 'zone', name: 'lan', network: ['lan'] },
      guest: { '.type': 'zone', name: 'guest', network: ['guest'] },
      guest_wan: { '.type': 'forwarding', src: 'guest', dest: 'wan' },
      guest_dns: { '.type': 'rule', src: 'guest', dest_port: '53' },
      lan_wan: { '.type': 'forwarding', src: 'lan', dest: 'wan' }
    }
  });
  let router = createMockRouter({ uci: fresh() });
  try {
    const r = await removeIsolatedWifiNetwork('Guest', 'guest');
    assert.equal(r.ssidsRemoved, 2);
    assert.deepEqual(Object.keys(router.uci.wireless ?? {}), ['m']);
    assert.ok(router.uci.network.guest && router.uci.firewall.guest, 'network kept by default');
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'apply' && c.params.rollback === true));
  } finally { router.restore(); }

  router = createMockRouter({ uci: fresh() });
  try {
    await removeIsolatedWifiNetwork('Guest', 'guest', { alsoNetwork: true });
    assert.equal(router.uci.network.guest, undefined);
    assert.equal(router.uci.network.br_guest, undefined);
    assert.equal(router.uci.dhcp.guest, undefined);
    assert.deepEqual(Object.keys(router.uci.firewall ?? {}).sort(), ['lan_wan', 'lanz']);
    assert.ok(router.uci.network.lan && router.uci.dhcp.lan);
  } finally { router.restore(); }

  // A zone covering guest AND another network, or a bridge shared by another interface, stays.
  const shared: Record<string, Record<string, MockUciSection>> = fresh();
  shared.firewall.guest.network = ['guest', 'iot'];
  shared.network.iot = { '.type': 'interface', device: 'br-guest' };
  router = createMockRouter({ uci: shared });
  try {
    await removeIsolatedWifiNetwork('Guest', 'guest', { alsoNetwork: true });
    assert.ok(router.uci.firewall.guest && router.uci.firewall.guest_wan, 'shared zone untouched');
    assert.ok(router.uci.network.br_guest, 'bridge still used by iot');
  } finally { router.restore(); }
  await assert.rejects(() => removeIsolatedWifiNetwork('x', 'lan'), /Refusing/);
});

test('bandActivitySummary: same status line for Guest and IoT Wi-Fi', async () => {
  const { bandActivitySummary } = await import('../src/lib/wireless');
  type Band = Parameters<typeof bandActivitySummary>[0][number]['band'];
  const n = (band: Band, bandLabel: string, disabled: boolean) => ({ band, bandLabel, disabled });
  assert.equal(bandActivitySummary([n('24', '2.4 GHz', false), n('5', '5 GHz', true)], 'IoT Wi-Fi', ['5']), 'Active on 2.4 GHz · 5 GHz optional off');
  assert.equal(bandActivitySummary([n('24', '2.4 GHz', false), n('5', '5 GHz', true)], 'guest Wi-Fi'), 'Active on 2.4 GHz · 5 GHz off');
  assert.equal(bandActivitySummary([n('24', '2.4 GHz', false), n('5', '5 GHz', false)], 'guest Wi-Fi'), 'Active on 2.4 GHz · 5 GHz');
  assert.equal(bandActivitySummary([n('24', '2.4 GHz', true)], 'guest Wi-Fi'), 'All guest Wi-Fi bands off');
});
