// Orchestration layer for Network Segments: batched ubus reads, feature detection,
// browser management-session detection, radio/SSID limits, and safe rollback apply.
import {
  call, callBatch, listObjects, uciChanges, uciRevert, uciApplyRollback, type BatchReq
} from './ubus';
import { fetchPendingDiffs, type DiffLine } from './uciTx';
import { startRollbackConfirm } from './confirm';
import { isIpv4, isNetmask, ip4ToInt } from './validate';
import { formatPortSpeed } from './net';
import { t } from './i18n';
import { UciConfigReply, parseReply, type InterfaceStatus, type UciSection } from './schemas';
import {
  SEG_PREFIX, extractSegmentsFromUci,
  type RadioInfo, type Segment, type UciBundle, type UciOp
} from './segmentsModel';
import {
  buildEnableVlanModeOps, detectSwitchInventory,
  type BoardJsonShape,
  type SwconfigFeatures,
  type SwitchInventory
} from './vlanAdapters';

export interface ConnectedHost {
  mac: string;
  ip: string;
  name: string;
}

export interface PortLinkState {
  link: boolean;
  speed?: string | undefined;
}

export interface SegmentsSnapshot {
  uci: UciBundle;
  inventory: SwitchInventory;
  hasIwinfo: boolean;
  hasSwconfigRpc: boolean;
  hasHostapd: boolean;
  radios: RadioInfo[];
  segments: Segment[];
  portStates: Record<string, PortLinkState>;
  mgmtIfaceName: string;
  mgmtVlanId: number | null;
  mgmtUntaggedPorts: string[];
  mgmtIp: string;
  devicesBySeg: Record<string, ConnectedHost[]>;
  /** Wired devices the bridge currently sees behind each physical port (from flux.clients). */
  portDevices: Record<string, PortDevice[]>;
  hasStagedVlanMigration: boolean;
  /** Runtime `network.interface dump` (DHCP WAN / WWAN / VPN subnets) for overlap checks (C-46). */
  ifaceDump: { interface: InterfaceStatus[] };
  warnings: string[];
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

export interface PortDevice { mac: string; ip: string; name: string }

/**
 * Map the bridge FDB (learned, non-local MACs) to physical ports, with IP from the neighbour
 * table and a name from host hints. The browser's own address is not visible through ubus, so
 * the UI warns about every device on a port it is about to move instead of guessing which is "you".
 */
export function mapPortDevices(
  clients: { available?: unknown; neighbors?: unknown; fdb?: unknown } | null | undefined,
  bridgeDevice: string,
  ports: string[],
  hostHints: Record<string, Record<string, unknown> | null | undefined> = {}
): Record<string, PortDevice[]> {
  const out: Record<string, PortDevice[]> = {};
  if (!clients || clients.available === false) return out;
  const ipByMac: Record<string, string> = {};
  for (const n of Array.isArray(clients.neighbors) ? clients.neighbors : []) {
    const mac = String(n?.mac || '').toLowerCase();
    if (mac && n?.ip && String(n.ip).includes('.') && !ipByMac[mac]) ipByMac[mac] = String(n.ip);
  }
  const portSet = new Set(ports);
  for (const f of Array.isArray(clients.fdb) ? clients.fdb : []) {
    const dev = String(f?.dev || '');
    if (f?.local || !portSet.has(dev) || (f?.master && f.master !== bridgeDevice)) continue;
    const mac = String(f?.mac || '').toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) continue;
    const list = (out[dev] ??= []);
    if (list.some((d) => d.mac === mac)) continue;
    const hint = hostHints[mac] ?? hostHints[mac.toUpperCase()] ?? null;
    list.push({ mac, ip: ipByMac[mac] || '', name: String(hint?.name || '') });
  }
  return out;
}

/** luci-rpc getNetworkDevices entry: only the link fields read here. */
type NetDevInfo = { link?: { carrier?: unknown; speed?: unknown } | null; up?: unknown } | null;

function parseNetworkDevicesPorts(netDevs: unknown): Record<string, PortLinkState> {
  const out: Record<string, PortLinkState> = {};
  if (!netDevs || typeof netDevs !== 'object') return out;
  for (const [dev, info] of Object.entries(netDevs as Record<string, NetDevInfo>)) {
    const link = info?.link?.carrier ?? info?.up;
    if (typeof link === 'boolean') {
      const spd = info?.link?.speed;
      const speed = typeof spd === 'number' && spd > 0 ? formatPortSpeed(spd) : undefined;
      out[dev] = { link, speed: speed || undefined };
    }
  }
  return out;
}

