// IoT Wi-Fi: manage isolated 2.4 GHz (+ optional 5 GHz) IoT SSIDs, subnet, and firewall rules.
import { tr } from './i18n';
import { DEFAULT_NETMASK } from './defaults';
import { defaultUbusClient, type UbusClient } from './ubus';
import { InterfaceDump, callChecked, getUciConfig, noUci, type UciSection } from './schemas';
import { loadWireless } from './wireless';
import { collectExistingSubnets } from './segmentsModel';
import { dumpWithUplink } from './uplinkRange';
import { isIpv4, subnetsOverlap } from './validate';
import { stageV6, v6Default } from './netIpv6';
import { isMeshGateway, stageShare, stageShareFollows } from './netShare';
import { asStringArray, generateWifiPassphrase, readUciValues, runWifiNetTx } from './wifiNetTx';
import {
  parseIotSnapshot,
  pickFreeIotSubnet,
  selectMasterToggleTargets,
  type IotNet,
  type IotPolicy,
  type IotSnapshot
} from './iotModel';

export type { IotNet, IotPolicy, IotSnapshot };

/**
 * 802.11w (management frame protection) for an encryption (C-31). WPA3 (sae) and OWE require PMF,
 * WPA2/WPA3 mixed needs it optional; older modes keep it off. UNVERIFIED on hardware: the values
 * follow hostapd's ieee80211w (0 off, 1 optional, 2 required).
 */
export function pmfFor(encryption: string): '0' | '1' | '2' {
  if (encryption === 'sae' || encryption === 'owe') return '2';
  if (encryption === 'sae-mixed') return '1';
  return '0';
}

export async function loadIot(client: UbusClient = defaultUbusClient): Promise<IotSnapshot> {
  const [wlRes, netRes, dhcpRes, fwRes, ifaceDump, radios] = await Promise.all([
    getUciConfig('wireless', client),
    getUciConfig('network', client),
    getUciConfig('dhcp', client).catch(noUci),
    getUciConfig('firewall', client),
    callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client).catch(() => null),
    loadWireless(client)
  ]);

  return parseIotSnapshot({
    wirelessValues: wlRes,
    networkValues: netRes,
    dhcpValues: dhcpRes,
    firewallValues: fwRes,
    ifaceDump,
    radios: radios.map((r) => ({ id: r.id, band: r.band, bandLabel: r.bandLabel }))
  });
}

export async function saveIotWifi(n: IotNet, client: UbusClient = defaultUbusClient): Promise<void> {
  const clearKey = n.encryption === 'none' || n.encryption === 'owe';
  await runWifiNetTx('IoT Wi-Fi', ['wireless', 'network'], async () => {
    const vals: Record<string, unknown> = {
      ssid: n.ssid,
      encryption: n.encryption,
      disabled: n.disabled ? '1' : '0',
      isolate: n.isolate ? '1' : '0',
      ...(n.isolate ? { bridge_isolate: '1' } : {})
    };
    if (!clearKey) vals.key = n.key;
    // Switching to a WPA3/OWE mode needs PMF; other modes keep whatever the SSID already has.
    if (pmfFor(n.encryption) !== '0') vals.ieee80211w = pmfFor(n.encryption);
    await client.uciSet('wireless', n.ifaceId, vals);
    if (!n.isolate) await client.uciDelete('wireless', n.ifaceId, 'bridge_isolate').catch(() => {});
    if (clearKey) await client.uciDelete('wireless', n.ifaceId, 'key').catch(() => {});
    await stageShareFollows('iot', client);
  }, client);
}

export async function setAllIotEnabled(list: IotNet[], enabled: boolean, client: UbusClient = defaultUbusClient): Promise<void> {
  const targets = selectMasterToggleTargets(list, enabled);
  if (!targets.length) return;
  await runWifiNetTx('IoT Wi-Fi', ['wireless'], async () => {
    for (const t of targets) {
      await client.uciSet('wireless', t.ifaceId, { disabled: t.disabled });
    }
  }, client);
}

