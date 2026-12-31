// Router Operation Mode: switch cleanly between Main Router, Wired Access Point (Dumb AP),
// Wireless WDS Bridge, and Wireless Routed Repeater across DSA, swconfig, and single-NIC devices.
import { OLD_SHARED_CODE } from './roamCode';
import { tr } from './i18n';
import { DEFAULT_NETMASK, OPENWRT_LAN_IP, TIMEOUT_MS } from './defaults';
import { defaultUbusClient, type BatchReq, type UbusClient } from './ubus';
import { keyProblem } from './wireless';
import { checkJoin, joinNetwork, type ScanResult } from './repeater';
import { LOOP_PROTECTION, lanBridge } from './backhaul';
import { inNet, isBroadcast, isNetworkAddress } from './addressRules';
import { execFile } from './exec';
import { errorCode } from './errors';
import { runServiceAction } from './services';
import { isIpv4, isSsidValid, maskToPrefix, prefixToMask } from './validate';
import { lanAddressWrite } from './lan';
import { t } from './i18n';
import type * as v from 'valibot';
import {
  BoardJson,
  InterfaceDump,
  MeshSnapshotReply,
  RcList,
  UciConfigReply,
  batchReply,
  callChecked,
  getUciConfig,
  noUciIfMissing,
  readFileText,
  type UciSection
} from './schemas';

/** Stock 25.12 LAN address, used only when nothing else is known. */
export const DEFAULT_LAN_IP = OPENWRT_LAN_IP;
/** Stock 25.12 LAN IPv6 prefix size, restored when leaving AP mode if the router's own value is unknown. */
const DEFAULT_IP6ASSIGN = '60';

export type OpMode = 'router' | 'wired_ap' | 'wireless_wds' | 'wireless_repeater';