function bandFromDevice(
  cfg: Record<string, unknown> | null | undefined,
  status: { config?: Record<string, unknown> | null } | null | undefined
): { band: '24' | '5' | '6' | '?'; label: string } {
  const b = String(status?.config?.band || cfg?.band || '').toLowerCase();
  if (b === '2g' || b === '2.4g') return { band: '24', label: '2.4 GHz' };
  if (b === '5g') return { band: '5', label: '5 GHz' };
  if (b === '6g') return { band: '6', label: '6 GHz' };
  const ch = Number(status?.config?.channel || cfg?.channel || 0);
  if (ch >= 1 && ch <= 14) return { band: '24', label: '2.4 GHz' };
  if (ch >= 32) return { band: '5', label: '5 GHz' };
  return { band: '?', label: 'Wi-Fi' };
}

function ipInSubnet(ip: string, gw: string, mask: string): boolean {
  if (!isIpv4(ip) || !isIpv4(gw) || !isNetmask(mask)) return false;
  const m = ip4ToInt(mask);
  return (ip4ToInt(ip) & m) === (ip4ToInt(gw) & m);
}

/** Load all UCI configs, board/switch metadata, radio limits, and active devices in minimal batches. */
export async function loadSegmentsSnapshot(editingSlug?: string): Promise<SegmentsSnapshot> {
  const warnings: string[] = [];
  const objs = await listObjects().catch(() => ({} as Record<string, Record<string, unknown>>));
  const hasIwinfo = Boolean(objs['iwinfo']);
  const hasSwconfigRpc = Boolean(objs['luci'] && 'getSwconfigFeatures' in objs['luci']);
  const hasHostapd = Object.keys(objs).some((k) => k.startsWith('hostapd.'));

  const batch: BatchReq[] = [
    { object: 'uci', method: 'get', params: { config: 'network' } },
    { object: 'uci', method: 'get', params: { config: 'dhcp' } },
    { object: 'uci', method: 'get', params: { config: 'wireless' } },
    { object: 'uci', method: 'get', params: { config: 'firewall' } },
    { object: 'luci-rpc', method: 'getBoardJSON', params: {} },
    { object: 'luci-rpc', method: 'getNetworkDevices', params: {} },
    { object: 'luci-rpc', method: 'getDHCPLeases', params: {} },
    { object: 'luci-rpc', method: 'getHostHints', params: {} },
    { object: 'network.interface', method: 'dump', params: {} },
    { object: 'network.wireless', method: 'status', params: {} },
    { object: 'luci-rpc', method: 'getWirelessDevices', params: {} },
    { object: 'uci', method: 'changes', params: {} },
    { object: 'flux.clients', method: 'get', params: {} }
  ];
  if (hasIwinfo) {
    batch.push({ object: 'iwinfo', method: 'devices', params: {} });
  }

  const res = await callBatch(batch);
  const val = (i: number): unknown => (res[i]?.ok ? res[i].data : null);
  // Router JSON, unvalidated: a plain object (as the optional-unknown shape T) or undefined; arrays likewise.
  const objAt = <T>(i: number): T | undefined => {
    const v = val(i);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : undefined;
  };
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  // A failed read must not look like "no segments": editing from that picture would add duplicates
  // (C-50). Only a missing config file (ubus NOT_FOUND = 4, e.g. no wireless) counts as empty.
  [0, 1, 2, 3].forEach((i) => {
    const r = res[i];
    if (r && !r.ok && (i === 0 || r.error?.code !== 4)) {
      throw new Error(t('segments.loadFailed', { config: ['network', 'dhcp', 'wireless', 'firewall'][i] ?? '' },
        'Could not read the {config} configuration from the router. Try again.'));
    }
  });

  // A garbled reply fails too (C-50); only a missing config (checked above) reads as empty.
  const uciOf = (i: number) => (res[i]?.ok ? parseReply(UciConfigReply, res[i].data, 'uci.get').values : {});
  const uci: UciBundle = { network: uciOf(0), dhcp: uciOf(1), wireless: uciOf(2), firewall: uciOf(3) };
  const boardJson = objAt<BoardJsonShape>(4) ?? {};
  const netDevs = val(5) ?? {};
  const leasesReply = objAt<{ dhcp_leases?: unknown; leases?: unknown }>(6);
  const leasesRaw = arr<{ ipaddr?: unknown; macaddr?: unknown; hostname?: unknown } | null>(
    leasesReply?.dhcp_leases ?? leasesReply?.leases
  );
  const hostHints = objAt<Record<string, Record<string, unknown> | null>>(7) ?? {};
  const ifaceDump = arr<InterfaceStatus>(objAt<{ interface?: unknown }>(8)?.interface);
  type RadioStatus = { config?: Record<string, unknown> | null; interfaces?: Array<{ ifname?: string }> } | undefined;
  const wirelessStatus =
    objAt<Record<string, RadioStatus>>(9) ?? objAt<Record<string, RadioStatus>>(10) ?? {};
  const rawChanges = objAt<{ changes?: unknown }>(11)?.changes;
  const netChanges: unknown[][] = Array.isArray(rawChanges)
    ? rawChanges
    : arr<unknown[]>((rawChanges as { network?: unknown } | null | undefined)?.network);
  const fluxClients = objAt<{ available?: unknown; neighbors?: unknown; fdb?: unknown }>(12);
  const iwDevices: string[] = hasIwinfo ? arr<unknown>(objAt<{ devices?: unknown }>(13)?.devices).map(String) : [];

  // Clean up orphaned Enable-VLAN-Mode preview stages left by modal interruption/HMR
  let hasStagedVlanMigration = false;
  if (Array.isArray(netChanges) && netChanges.some((e) => Array.isArray(e) && e[1] === 'lan_vlan_1')) {
    const onlyMigrationPreview = netChanges.every(
      (e) =>
        Array.isArray(e) &&
        (e[1] === 'lan_vlan_1' || (e[0] === 'set' && e[1] === 'lan' && e[2] === 'device'))
    );
    if (onlyMigrationPreview) {
      await uciRevert('network').catch(() => {});
      const freshNet = await call<{ values?: Record<string, UciSection> }>('uci', 'get', { config: 'network' }).catch(() => null);
      if (freshNet?.values) uci.network = freshNet.values;
    } else {
      hasStagedVlanMigration = true;
    }
  }

  let inventory = detectSwitchInventory(boardJson, uci.network);
  const portStates = parseNetworkDevicesPorts(netDevs);

  // VERIFY: On swconfig hardware, confirm getSwconfigFeatures / getSwconfigPortState shapes:
  // curl -sk -X POST http://192.168.1.1/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["<SID>","luci","getSwconfigFeatures",{"switch":"switch0"}]}'
  // curl -sk -X POST http://192.168.1.1/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["<SID>","luci","getSwconfigPortState",{"switch":"switch0"}]}'
  if (inventory.model === 'swconfig' && hasSwconfigRpc) {
    const swRes = await callBatch([
      { object: 'luci', method: 'getSwconfigFeatures', params: { switch: inventory.switchName } },
      { object: 'luci', method: 'getSwconfigPortState', params: { switch: inventory.switchName } }
    ]).catch(() => []);
    const swFeat = (swRes[0]?.ok ? swRes[0].data : undefined) as SwconfigFeatures | undefined;
    const swPorts = (swRes[1]?.ok ? swRes[1].data : undefined) as { result?: unknown } | undefined;
    if (swFeat) inventory = detectSwitchInventory(boardJson, uci.network, swFeat);
    if (Array.isArray(swPorts?.result)) {
      for (const p of swPorts.result) {
        if (p?.port != null) {
          portStates[String(p.port)] = {
            link: Boolean(p.link),
            speed: p.speed ? (formatPortSpeed(p.speed) || String(p.speed)) : undefined
          };
        }
      }
    }
  }

  // VERIFY: Multi-SSID cap per phy/device via iwinfo.info (max_ap / mbssid_support vary by driver):
  // curl -sk -X POST http://192.168.1.1/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["<SID>","iwinfo","info",{"device":"phy0-ap0"}]}'
  const iwInfoByDev: Record<string, { max_ap?: unknown; mbssid_support?: unknown } | null | undefined> = {};
  if (hasIwinfo && iwDevices.length) {
    const infoBatch: BatchReq[] = iwDevices.slice(0, 6).map((d) => ({
      object: 'iwinfo',
      method: 'info',
      params: { device: d }
    }));
    const iwRes = await callBatch(infoBatch).catch(() => []);
    iwDevices.slice(0, 6).forEach((d, idx) => {
      if (iwRes[idx]?.ok) iwInfoByDev[d] = iwRes[idx].data as { max_ap?: unknown; mbssid_support?: unknown } | null;
    });
  }

  // Detect management interface + IP used by the browser session
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  let mgmtIfaceName = inventory.mainLanIface || 'lan';
  let mgmtIp = '';
  for (const ifc of ifaceDump) {
    const addrs: ({ address?: unknown } | null)[] = ifc?.['ipv4-address'] ?? [];
    const hit = addrs.find((a) => a?.address === host);
    if (hit) {
      mgmtIfaceName = String(ifc.interface || mgmtIfaceName);
      mgmtIp = String(hit.address);
      break;
    }
  }
  if (!mgmtIp) {
    const lanDump = ifaceDump.find((ifc: InterfaceStatus | null) => ifc?.interface === mgmtIfaceName);
    mgmtIp = String(lanDump?.['ipv4-address']?.[0]?.address || text(uci.network?.[mgmtIfaceName]?.ipaddr) || '');
  }

  // Recompute mgmtVlanId from the detected mgmt interface if it differs from 'lan'
  const mgmtNetDev = text(uci.network?.[mgmtIfaceName]?.device || uci.network?.[mgmtIfaceName]?.ifname);
  const mgmtVm = mgmtNetDev.match(/\.(\d+)$/);
  const mgmtVlanId = mgmtVm?.[1] ? +mgmtVm[1] : inventory.mgmtVlanId;
  const mgmtRow = inventory.vlanRows.find((r) => mgmtVlanId !== null && r.vlan === mgmtVlanId);
  const mgmtUntaggedPorts = mgmtRow
    ? Object.entries(mgmtRow.ports).filter(([, m]) => m === 'untagged').map(([p]) => p)
    : [...inventory.mainLanPorts];

  // Collect wireless radios + current SSID usage outside the edited segment
  const radios: RadioInfo[] = [];
  // SSIDs of the edited segment = wifi-ifaces attached to its interface (exact, not a name prefix).
  const editIface = editingSlug ? `${SEG_PREFIX}${editingSlug}` : '';
  const ifacesEntries = Object.entries(uci.wireless ?? {}).filter(([, s]) => s?.['.type'] === 'wifi-iface');

  for (const [rid, rs] of Object.entries(uci.wireless ?? {})) {
    if (rs?.['.type'] !== 'wifi-device') continue;
    const st = wirelessStatus?.[rid];
    const { band, label } = bandFromDevice(rs, st);
    const upIfaces = st?.interfaces ?? [];
    const firstIfname: string = upIfaces[0]?.ifname || '';
    const iw = (firstIfname && iwInfoByDev[firstIfname]) || iwInfoByDev[rid];
    const detectedMax = Number(iw?.max_ap ?? iw?.mbssid_support ?? 0);
    const maxSsids = detectedMax >= 2 && detectedMax <= 16 ? detectedMax : 4;
    const existingOtherSsids = ifacesEntries.filter(([, ws]) => {
      if (text(ws?.device) !== rid) return false;
      if (editIface && String(ws?.network ?? '').split(/\s+/).includes(editIface)) return false;
      return true;
    }).length;
    radios.push({ id: rid, bandLabel: label, band, maxSsids, existingOtherSsids });
  }

  const segments = extractSegmentsFromUci(uci, inventory.vlanRows);

  // Attribute active leases + host hints to each segment subnet
  const devicesBySeg: Record<string, ConnectedHost[]> = {};
  for (const seg of segments) {
    const seen = new Set<string>();
    const list: ConnectedHost[] = [];
    for (const l of leasesRaw) {
      const ip = String(l?.ipaddr || '');
      const mac = String(l?.macaddr || '').toUpperCase();
      if (!ip || !ipInSubnet(ip, seg.gatewayIp, seg.netmask)) continue;
      if (mac && seen.has(mac)) continue;
      if (mac) seen.add(mac);
      const hintName = mac && hostHints?.[mac]?.name;
      list.push({ mac, ip, name: String(l?.hostname || hintName || ip) });
    }
    for (const [macRaw, info] of Object.entries(hostHints ?? {})) {
      const mac = macRaw.toUpperCase();
      if (seen.has(mac)) continue;
      const ip = Array.isArray(info?.ipaddrs) ? String(info.ipaddrs[0] || '') : '';
      if (!ip || !ipInSubnet(ip, seg.gatewayIp, seg.netmask)) continue;
      seen.add(mac);
      list.push({ mac, ip, name: String(info?.name || ip) });
    }
    devicesBySeg[seg.slug] = list;
  }

  if (!radios.length) warnings.push('No Wi-Fi radios detected; wired-only segments are still available.');
  if (inventory.model === 'none') {
    warnings.push('No hardware switch VLAN support detected; port assignment is hidden (SSID-only segments).');
  }

  return {
    uci,
    inventory,
    hasIwinfo,
    hasSwconfigRpc,
    hasHostapd,
    radios,
    segments,
    portStates,
    mgmtIfaceName,
    mgmtVlanId,
    mgmtUntaggedPorts,
    mgmtIp,
    devicesBySeg,
    portDevices: mapPortDevices(fluxClients, inventory.bridgeDevice, inventory.lanPorts, hostHints),
    hasStagedVlanMigration,
    ifaceDump: { interface: Array.isArray(ifaceDump) ? ifaceDump : [] },
    warnings
  };
}