async function syncForwardings(
  fwValues: Record<string, UciSection>,
  zoneName: string,
  allowWan: boolean,
  allowLanToIot: boolean,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const wanFwds: string[] = [];
  const lanFwds: string[] = [];
  for (const [id, s] of Object.entries(fwValues ?? {})) {
    if (s?.['.type'] !== 'forwarding') continue;
    if (String(s.src ?? '') === zoneName && String(s.dest ?? '') === 'wan') wanFwds.push(id);
    if (String(s.src ?? '') === 'lan' && String(s.dest ?? '') === zoneName) lanFwds.push(id);
  }

  if (allowWan) {
    if (!wanFwds.length) {
      await client.uciAdd('firewall', 'forwarding', fwValues.iot_wan ? undefined : 'iot_wan', {
        src: zoneName,
        dest: 'wan'
      });
    } else {
      for (const id of wanFwds) {
        if (fwValues[id]?.enabled === '0' || fwValues[id]?.enabled === 0) {
          await client.uciDelete('firewall', id, 'enabled').catch(() => {});
        }
      }
    }
  } else {
    for (const id of wanFwds) await client.uciDelete('firewall', id);
  }

  if (allowLanToIot) {
    if (!lanFwds.length) {
      await client.uciAdd('firewall', 'forwarding', fwValues.lan_iot ? undefined : 'lan_iot', {
        src: 'lan',
        dest: zoneName
      });
    } else {
      for (const id of lanFwds) {
        if (fwValues[id]?.enabled === '0' || fwValues[id]?.enabled === 0) {
          await client.uciDelete('firewall', id, 'enabled').catch(() => {});
        }
      }
    }
  } else {
    for (const id of lanFwds) await client.uciDelete('firewall', id);
  }
}

export async function saveIotPolicy(
  policy: Pick<IotPolicy, 'allowWan' | 'allowLanToIot'>,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  await runWifiNetTx('IoT Wi-Fi', ['firewall'], async () => {
    const fw = await readUciValues(client, 'firewall');

    let zoneId = 'iot';
    let zoneName = 'iot';
    let foundZone = false;
    for (const [id, s] of Object.entries(fw)) {
      if (s?.['.type'] !== 'zone') continue;
      const zn = String(s.name ?? id);
      if (id === 'iot' || zn === 'iot' || asStringArray(s.network).includes('iot')) {
        zoneId = id;
        zoneName = zn;
        foundZone = true;
        break;
      }
    }

    if (!foundZone) {
      await client.uciAdd('firewall', 'zone', 'iot', {
        name: 'iot',
        network: ['iot'],
        input: 'REJECT',
        output: 'ACCEPT',
        forward: 'REJECT'
      });
    } else {
      await client.uciSet('firewall', zoneId, {
        input: 'REJECT',
        output: 'ACCEPT',
        forward: 'REJECT'
      });
    }

    const hasDhcpDnsRule = Object.values(fw).some(
      (s) =>
        s?.['.type'] === 'rule' &&
        String(s.src ?? '') === zoneName &&
        String(s.target ?? '') === 'ACCEPT' &&
        s.icmp_type === undefined // the rule of netIpv6.ts opens no DHCP or DNS
    );
    if (!hasDhcpDnsRule) {
      await client.uciAdd('firewall', 'rule', fw.iot_dhcp_dns ? undefined : 'iot_dhcp_dns', {
        name: 'IoT-DHCP-DNS',
        src: zoneName,
        proto: ['tcp', 'udp'],
        dest_port: '53 67 68',
        target: 'ACCEPT'
      });
    }

    await syncForwardings(fw, zoneName, policy.allowWan, policy.allowLanToIot, client);
  }, client);
}

