// Router Operation Mode: switch cleanly between Main Router, Wired Access Point (Dumb AP),
// Wireless WDS Bridge, and Wireless Routed Repeater across DSA, swconfig, and single-NIC devices.
import {
  call, defaultUbusClient, uciAdd, uciApplyRollback, uciDelete, uciSet, type BatchReq, type UbusClient
} from './ubus';
import { keyProblem } from './wireless';
import { joinNetwork, type ScanResult } from './repeater';
import { runServiceAction } from './services';
import { isIpv4, isSsidValid, prefixToMask } from './validate';

export type OpMode = 'router' | 'wired_ap' | 'wireless_wds' | 'wireless_repeater';

export interface ApRadioSummary {
  id: string;
  ssids: { ifaceId: string; mode: string; ssid: string; encryption: string; key: string; roaming: boolean }[];
}

export interface ApState {
  currentMode: OpMode;
  lanProto: 'static' | 'dhcp';
  lanIp: string;
  lanNetmask: string;
  lanGateway: string;
  lanDns: string;
  wanDevice: string;
  wanDisabled: boolean;
  canBridgeWanPort: boolean;
  wanInLanBridge: boolean;
  bridgeSection: string;
  bridgePorts: string[];
  lanDhcpOff: boolean;
  firewallEnabled: boolean;
  odhcpdEnabled: boolean;
  staUplink: { sectionId: string; ssid: string; wds: boolean; network: string } | null;
  radios: ApRadioSummary[];
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
const toArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v.trim() ? v.trim().split(/\s+/) : [];

function nextWifiName(wirelessUci: Record<string, any>): string {
  const used = new Set(Object.keys(wirelessUci ?? {}));
  let i = 0;
  while (used.has(`wifinet${i}`)) i++;
  return `wifinet${i}`;
}

/** Detect current router operation mode and LAN/WAN hardware bridge capabilities. */
export async function loadApState(client: UbusClient = defaultUbusClient): Promise<ApState> {
  const reqs: BatchReq[] = [
    { object: 'uci', method: 'get', params: { config: 'network' } },
    { object: 'uci', method: 'get', params: { config: 'dhcp' } },
    { object: 'uci', method: 'get', params: { config: 'wireless' } },
    { object: 'luci-rpc', method: 'getBoardJSON', params: {} },
    { object: 'rc', method: 'list', params: {} },
    { object: 'network.interface', method: 'dump', params: {} }
  ];
  const [res] = await Promise.all([client.callBatch(reqs)]);
  const val = (i: number): any => (res[i]?.ok ? res[i].data : {});

  const netUci: Record<string, any> = val(0)?.values ?? {};
  const dhcpUci: Record<string, any> = val(1)?.values ?? {};
  const wifiUci: Record<string, any> = val(2)?.values ?? {};
  const board: any = val(3) ?? {};
  const rcList: Record<string, any> = val(4) ?? {};
  const ifaceDump: any[] = val(5)?.interface ?? [];

  const lanSec = netUci.lan ?? {};
  const wanSec = netUci.wan ?? {};
  const dhcpLan = dhcpUci.lan ?? {};

  const lanProto = (text(lanSec.proto) === 'dhcp' ? 'dhcp' : 'static') as 'static' | 'dhcp';
  const liveLan = ifaceDump.find((i) => i?.interface === 'lan');
  const [ipPart, cidrPrefix] = text(lanSec.ipaddr).split('/');
  const rawIp = ipPart || String(liveLan?.['ipv4-address']?.[0]?.address || '192.168.1.1');
  const lanNetmask = text(lanSec.netmask) || (cidrPrefix && /^\d+$/.test(cidrPrefix) ? prefixToMask(+cidrPrefix) : '255.255.255.0');
  const lanGateway = text(lanSec.gateway);
  const lanDns = toArr(lanSec.dns).join(', ');

  const lanDevName = (text(lanSec.device || lanSec.ifname) || 'br-lan').split('.')[0];
  let bridgeSection = '';
  let bridgePorts: string[] = [];
  for (const [secId, sec] of Object.entries<any>(netUci)) {
    if (sec?.['.type'] === 'device' && text(sec.name) === lanDevName) {
      bridgeSection = secId;
      bridgePorts = toArr(sec.ports);
      break;
    }
  }

  const wanDevice = text(wanSec.device || wanSec.ifname) || text(board?.network?.wan?.device);
  const wanDisabled = text(wanSec.disabled) === '1';
  // Only offer bridging WAN port into `br-lan` when a DSA bridge device section exists and wanDevice is a plain physical port (not VLAN-tagged like eth0.2)
  const canBridgeWanPort = Boolean(bridgeSection && wanDevice && !wanDevice.includes('.') && !wanDevice.includes('@'));
  const wanInLanBridge = Boolean(wanDevice && bridgePorts.includes(wanDevice));

  const lanDhcpOff = text(dhcpLan.ignore) === '1';
  const firewallEnabled = rcList?.firewall ? Boolean(rcList.firewall.enabled) : true;
  const odhcpdEnabled = rcList?.odhcpd ? Boolean(rcList.odhcpd.enabled) : true;

  let staUplink: ApState['staUplink'] = null;
  const wanLiveUp = Boolean(ifaceDump.find((i) => i?.interface === 'wan')?.up);
  for (const [id, s] of Object.entries<any>(wifiUci)) {
    if (s?.['.type'] !== 'wifi-iface' || text(s.mode) !== 'sta' || text(s.disabled) === '1') continue;
    const dev = text(s.device);
    if (dev && text(wifiUci[dev]?.disabled) === '1') continue;
    const net = text(s.network) || 'lan';
    const wds = text(s.wds) === '1';
    if (net !== 'lan') {
      if (text(netUci[net]?.disabled) === '1') continue;
      const netLiveUp = Boolean(ifaceDump.find((i) => i?.interface === net)?.up);
      if (wanLiveUp && !netLiveUp && !wds) continue;
    }
    staUplink = {
      sectionId: id,
      ssid: text(s.ssid),
      wds,
      network: net
    };
    break;
  }

  let currentMode: OpMode = 'router';
  if (staUplink) {
    currentMode = staUplink.wds || staUplink.network === 'lan' ? 'wireless_wds' : 'wireless_repeater';
  } else if (lanDhcpOff) {
    currentMode = 'wired_ap';
  }

  // Extract AP SSIDs directly from the already-fetched wireless UCI config (avoids slow iwinfo.freqlist calls)
  const devIds = Object.entries<any>(wifiUci).filter(([, s]) => s?.['.type'] === 'wifi-device').map(([id]) => id);
  const ifaceEntries = Object.entries<any>(wifiUci).filter(([, s]) => s?.['.type'] === 'wifi-iface');
  const radios: ApRadioSummary[] = devIds.map((rid) => ({
    id: rid,
    ssids: ifaceEntries
      .filter(([, s]) => text(s.device) === rid && (text(s.mode) === 'ap' || !s.mode))
      .map(([ifaceId, s]) => ({
        ifaceId,
        mode: text(s.mode) || 'ap',
        ssid: text(s.ssid),
        encryption: text(s.encryption) || 'none',
        key: text(s.key),
        roaming: text(s.ieee80211r) === '1'
      }))
  }));

  return {
    currentMode,
    lanProto,
    lanIp: rawIp,
    lanNetmask,
    lanGateway,
    lanDns,
    wanDevice,
    wanDisabled,
    canBridgeWanPort,
    wanInLanBridge,
    bridgeSection,
    bridgePorts,
    lanDhcpOff,
    firewallEnabled,
    odhcpdEnabled,
    staUplink,
    radios
  };
}

export interface WiredApOpts {
  state: ApState;
  lanProto: 'static' | 'dhcp';
  lanIp: string;
  lanNetmask: string;
  lanGateway: string;
  lanDns: string;
  includeWanPort: boolean;
  disableServices: boolean;
  syncWifi: boolean;
  wifiSsid: string;
  wifiEncryption: string;
  wifiKey: string;
  fastRoaming: boolean;
}

/**
 * Stop and disable router-only services (`odhcpd`, `firewall`) once AP mode
 * connectivity has been verified via rollback confirmation.
 * Deferred until confirm so a 90s auto-rollback never leaves Main Router mode
 * with firewall/DHCP stopped.
 */
export async function finalizeApServices(disableServices: boolean, client: UbusClient = defaultUbusClient): Promise<void> {
  if (!disableServices) return;
  for (const svc of ['odhcpd', 'firewall'] as const) {
    await runServiceAction(svc, 'stop', client).catch(() => {});
    await runServiceAction(svc, 'disable', client).catch(() => {});
  }
}

async function stageOptionalWifiSync(
  radios: ApRadioSummary[],
  ssid: string,
  encryption: string,
  key: string,
  fastRoaming: boolean,
  client: UbusClient = defaultUbusClient
) {
  if (!isSsidValid(ssid)) throw new Error('Wi-Fi name must be 1–32 bytes.');
  const bad = keyProblem(encryption, key);
  if (bad) throw new Error(bad);
  const clearKey = encryption === 'none' || encryption === 'owe';
  for (const r of radios) {
    const ap = r.ssids.find((s) => s.mode === 'ap') ?? r.ssids[0];
    if (!ap?.ifaceId) continue;
    const vals: Record<string, unknown> = {
      ssid,
      encryption,
      ...(clearKey ? {} : { key }),
      disabled: '0',
      ieee80211r: fastRoaming ? '1' : '0'
    };
    if (fastRoaming) {
      vals.mobility_domain = '4f57';
      vals.ft_over_ds = '0';
      vals.ft_psk_generate_local = '1';
    }
    await client.uciSet('wireless', ap.ifaceId, vals);
    if (clearKey) await client.uciDelete('wireless', ap.ifaceId, 'key').catch(() => {});
  }
}

/**
 * Save the router's current settings as its pre-Adopt backup BEFORE a Monitored AP is converted for
 * Adopted mode, so "reset to pre-Adopt backup" (switch to Monitored / Leave) can undo the conversion,
 * WAN-port bridge included. Throws (nothing changed yet) when the router cannot save it.
 */
export async function savePreAdoptBackup(client: UbusClient = defaultUbusClient): Promise<void> {
  let r: any;
  try {
    r = await client.call<any>('flux.mesh', 'save_snapshot', {}, { retries: 0 });
  } catch (e: any) {
    throw new Error(`Could not save a backup of this router's settings (${e?.message || 'no answer'}); nothing was changed.`);
  }
  if (!r || r.ok === false || r.ok === 0) {
    throw new Error(`${r?.message || "Could not save a backup of this router's settings"} Nothing was changed.`);
  }
}

/** Configure the router as a Wired Access Point ("Dumb AP") with 90s rollback safety. */
export async function applyWiredAp(opts: WiredApOpts, client: UbusClient = defaultUbusClient): Promise<void> {
  const st = opts.state;
  const dnsList = opts.lanDns.trim().split(/[\s,;]+/).filter(Boolean);

  if (opts.lanProto === 'dhcp') {
    await client.uciSet('network', 'lan', { proto: 'dhcp' });
    for (const opt of ['ipaddr', 'netmask', 'gateway', 'dns'] as const) {
      await client.uciDelete('network', 'lan', opt).catch(() => {});
    }
  } else {
    const vals: Record<string, unknown> = {
      proto: 'static',
      ipaddr: opts.lanIp.trim(),
      netmask: opts.lanNetmask.trim()
    };
    if (opts.lanGateway.trim()) vals.gateway = opts.lanGateway.trim();
    if (dnsList.length) vals.dns = dnsList;
    await client.uciSet('network', 'lan', vals);
    if (!opts.lanGateway.trim()) await client.uciDelete('network', 'lan', 'gateway').catch(() => {});
    if (!dnsList.length) await client.uciDelete('network', 'lan', 'dns').catch(() => {});
  }

  // Disable WAN/WAN6 interfaces so they do not run DHCP/NAT clients
  const netAll = ((await client.call<any>('uci', 'get', { config: 'network' }))?.values) ?? {};
  if (netAll.wan) await client.uciSet('network', 'wan', { disabled: '1' });
  if (netAll.wan6) await client.uciSet('network', 'wan6', { disabled: '1' });

  // Optionally add WAN physical port into br-lan bridge on DSA hardware
  if (st.canBridgeWanPort && st.bridgeSection) {
    const nextPorts = opts.includeWanPort
      ? [...new Set([...st.bridgePorts, st.wanDevice])]
      : st.bridgePorts.filter((p) => p !== st.wanDevice);
    await client.uciSet('network', st.bridgeSection, { ports: nextPorts });
  }

  // Clear prefix assignment on LAN so only the Gateway routes IPv6 prefixes
  await client.uciDelete('network', 'lan', 'ip6assign').catch(() => {});

  // Disable DHCPv4 & IPv6 RA/DHCPv6/NDP servers on LAN
  await client.uciSet('dhcp', 'lan', { ignore: '1', ra: 'disabled', dhcpv6: 'disabled', ndp: 'disabled' });

  // Remove any wireless sta uplinks when switching to wired backhaul
  const wifiAll = ((await client.call<any>('uci', 'get', { config: 'wireless' }))?.values) ?? {};
  for (const [id, s] of Object.entries<any>(wifiAll)) {
    if (s?.['.type'] === 'wifi-iface' && text(s.mode) === 'sta') {
      await client.uciDelete('wireless', id).catch(() => {});
    }
  }

  if (opts.syncWifi) {
    await stageOptionalWifiSync(st.radios, opts.wifiSsid.trim(), opts.wifiEncryption, opts.wifiKey, opts.fastRoaming, client);
  }

  const expectIpChange = opts.lanProto === 'dhcp' || opts.lanProto !== st.lanProto || opts.lanIp.trim() !== st.lanIp;
  await client.uciApplyRollback(90, expectIpChange);
}

export interface WirelessWdsOpts {
  state: ApState;
  uplink: ScanResult;
  uplinkKey: string;
  lanProto: 'static' | 'dhcp';
  lanIp: string;
  lanNetmask: string;
  lanGateway: string;
  lanDns: string;
  disableServices: boolean;
}

/** Configure same-subnet Wireless Bridge (WDS 4-address STA on `lan` bridge) with 90s rollback. */
export async function applyWirelessWds(opts: WirelessWdsOpts): Promise<void> {
  const bad = opts.uplink.locked ? keyProblem(opts.uplink.encryption, opts.uplinkKey, '?', false) : '';
  if (bad) throw new Error(bad);

  const st = opts.state;
  const dnsList = opts.lanDns.trim().split(/[\s,;]+/).filter(Boolean);
  if (opts.lanProto === 'dhcp') {
    await uciSet('network', 'lan', { proto: 'dhcp' });
    for (const opt of ['ipaddr', 'netmask', 'gateway', 'dns'] as const) {
      await uciDelete('network', 'lan', opt).catch(() => {});
    }
  } else {
    const vals: Record<string, unknown> = {
      proto: 'static',
      ipaddr: opts.lanIp.trim(),
      netmask: opts.lanNetmask.trim()
    };
    if (opts.lanGateway.trim()) vals.gateway = opts.lanGateway.trim();
    if (dnsList.length) vals.dns = dnsList;
    await uciSet('network', 'lan', vals);
  }

  const netAll = ((await call<any>('uci', 'get', { config: 'network' }))?.values) ?? {};
  if (netAll.wan) await uciSet('network', 'wan', { disabled: '1' });
  if (netAll.wan6) await uciSet('network', 'wan6', { disabled: '1' });
  await uciSet('dhcp', 'lan', { ignore: '1', ra: 'disabled', dhcpv6: 'disabled' });

  const wifiAll = ((await call<any>('uci', 'get', { config: 'wireless' }))?.values) ?? {};
  const staCfg: Record<string, unknown> = {
    device: opts.uplink.radio,
    mode: 'sta',
    wds: '1',
    network: 'lan',
    ssid: opts.uplink.ssid,
    encryption: opts.uplink.locked ? opts.uplink.encryption : 'none',
    ...(opts.uplink.locked ? { key: opts.uplinkKey } : {}),
    disabled: '0'
  };
  if (st.staUplink) {
    await uciSet('wireless', st.staUplink.sectionId, staCfg);
    if (!opts.uplink.locked) await uciDelete('wireless', st.staUplink.sectionId, 'key').catch(() => {});
  } else {
    await uciAdd('wireless', 'wifi-iface', nextWifiName(wifiAll), staCfg);
  }

  const expectIpChange = opts.lanProto === 'dhcp' || opts.lanProto !== st.lanProto || opts.lanIp.trim() !== st.lanIp;
  await uciApplyRollback(90, expectIpChange);
}

/** Connect wireless uplink in Routed Repeater mode (wraps shared `joinNetwork`). */
export async function applyWirelessRepeater(uplink: ScanResult, key: string): Promise<void> {
  await joinNetwork(uplink, key);
}

/** Default LAN IP when restoring Main Router mode: keep this router's own IP rather than adopting the upstream gateway. */
export function defaultRouterRestoreIp(state: Pick<ApState, 'lanIp' | 'lanGateway'>): string {
  return isIpv4(state.lanIp)
    ? state.lanIp.trim()
    : (isIpv4(state.lanGateway) ? state.lanGateway.trim() : '192.168.1.1');
}

/** Restore standard Main Router Mode (WAN enabled, LAN DHCP + Gateway + Firewall active). */
export async function applyRouterMode(
  state: ApState,
  lanIp: string,
  lanNetmask: string,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  await client.uciSet('network', 'lan', {
    proto: 'static',
    ipaddr: lanIp.trim(),
    netmask: lanNetmask.trim()
  });
  await client.uciDelete('network', 'lan', 'gateway').catch(() => {});
  await client.uciDelete('network', 'lan', 'dns').catch(() => {});

  // Restore WAN port out of br-lan bridge if previously bridged
  if (state.bridgeSection && state.wanDevice && state.bridgePorts.includes(state.wanDevice)) {
    const cleanPorts = state.bridgePorts.filter((p) => p !== state.wanDevice);
    await client.uciSet('network', state.bridgeSection, { ports: cleanPorts });
  }

  const netAll = ((await client.call<any>('uci', 'get', { config: 'network' }))?.values) ?? {};
  if (netAll.wan) await client.uciSet('network', 'wan', { disabled: '0' });
  if (netAll.wan6) await client.uciSet('network', 'wan6', { disabled: '0' });

  await client.uciSet('dhcp', 'lan', { ignore: '0', ra: 'server', dhcpv6: 'server' });

  if (state.staUplink) {
    await client.uciDelete('wireless', state.staUplink.sectionId).catch(() => {});
  }

  for (const svc of ['firewall', 'odhcpd', 'dnsmasq'] as const) {
    await runServiceAction(svc, 'enable', client).catch(() => {});
    await runServiceAction(svc, 'start', client).catch(() => {});
  }
  const expectIpChange = state.lanProto === 'dhcp' || lanIp.trim() !== state.lanIp;
  await client.uciApplyRollback(90, expectIpChange);
}