/** Execute a list of UCI staging operations via one ubus batch. */
export async function stageUciOps(ops: UciOp[]): Promise<void> {
  if (!ops.length) return;
  const reqs: BatchReq[] = ops.map((o) => {
    if (o.op === 'add') {
      return {
        object: 'uci',
        method: 'add',
        params: { config: o.config, type: o.type, ...(o.name ? { name: o.name } : {}), values: o.values ?? {} }
      };
    }
    if (o.op === 'set') {
      return {
        object: 'uci',
        method: 'set',
        params: { config: o.config, section: o.section, values: o.values ?? {} }
      };
    }
    return {
      object: 'uci',
      method: 'delete',
      params: { config: o.config, section: o.section, ...(o.option ? { option: o.option } : {}) }
    };
  });

  const results = await callBatch(reqs);
  // rpcd answers UBUS_STATUS_NOT_FOUND (4) when deleting an option/section that is already gone
  // (verified on 25.12.6). For a delete that is the desired end state, not a failure.
  const failed = results.find((r, i) => !r.ok && !(ops[i]?.op === 'delete' && r.error?.code === 4));
  if (failed && !failed.ok) {
    throw failed.error;
  }
}

/** Discard any staged (unapplied) changes across segment-managed UCI configs. */
export async function discardSegmentStagedChanges(): Promise<void> {
  for (const cfg of ['wireless', 'firewall', 'dhcp', 'network'] as const) {
    await uciRevert(cfg).catch(() => {});
  }
}