export interface ApRadioSummary {
  id: string;
  ssids: { ifaceId: string; mode: string; ssid: string; encryption: string; key: string; roaming: boolean; mobilityDomain?: string }[];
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
  /** network.lan ip6assign as loaded (AP mode removes it; Router mode restores it). */
  lanIp6assign?: string;
  firewallEnabled: boolean;
  odhcpdEnabled: boolean;
  staUplink: { sectionId: string; ssid: string; wds: boolean; network: string } | null;
  radios: ApRadioSummary[];
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
const toArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v.trim() ? v.trim().split(/\s+/) : [];

function nextWifiName(wirelessUci: Record<string, UciSection>): string {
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
  // `network` always exists: without it the mode would be guessed ("Gateway"), so a failed read is an error (U-X5).
  const net = res[0];
  if (net && !net.ok) throw net.error;
  // Any other failed or malformed entry reads as "no data", as before.
  const uciOf = (i: number) => batchReply(res[i], UciConfigReply, 'uci.get')?.values ?? {};
  const netUci = uciOf(0);
  const dhcpUci = uciOf(1);
  const wifiUci = uciOf(2);
  const board = batchReply(res[3], BoardJson, 'luci-rpc.getBoardJSON');
  const rcList = batchReply(res[4], RcList, 'rc.list') ?? {};
  const ifaceDump = batchReply(res[5], InterfaceDump, 'network.interface.dump')?.interface ?? [];

  const lanSec: UciSection = netUci.lan ?? {};
  const wanSec: UciSection = netUci.wan ?? {};
  const dhcpLan: UciSection = dhcpUci.lan ?? {};

  const lanProto = (text(lanSec.proto) === 'dhcp' ? 'dhcp' : 'static') as 'static' | 'dhcp';
  const liveLan = ifaceDump.find((i) => i.interface === 'lan');
  const [ipPart, cidrPrefix] = text(lanSec.ipaddr).split('/');
  const rawIp = ipPart || liveLan?.['ipv4-address'][0]?.address || DEFAULT_LAN_IP;
  const lanNetmask = text(lanSec.netmask) || (cidrPrefix && /^\d+$/.test(cidrPrefix) ? prefixToMask(+cidrPrefix) : DEFAULT_NETMASK);
  const lanGateway = text(lanSec.gateway);
  const lanDns = toArr(lanSec.dns).join(', ');

  const lanDevName = (text(lanSec.device || lanSec.ifname) || 'br-lan').split('.')[0];
  let bridgeSection = '';
  let bridgePorts: string[] = [];
  for (const [secId, sec] of Object.entries(netUci)) {
    if (sec['.type'] === 'device' && text(sec.name) === lanDevName) {
      bridgeSection = secId;
      bridgePorts = toArr(sec.ports);
      break;
    }
  }

  const wanDevice = text(wanSec.device || wanSec.ifname) || text(board?.network.wan.device);
  const wanDisabled = text(wanSec.disabled) === '1';
  // Only offer bridging WAN port into `br-lan` when a DSA bridge device section exists and wanDevice is a plain physical port (not VLAN-tagged like eth0.2)
  const canBridgeWanPort = Boolean(bridgeSection && wanDevice && !wanDevice.includes('.') && !wanDevice.includes('@'));
  const wanInLanBridge = Boolean(wanDevice && bridgePorts.includes(wanDevice));

  const lanDhcpOff = text(dhcpLan.ignore) === '1';
  const firewallEnabled = rcList.firewall ? Boolean(rcList.firewall.enabled) : true;
  const odhcpdEnabled = rcList.odhcpd ? Boolean(rcList.odhcpd.enabled) : true;

  let staUplink: ApState['staUplink'] = null;
  const wanLiveUp = Boolean(ifaceDump.find((i) => i.interface === 'wan')?.up);
  for (const [id, s] of Object.entries(wifiUci)) {
    if (s['.type'] !== 'wifi-iface' || text(s.mode) !== 'sta' || text(s.disabled) === '1') continue;
    const dev = text(s.device);
    if (dev && text(wifiUci[dev]?.disabled) === '1') continue;
    const net = text(s.network) || 'lan';
    const wds = text(s.wds) === '1';
    if (net !== 'lan') {
      if (text(netUci[net]?.disabled) === '1') continue;
      const netLiveUp = Boolean(ifaceDump.find((i) => i.interface === net)?.up);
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
  const devIds = Object.entries(wifiUci).filter(([, s]) => s['.type'] === 'wifi-device').map(([id]) => id);
  const ifaceEntries = Object.entries(wifiUci).filter(([, s]) => s['.type'] === 'wifi-iface');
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
        roaming: text(s.ieee80211r) === '1',
        mobilityDomain: text(s.mobility_domain)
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
    lanIp6assign: text(lanSec.ip6assign),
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
export async function finalizeApServices(disableServices: boolean, client: UbusClient = defaultUbusClient): Promise<string[]> {
  if (!disableServices) return [];
  // Failures are returned (C-20): swallowing them left odhcpd/firewall running while the UI said AP mode.
  const warnings: string[] = [];
  for (const svc of ['odhcpd', 'firewall'] as const) {
    for (const action of ['stop', 'disable'] as const) {
      await runServiceAction(svc, action, client).catch((e) => {
        warnings.push(t('ap.serviceFailed', { service: svc, action, error: (e as Error)?.message || 'no answer' }, 'Could not {action} {service}: {error}'));
      });
    }
  }
  return warnings;
}

/**
 * Wired AP with an automatic (DHCP) address: the address the Gateway hands out is unknown until it
 * is applied, so the rollback confirmation cannot reach it and would likely time out (UNVERIFIED on
 * hardware). The screen blocks this option instead of guessing; '' when the choice is fine (C-10).
 */
export function wiredApAddressProblem(lanProto: 'static' | 'dhcp'): string {
  return lanProto === 'dhcp'
    ? t('ap.dhcpBlocked', {}, "An automatic address can't be confirmed from here, because the new address isn't known until the Gateway hands it out. Use a fixed IP address for this Access Point.")
    : '';
}

async function stageOptionalWifiSync(
  radios: ApRadioSummary[],
  ssid: string,
  encryption: string,
  key: string,
  fastRoaming: boolean,
  client: UbusClient = defaultUbusClient
) {
  if (!isSsidValid(ssid)) throw new Error(tr('apMode.wiFiNameMustBe', 'Wi-Fi name must be 1–32 bytes.'));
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
      if (ap.mobilityDomain && ap.mobilityDomain !== OLD_SHARED_CODE) vals.mobility_domain = ap.mobilityDomain;
      vals.ft_over_ds = '0';
    }
    await client.uciSet('wireless', ap.ifaceId, vals);
    // U-FT-KEYHOLDER: OpenWrt picks it per security type (see wireless.ts FT_KEY_LOCAL); an old '1' is removed.
    if (fastRoaming) await client.uciDelete('wireless', ap.ifaceId, 'ft_psk_generate_local'); // absent = fine (ignoreMissing)
    if (fastRoaming && ap.mobilityDomain === OLD_SHARED_CODE) await client.uciDelete('wireless', ap.ifaceId, 'mobility_domain');
    if (clearKey) await client.uciDelete('wireless', ap.ifaceId, 'key');
  }
}

/**
 * Save the router's current settings as its pre-Adopt backup BEFORE a Monitored AP is converted for
 * Adopted mode, so "reset to pre-Adopt backup" (switch to Monitored / Leave) can undo the conversion,
 * WAN-port bridge included. Throws (nothing changed yet) when the router cannot save it.
 */
export async function savePreAdoptBackup(client: UbusClient = defaultUbusClient): Promise<void> {
  let r: v.InferOutput<typeof MeshSnapshotReply>;
  try {
    r = await callChecked(MeshSnapshotReply, 'flux.mesh', 'save_snapshot', {}, { retries: 0 }, client);
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    throw Object.assign(
      new Error(tr('apMode.couldNotSaveABackup', 'Could not save a backup of this router\'s settings ({v}); nothing was changed.', { v: msg || 'no answer' })),
      { cause: e }
    );
  }
  if (r.ok === false || r.ok === 0) {
    throw new Error(tr('apMode.nothingWasChanged', '{v} Nothing was changed.', { v: r.message || "Could not save a backup of this router's settings" }));
  }
}

/** Stages and applies; when a step fails nothing stays behind for the next Apply of any page. */
async function undoneOnFailure(configs: string[], client: UbusClient, run: () => Promise<void>): Promise<void> {
  const dirty = Object.keys(await client.findExternalUciChanges(configs));
  if (dirty.length) {
    throw new Error(tr('apMode.pendingOutside', 'There are unsaved changes from outside Flux ({v}). Save or revert them in LuCI first.', { v: dirty.join(', ') }));
  }
  try {
    await run();
  } catch (e) {
    for (const c of configs) await client.uciRevert(c).catch(() => {});
    throw e;
  }
}

/** The MAC of the device that has `ip`, or ''. The ping only makes the router ask: a device may not answer pings. */
async function deviceAt(ip: string, client: UbusClient): Promise<string> {
  await execFile('ping', ['-c', '1', '-w', '2', ip], { timeoutMs: TIMEOUT_MS.wanPing, retries: 0 }, client).catch(() => null);
  const arp = await readFileText('/proc/net/arp', client).catch(() => '');
  const row = arp.split('\n').map((l) => l.trim().split(/\s+/)).find((c) => c[0] === ip && Number(c[2]) > 0);
  return (row?.[3] ?? '').toUpperCase();
}

type NewAddress = Pick<WiredApOpts, 'state' | 'lanProto' | 'lanIp' | 'lanNetmask' | 'lanGateway'>;

/** An access point with the address of the main router, or of any other device, takes that device off the network. */
async function refuseTakenAddress(o: NewAddress, client: UbusClient): Promise<void> {
  if (o.lanProto === 'dhcp') return;
  const ip = o.lanIp.trim();
  const gw = o.lanGateway.trim();
  if (ip === gw) throw new Error(tr('apMode.isGateway', '{ip} is the address of the main router. Give this one another address.', { ip }));
  const net = { name: '', dev: '', ip, prefix: maskToPrefix(o.lanNetmask.trim()) };
  if (gw && !inNet(gw, net)) {
    throw new Error(tr('apMode.gatewayOutside', 'The gateway {gw} is not in the same network as {ip}.', { gw, ip }));
  }
  if (isNetworkAddress(ip, net) || isBroadcast(ip, net)) {
    throw new Error(tr('apMode.notAnAddress', '{ip} cannot be the address of a router.', { ip }));
  }
  if (ip === o.state.lanIp) return;
  const mac = await deviceAt(ip, client);
  if (mac) {
    throw new Error(tr('apMode.addressTaken', 'Another device ({mac}) already uses {ip}. Choose another address.', { mac, ip }));
  }
}

/** Does the main router answer? Over a wireless bridge that proves the link. */
export async function gatewayAnswers(gw: string, client: UbusClient = defaultUbusClient, tries = 8): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    const r = await execFile('ping', ['-c', '1', '-w', '3', gw], { timeoutMs: TIMEOUT_MS.wanPing, retries: 0 }, client).catch(() => null);
    if (r?.ok) return true;
    if (i < tries - 1) await new Promise((done) => setTimeout(done, 1000));
  }
  return false;
}