export async function renumberIotSubnet(targetIp?: string, client: UbusClient = defaultUbusClient): Promise<string> {
  let chosen = targetIp?.trim() || '';
  await runWifiNetTx('IoT Wi-Fi', ['network'], async () => {
    const [netVals, ifaceDump] = await Promise.all([
      readUciValues(client, 'network'),
      dumpWithUplink(client).catch(() => null)
    ]);
    const existing = collectExistingSubnets({ network: netVals, dhcp: {}, wireless: {}, firewall: {} }, 'iot', ifaceDump);
    if (chosen) {
      if (!isIpv4(chosen)) throw new Error(tr('iot.enterAValidIpv4Gateway', 'Enter a valid IPv4 gateway address for IoT Wi-Fi.'));
      const clash = existing.find((s) => subnetsOverlap(chosen, DEFAULT_NETMASK, s.ip, s.mask));
      if (clash) throw new Error(tr('iot.iotSubnet24Overlaps', 'IoT subnet {chosen}/24 overlaps {source} ({ip}).', { chosen, source: clash.source, ip: clash.ip }));
    } else {
      chosen = pickFreeIotSubnet(netVals, ifaceDump);
    }
    await client.uciSet('network', 'iot', { ipaddr: chosen, netmask: DEFAULT_NETMASK });
  }, client);
  return chosen;
}

export async function addOptional5gIot(referenceNet: IotNet, deviceId: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const clearKey = referenceNet.encryption === 'none' || referenceNet.encryption === 'owe';
  await runWifiNetTx('IoT Wi-Fi', ['wireless'], async () => {
    const existing = new Set(Object.keys(await readUciValues(client, 'wireless')));
    let idx = 0;
    while (existing.has(`wifinet${idx}`)) idx++;
    await client.uciAdd('wireless', 'wifi-iface', `wifinet${idx}`, {
      device: deviceId,
      mode: 'ap',
      network: 'iot',
      ssid: referenceNet.ssid || 'OpenWrt-IoT',
      encryption: referenceNet.encryption || 'psk2',
      ...(clearKey ? {} : { key: referenceNet.key || generateWifiPassphrase() }),
      // HW-55: only non-default flags (HW-102: cross-band isolation).
      ...(referenceNet.isolate ? { isolate: '1', bridge_isolate: '1' } : {}),
      ieee80211r: '0',
      ieee80211w: pmfFor(referenceNet.encryption || 'psk2')
    });
  }, client);
}

