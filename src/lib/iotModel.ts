// Pure IoT Wi-Fi UCI state parser and non-overlapping subnet/policy planners.
// Zero ubus/store imports so unit tests run directly under Node.
import { DEFAULT_NETMASK } from './defaults';
import { findSubnetClash, suggestFreeSubnet, type UciBundle } from './segmentsModel';
import type { WBand } from './wireless';
import type { InterfaceStatus, UciSection } from './schemas';

export interface IotNet {
  ifaceId: string;
  ssid: string;
  key: string;
  encryption: string;
  disabled: boolean;
  isolate: boolean;
  device: string;
  band: WBand;
  bandLabel: string;
}

export interface IotPolicy {
  zoneId: string;
  zoneName: string;
  subnetIp: string;
  netmask: string;
  dhcpStart: string;
  dhcpLimit: string;
  dhcpDisabled: boolean;
  subnetClash: string;
  suggestedFreeIp: string;
  allowWan: boolean;
  allowLanToIot: boolean;
}

export interface IotSnapshot {
  nets: IotNet[];
  policy: IotPolicy;
  hasMissing5gRadio: boolean;
  missing5gDeviceId: string;
}

const truthy = (v: unknown): boolean => v === '1' || v === 1 || v === true;

function asArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

function isForwardingEnabled(s: UciSection): boolean {
  return s?.enabled === undefined || truthy(s.enabled);
}

/** Pick an unused /24 subnet relative to the router's main LAN (never overlapping UCI or runtime interfaces). */
export function pickFreeIotSubnet(
  networkValues: Record<string, UciSection> | null | undefined,
  ifaceDump?: { interface?: InterfaceStatus[] } | null
): string {
  const bundle: UciBundle = {
    network: networkValues ?? {},
    dhcp: {},
    wireless: {},
    firewall: {}
  };
  return suggestFreeSubnet(bundle, 3, ifaceDump);
}

/** True when a wifi-iface section belongs to the `iot` network. */
export function isIotWifiIface(section: UciSection | null | undefined): boolean {
  if (!section || section['.type'] !== 'wifi-iface') return false;
  const mode = String(section.mode ?? 'ap');
  if (mode && mode !== 'ap') return false;
  const nets = asArray(section.network);
  // By network only (C-32): an SSID that merely has "IoT" in its name may sit on the main LAN.
  return nets.some((n) => n === 'iot' || n.startsWith('iot_'));
}

/** Parse current `iot` Wi-Fi interfaces and firewall policy from UCI bundles. */
export function parseIotSnapshot(input: {
  wirelessValues: Record<string, UciSection> | null | undefined;
  networkValues: Record<string, UciSection> | null | undefined;
  dhcpValues?: Record<string, UciSection> | null;
  firewallValues: Record<string, UciSection> | null | undefined;
  ifaceDump?: { interface?: InterfaceStatus[] } | null;
  radios: { id: string; band: WBand; bandLabel: string }[];
}): IotSnapshot {
  const bandByDev: Record<string, { band: WBand; label: string }> = {};
  for (const r of input.radios) bandByDev[r.id] = { band: r.band, label: r.bandLabel };

  const wl = input.wirelessValues ?? {};
  const nets: IotNet[] = [];
  for (const [name, s] of Object.entries(wl)) {
    if (!isIotWifiIface(s)) continue;
    const dev = String(s.device ?? '');
    nets.push({
      ifaceId: name,
      ssid: String(s.ssid ?? ''),
      key: String(s.key ?? ''),
      encryption: String(s.encryption ?? 'psk2'),
      disabled: truthy(s.disabled),
      isolate: s.isolate === undefined ? true : truthy(s.isolate),
      device: dev,
      band: bandByDev[dev]?.band ?? '?',
      bandLabel: bandByDev[dev]?.label ?? 'Wi-Fi'
    });
  }

  const order: Record<WBand, number> = { '24': 0, '5': 1, '6': 2, '?': 3 };
  nets.sort((a, b) => order[a.band] - order[b.band] || a.ifaceId.localeCompare(b.ifaceId));

  const netCfg = input.networkValues ?? {};
  const iotIface = netCfg.iot;
  const rawIp = typeof iotIface?.ipaddr === 'string' ? iotIface.ipaddr.split('/')[0]!.trim() : '';
  const suggestedFreeIp = pickFreeIotSubnet(netCfg, input.ifaceDump);
  const subnetIp = rawIp || suggestedFreeIp;
  const rawMask = typeof iotIface?.netmask === 'string' && iotIface.netmask.trim() ? iotIface.netmask.trim() : DEFAULT_NETMASK;
  const dhcpCfg = input.dhcpValues ?? {};
  const iotDhcp =
    dhcpCfg.iot ??
    Object.values(dhcpCfg).find((d) => d?.['.type'] === 'dhcp' && String(d?.interface ?? '') === 'iot');
  const dhcpStart = String(iotDhcp?.start ?? '100');
  const dhcpLimit = String(iotDhcp?.limit ?? '150');
  const dhcpDisabled = truthy(iotDhcp?.ignore);
  const clash = rawIp
    ? findSubnetClash(rawIp, rawMask, { network: netCfg, dhcp: {}, wireless: {}, firewall: {} }, 'iot', input.ifaceDump)
    : null;
  const subnetClash = clash ? `${clash.source} (${clash.ip})` : '';

  const fw = input.firewallValues ?? {};
  let zoneId = 'iot';
  let zoneName = 'iot';
  for (const [id, s] of Object.entries(fw)) {
    if (s?.['.type'] !== 'zone') continue;
    const zn = String(s.name ?? id);
    const zoneNets = asArray(s.network);
    if (id === 'iot' || zn === 'iot' || zoneNets.includes('iot')) {
      zoneId = id;
      zoneName = zn;
      break;
    }
  }

  let allowWan = false;
  let allowLanToIot = false;
  for (const s of Object.values(fw)) {
    if (s?.['.type'] !== 'forwarding' || !isForwardingEnabled(s)) continue;
    if (String(s.src ?? '') === zoneName && String(s.dest ?? '') === 'wan') allowWan = true;
    if (String(s.src ?? '') === 'lan' && String(s.dest ?? '') === zoneName) allowLanToIot = true;
  }

  const used5g = nets.some((n) => n.band === '5');
  const radio5g = input.radios.find((r) => r.band === '5');

  return {
    nets,
    policy: {
      zoneId,
      zoneName,
      subnetIp,
      netmask: rawMask,
      dhcpStart,
      dhcpLimit,
      dhcpDisabled,
      subnetClash,
      suggestedFreeIp,
      allowWan,
      allowLanToIot
    },
    hasMissing5gRadio: Boolean(nets.length && !used5g && radio5g),
    missing5gDeviceId: !used5g && radio5g ? radio5g.id : ''
  };
}

/** Decide which radios should be enabled when using the master IoT Wi-Fi switch. */
export function selectMasterToggleTargets(nets: IotNet[], enabled: boolean): { ifaceId: string; disabled: '0' | '1' }[] {
  if (!enabled) {
    return nets.map((n) => ({ ifaceId: n.ifaceId, disabled: '1' }));
  }
  const has24 = nets.some((n) => n.band === '24');
  if (!has24) {
    return nets.map((n) => ({ ifaceId: n.ifaceId, disabled: '0' }));
  }
  // Master ON enables 2.4 GHz (and preserves user's optional 5 GHz state instead of turning 5 GHz on unexpectedly).
  return nets
    .filter((n) => n.band === '24')
    .map((n) => ({ ifaceId: n.ifaceId, disabled: '0' }));
}