/** Configure the router as a Wired Access Point ("Dumb AP") with 90s rollback safety. */
export async function applyWiredAp(opts: WiredApOpts, client: UbusClient = defaultUbusClient): Promise<void> {
  await refuseTakenAddress(opts, client);
  await undoneOnFailure(['network', 'dhcp', 'wireless', 'flux'], client, () => stageWiredAp(opts, client));
}

async function stageWiredAp(opts: WiredApOpts, client: UbusClient): Promise<void> {
  const st = opts.state;
  const dnsList = opts.lanDns.trim().split(/[\s,;]+/).filter(Boolean);

  if (opts.lanProto === 'dhcp') {
    await client.uciSet('network', 'lan', { proto: 'dhcp' });
    for (const opt of ['ipaddr', 'netmask', 'gateway', 'dns'] as const) {
      await client.uciDelete('network', 'lan', opt);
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
    if (!opts.lanGateway.trim()) await client.uciDelete('network', 'lan', 'gateway');
    if (!dnsList.length) await client.uciDelete('network', 'lan', 'dns');
  }

  // Disable WAN/WAN6 interfaces so they do not run DHCP/NAT clients
  const netAll = await getUciConfig('network', client);
  if (netAll.wan) await client.uciSet('network', 'wan', { disabled: '1' });
  if (netAll.wan6) await client.uciSet('network', 'wan6', { disabled: '1' });

  await dropWdsLoopProtection(netAll, client);

  // Optionally add WAN physical port into br-lan bridge on DSA hardware
  if (st.canBridgeWanPort && st.bridgeSection) {
    const nextPorts = opts.includeWanPort
      ? [...new Set([...st.bridgePorts, st.wanDevice])]
      : st.bridgePorts.filter((p) => p !== st.wanDevice);
    await client.uciSet('network', st.bridgeSection, { ports: nextPorts });
  }

  // Clear prefix assignment on LAN so only the Gateway routes IPv6 prefixes
  await client.uciDelete('network', 'lan', 'ip6assign');

  // Disable DHCPv4 & IPv6 RA/DHCPv6/NDP servers on LAN
  await client.uciSet('dhcp', 'lan', { ignore: '1', ra: 'disabled', dhcpv6: 'disabled', ndp: 'disabled' });

  // Remove any wireless sta uplinks when switching to wired backhaul
  const wifiAll = await getUciConfig('wireless', client);
  for (const [id, s] of Object.entries(wifiAll)) {
    if (s['.type'] === 'wifi-iface' && text(s.mode) === 'sta') {
      await client.uciDelete('wireless', id);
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

/** The loop protection that the wireless bridge switched on (its mark is `flux.wds`) goes away with the bridge. */
async function dropWdsLoopProtection(net: Record<string, UciSection>, client: UbusClient): Promise<void> {
  const mark = (await getUciConfig('flux', client).catch(noUciIfMissing)).wds;
  if (!mark) return;
  const bridge = lanBridge(net);
  if (bridge && bridge.name === text(mark.stp_dev)) {
    for (const opt of Object.keys(LOOP_PROTECTION)) await client.uciDelete('network', bridge.section, opt);
  }
  await client.uciDelete('flux', 'wds');
}

/** Configure same-subnet Wireless Bridge (WDS 4-address STA on `lan` bridge) with 90s rollback. */
export async function applyWirelessWds(opts: WirelessWdsOpts, client: UbusClient = defaultUbusClient): Promise<void> {
  if (opts.uplink.unsupported) throw new Error(opts.uplink.unsupported);
  if (!isSsidValid(opts.uplink.ssid)) throw new Error(tr('apMode.wiFiNameMustBe', 'Wi-Fi name must be 1–32 bytes.'));
  const bad = opts.uplink.locked ? keyProblem(opts.uplink.encryption, opts.uplinkKey, '?', false) : '';
  if (bad) throw new Error(bad);
  await refuseTakenAddress(opts, client);
  await undoneOnFailure(['network', 'dhcp', 'wireless', 'flux'], client, () => stageWirelessWds(opts, client));
}

async function stageWirelessWds(opts: WirelessWdsOpts, client: UbusClient): Promise<void> {
  const st = opts.state;
  const dnsList = opts.lanDns.trim().split(/[\s,;]+/).filter(Boolean);
  if (opts.lanProto === 'dhcp') {
    await client.uciSet('network', 'lan', { proto: 'dhcp' });
    for (const opt of ['ipaddr', 'netmask', 'gateway', 'dns'] as const) {
      await client.uciDelete('network', 'lan', opt);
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
  }

  const netAll = await getUciConfig('network', client);
  // The cable to the main router may still be in: with the link it would form a loop and stop the whole network.
  const bridge = lanBridge(netAll);
  if (!bridge) throw new Error(tr('apMode.noBridge', 'The LAN of this router is not a bridge, so Wi-Fi cannot be linked to it.'));
  if (!bridge.protected) {
    await client.uciSet('network', bridge.section, LOOP_PROTECTION);
    const mark = { stp_dev: bridge.name };
    if ((await getUciConfig('flux', client).catch(noUciIfMissing)).wds) await client.uciSet('flux', 'wds', mark);
    else await client.uciAdd('flux', 'wds', 'wds', mark);
  }
  if (netAll.wan) await client.uciSet('network', 'wan', { disabled: '1' });
  if (netAll.wan6) await client.uciSet('network', 'wan6', { disabled: '1' });
  await client.uciSet('dhcp', 'lan', { ignore: '1', ra: 'disabled', dhcpv6: 'disabled' });

  const wifiAll = await getUciConfig('wireless', client);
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
    await client.uciSet('wireless', st.staUplink.sectionId, staCfg);
    if (!opts.uplink.locked) await client.uciDelete('wireless', st.staUplink.sectionId, 'key');
    await client.uciDelete('wireless', st.staUplink.sectionId, 'bssid'); // it would hold on to the old network
  } else {
    // HW-55: a new station is on without disabled='0' (kept above: it turns an existing one back on).
    const { disabled: _on, ...newSta } = staCfg;
    await client.uciAdd('wireless', 'wifi-iface', nextWifiName(wifiAll), newSta);
  }

  const expectIpChange = opts.lanProto === 'dhcp' || opts.lanProto !== st.lanProto || opts.lanIp.trim() !== st.lanIp;
  await client.uciApplyRollback(90, expectIpChange);
}

/** Connect wireless uplink in Routed Repeater mode; returns what the user must know before Keep. */
export async function applyWirelessRepeater(uplink: ScanResult, key: string): Promise<string[]> {
  const { warning } = await joinNetwork(uplink, key);
  return (await checkJoin(warning)).warnings;
}

/** Default LAN IP when restoring Main Router mode: keep this router's own IP rather than adopting the upstream gateway. */
export function defaultRouterRestoreIp(state: Pick<ApState, 'lanIp' | 'lanGateway'>): string {
  return isIpv4(state.lanIp)
    ? state.lanIp.trim()
    : (isIpv4(state.lanGateway) ? state.lanGateway.trim() : DEFAULT_LAN_IP);
}

/** The services Gateway mode needs. */
export const ROUTER_SERVICES = ['firewall', 'odhcpd', 'dnsmasq'] as const;
export type RouterService = (typeof ROUTER_SERVICES)[number];

/** A router service as it was before Gateway mode; null where `rc list` did not say. */
export interface RouterSvcPrior {
  name: RouterService;
  /** Starts at boot. */
  enabled: boolean | null;
  /** Doing its job now. */
  active: boolean | null;
}

/**
 * Boot and run state of the Gateway services from `rc list` (the call Services and loadApState
 * use). fw4 `firewall` is set-up-and-exit, so rc never reports it running (see
 * services.serviceBootState): its boot state stands in for "active".
 */
export async function readRouterServicePrior(client: UbusClient = defaultUbusClient): Promise<RouterSvcPrior[]> {
  const rc = await callChecked(RcList, 'rc', 'list', {}, { retries: 0 }, client).catch(() => null);
  return ROUTER_SERVICES.map((name) => {
    const info = rc?.[name];
    const enabled = typeof info?.enabled === 'boolean' ? info.enabled : null;
    const running = typeof info?.running === 'boolean' ? info.running : null;
    return { name, enabled, active: name === 'firewall' ? enabled : running };
  });
}

/** Services Gateway mode must still enable at boot once the user keeps it. */
export function servicesToEnable(prior: readonly RouterSvcPrior[]): RouterService[] {
  return prior.filter((p) => p.enabled !== true).map((p) => p.name);
}

/** `gw_svc` hand-off query (Keep on the new address): only known service names survive. */
export function gwSvcFromQuery(value: string | null): RouterService[] {
  const known = new Set<string>(ROUTER_SERVICES);
  return [...new Set((value ?? '').split(',').filter((x) => known.has(x)))] as RouterService[];
}

const svcWarning = (service: string, action: string, e: unknown) =>
  t('ap.serviceFailed', { service, action, error: (e as Error)?.message || 'no answer' }, 'Could not {action} {service}: {error}');

/**
 * HW-54, on Keep: enable at boot the Gateway services that were not (applyRouterMode only starts
 * them, because rpcd's rollback restores UCI, not the boot state). Returns failures, never silent.
 */
export async function finalizeRouterServices(
  names: readonly RouterService[],
  client: UbusClient = defaultUbusClient
): Promise<string[]> {
  const warnings: string[] = [];
  for (const svc of names) {
    await runServiceAction(svc, 'enable', client).catch((e) => warnings.push(svcWarning(svc, 'enable', e)));
  }
  return warnings;
}

/**
 * HW-54, on Revert / timeout: stop what applyRouterMode started that was not running before; boot
 * state was never changed. Only when the router really went back (its DHCP or WAN is off again):
 * a page left behind at the old address also reaches here after a Keep on the new one.
 */
export async function revertRouterServices(
  state: Pick<ApState, 'lanDhcpOff' | 'wanDisabled'>,
  prior: readonly RouterSvcPrior[],
  client: UbusClient = defaultUbusClient
): Promise<string[]> {
  const stop = prior.filter((p) => p.active === false).map((p) => p.name);
  const unknown = prior.filter((p) => p.active === null).map((p) => p.name);
  const warnings = unknown.map((svc) =>
    tr('ap.serviceUnknownBefore', 'Could not tell whether {service} was running before; check it under Services.', {
      service: svc
    })
  );
  if (!stop.length) return warnings;
  const [dhcp, net] = await Promise.all([
    getUciConfig('dhcp', client).catch(() => null),
    getUciConfig('network', client).catch(() => null)
  ]);
  const rolledBack =
    (state.lanDhcpOff && text(dhcp?.lan?.ignore) === '1') || (state.wanDisabled && text(net?.wan?.disabled) === '1');
  if (!rolledBack) {
    // Unreadable, or Gateway mode is in place (kept elsewhere): leave the services running.
    if (!dhcp || !net) {
      for (const svc of stop) warnings.push(svcWarning(svc, 'stop', new Error(tr('ap.routerNotRead', 'the router could not be read'))));
    }
    return warnings;
  }
  for (const svc of stop) {
    await runServiceAction(svc, 'stop', client).catch((e) => warnings.push(svcWarning(svc, 'stop', e)));
  }
  return warnings;
}

/**
 * Restore standard Main Router Mode (WAN enabled, LAN DHCP + Gateway + Firewall active). HW-54:
 * services are only started here (Gateway mode works during the confirm window); enabling them at
 * boot waits for Keep (finalizeRouterServices), and Revert stops them again (revertRouterServices).
 * Returns warnings for services that did not start and the state before, for those two steps.
 */
export async function applyRouterMode(
  state: ApState,
  lanIp: string,
  lanNetmask: string,
  client: UbusClient = defaultUbusClient
): Promise<{ warnings: string[]; prior: RouterSvcPrior[] }> {
  const prior = await readRouterServicePrior(client);
  const netAll = await getUciConfig('network', client);
  // Keep a CIDR address list as a list (C-09); saveLan uses the same helper.
  const w = lanAddressWrite(netAll.lan, lanIp, lanNetmask);
  await client.uciSet('network', 'lan', { ...w.values, ip6assign: state.lanIp6assign || DEFAULT_IP6ASSIGN });
  if (w.dropNetmask) await client.uciDelete('network', 'lan', 'netmask');
  await client.uciDelete('network', 'lan', 'gateway');
  await client.uciDelete('network', 'lan', 'dns');

  // Restore WAN port out of br-lan bridge if previously bridged
  if (state.bridgeSection && state.wanDevice && state.bridgePorts.includes(state.wanDevice)) {
    const cleanPorts = state.bridgePorts.filter((p) => p !== state.wanDevice);
    await client.uciSet('network', state.bridgeSection, { ports: cleanPorts });
  }

  if (netAll.wan) await client.uciSet('network', 'wan', { disabled: '0' });
  if (netAll.wan6) await client.uciSet('network', 'wan6', { disabled: '0' });

  // AP mode set ndp=disabled and removed ip6assign: bring the router defaults back (C-08).
  await client.uciSet('dhcp', 'lan', { ignore: '0', ra: 'server', dhcpv6: 'server' });
  await client.uciDelete('dhcp', 'lan', 'ndp');

  if (state.staUplink) {
    await client.uciDelete('wireless', state.staUplink.sectionId);
  }
  await dropWdsLoopProtection(netAll, client);

  const warnings: string[] = [];
  for (const p of prior) {
    if (p.active === true) continue; // already doing its job: left alone
    await runServiceAction(p.name, 'start', client).catch((e) => warnings.push(svcWarning(p.name, 'start', e)));
  }
  const expectIpChange = state.lanProto === 'dhcp' || lanIp.trim() !== state.lanIp;
  try {
    await client.uciApplyRollback(90, expectIpChange);
  } catch (e) {
    // The router refused the change: an access point must not keep the services started for Gateway mode.
    // No answer (7, -1): it may have been applied, and then they are needed until the router undoes it.
    if (errorCode(e) !== 7 && errorCode(e) !== -1) {
      for (const p of prior.filter((x) => x.active === false)) {
        await runServiceAction(p.name, 'stop', client).catch(() => {});
      }
    }
    throw e;
  }
  return { warnings, prior };
}