export async function createIot(opts: {
  ssid?: string;
  key?: string;
  encryption?: string;
  subnetIp?: string;
  enable5g?: boolean;
  allowWan?: boolean;
  allowLanToIot?: boolean;
} = {}, client: UbusClient = defaultUbusClient): Promise<void> {
  const ssid = opts.ssid ?? 'OpenWrt-IoT';
  const encryption = opts.encryption ?? 'psk2';
  const key = opts.key ?? generateWifiPassphrase();
  const allowWan = opts.allowWan ?? true;
  const allowLanToIot = opts.allowLanToIot ?? true;

  // A new IoT network is on the access points from the start (user decision 2026-12-30).
  const share = await isMeshGateway(client);
  await runWifiNetTx('IoT Wi-Fi', ['network', 'dhcp', 'firewall', 'wireless'], async () => {
    // A failed read must abort (and revert) the transaction, not look like an empty config (C-34).
    const [netVals, dhcpVals, fwVals, wlVals, ifaceDump, radios] = await Promise.all([
      readUciValues(client, 'network'),
      readUciValues(client, 'dhcp'),
      readUciValues(client, 'firewall'),
      readUciValues(client, 'wireless'),
      dumpWithUplink(client).catch(() => null),
      loadWireless(client)
    ]);

    if (!netVals.br_iot) {
      await client.uciAdd('network', 'device', 'br_iot', {
        name: 'br-iot',
        type: 'bridge',
        bridge_empty: '1'
      });
    }
    if (!netVals.iot) {
      const customIp = opts.subnetIp?.trim();
      let ipaddr = pickFreeIotSubnet(netVals, ifaceDump);
      if (customIp) {
        if (!isIpv4(customIp)) throw new Error(tr('iot.enterAValidIpv4Gateway2', 'Enter a valid IPv4 gateway address for IoT Wi-Fi (e.g. 10.10.20.1).'));
        const existing = collectExistingSubnets({ network: netVals, dhcp: {}, wireless: {}, firewall: {} }, 'iot', ifaceDump);
        const clash = existing.find((s) => subnetsOverlap(customIp, DEFAULT_NETMASK, s.ip, s.mask));
        if (clash) throw new Error(tr('iot.iotSubnet24Overlaps2', 'IoT subnet {customIp}/24 overlaps {source} ({ip}).', { customIp, source: clash.source, ip: clash.ip }));
        ipaddr = customIp;
      }
      await client.uciAdd('network', 'interface', 'iot', {
        proto: 'static',
        device: 'br-iot',
        ipaddr,
        netmask: DEFAULT_NETMASK
      });
    }
    if (!dhcpVals.iot) {
      await client.uciAdd('dhcp', 'dhcp', 'iot', {
        interface: 'iot',
        start: '100',
        limit: '150',
        leasetime: '12h'
      });
    }

    let zoneName = 'iot';
    let hasZone = false;
    for (const [id, s] of Object.entries(fwVals)) {
      if (s?.['.type'] !== 'zone') continue;
      const zn = String(s.name ?? id);
      if (id === 'iot' || zn === 'iot' || asStringArray(s.network).includes('iot')) {
        zoneName = zn;
        hasZone = true;
        break;
      }
    }
    if (!hasZone) {
      await client.uciAdd('firewall', 'zone', 'iot', {
        name: 'iot',
        network: ['iot'],
        input: 'REJECT',
        output: 'ACCEPT',
        forward: 'REJECT'
      });
    }
    if (!fwVals.iot_dhcp_dns) {
      await client.uciAdd('firewall', 'rule', 'iot_dhcp_dns', {
        name: 'IoT-DHCP-DNS',
        src: zoneName,
        proto: ['tcp', 'udp'],
        dest_port: '53 67 68',
        target: 'ACCEPT'
      });
    }
    await syncForwardings(fwVals, zoneName, allowWan, allowLanToIot, client);

    const existingWl = new Set(Object.keys(wlVals));
    const hasExisting24 = Object.values(wlVals).some(
      (s) => s?.['.type'] === 'wifi-iface' && asStringArray(s.network).includes('iot') && radios.find((r) => r.id === s.device)?.band === '24'
    );
    const hasExisting5 = Object.values(wlVals).some(
      (s) => s?.['.type'] === 'wifi-iface' && asStringArray(s.network).includes('iot') && radios.find((r) => r.id === s.device)?.band === '5'
    );

    let idx = 0;
    const clearKey = encryption === 'none' || encryption === 'owe';
    for (const rad of radios.filter((r) => r.band !== '6')) {
      if (rad.band === '24' && hasExisting24) continue;
      if (rad.band === '5' && hasExisting5) continue;
      while (existingWl.has(`wifinet${idx}`)) idx++;
      const secName = `wifinet${idx}`;
      existingWl.add(secName);
      const is5g = rad.band === '5';
      await client.uciAdd('wireless', 'wifi-iface', secName, {
        device: rad.id,
        mode: 'ap',
        network: 'iot',
        ssid,
        encryption,
        ...(clearKey ? {} : { key }),
        // 2.4 GHz active by default; 5 GHz stays optional (off until enabled by user).
        // HW-55: only non-default flags (no disabled/hidden '0'); IoT devices are isolated (HW-102: across bands too).
        ...(is5g && !opts.enable5g ? { disabled: '1' } : {}),
        isolate: '1',
        bridge_isolate: '1',
        ieee80211r: '0',
        ieee80211w: pmfFor(encryption)
      });
    }
    if (share) await stageShare('iot', false, client);
    // Only for a network made here; one that was kept has its own choice already.
    const v6 = netVals.iot ? 'off' : v6Default(netVals, ifaceDump, 'iot');
    if (v6 !== 'off') await stageV6('iot', v6, false, client, true);
  }, client);
}