/**
 * Refuse to start a segment change while ANY edit is staged (from another screen or LuCI): the
 * discard that used to follow would silently drop those edits (C-44). Throws a clear message.
 */
export async function ensureNoOtherStagedChanges(): Promise<void> {
  const res = await uciChanges();
  const raw: unknown = res?.changes;
  const cfgs = Array.isArray(raw)
    ? (raw.length ? ['?'] : [])
    : Object.entries((raw ?? {}) as Record<string, unknown>).filter(([, v]) => Array.isArray(v) && v.length).map(([k]) => k);
  if (cfgs.length) {
    throw new Error(t('segments.stagedElsewhere', { configs: cfgs.join(', ') },
      'Other changes are waiting to be applied ({configs}). Apply or discard them in Review changes first, then try again.'));
  }
}

/** Fetch current raw uci.changes map and formatted DiffLine list. */
export async function previewStagedChanges(): Promise<{ raw: Record<string, unknown[][]>; lines: DiffLine[] }> {
  const [rawRes, lines] = await Promise.all([uciChanges().catch(() => ({ changes: {} })), fetchPendingDiffs()]);
  return { raw: rawRes?.changes ?? {}, lines };
}

/**
 * Apply staged network/firewall/wireless/dhcp changes with auto-rollback protection.
 * The router's rollback timer must outlast the on-screen countdown, otherwise pressing Keep in the
 * last seconds races the router's own revert. Router: timeoutSec; UI: timeoutSec - 10.
 */
export async function applyWithRollback(
  label = 'Network Segments update',
  timeoutSec = 60,
  opts: { onKeep?: () => void; onRevert?: () => void; configs?: string[] } = {}
): Promise<void> {
  const routerSec = Math.max(30, timeoutSec);
  await uciApplyRollback(routerSec);
  startRollbackConfirm(label, {
    timeout: routerSec - 10,
    configs: opts.configs ?? ['network', 'dhcp', 'wireless', 'firewall'],
    ...(opts.onKeep && { onKeep: opts.onKeep }),
    ...(opts.onRevert && { onRevert: opts.onRevert })
  });
}

/** Stage flat `br-lan` -> `br-lan.1` VLAN-mode migration ops and return diff preview. */
export async function stageVlanMigration(inv: SwitchInventory): Promise<DiffLine[]> {
  const ops = buildEnableVlanModeOps(inv);
  await stageUciOps(ops);
  return fetchPendingDiffs();
}
