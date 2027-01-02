// Pure domain model, seg_ ownership helpers, validators, and UCI <-> Segment mappers.
// Zero ubus I/O here so every rule and mapper is 100% unit-testable.
import { DEFAULT_NETMASK, OPENWRT_LAN_IP, SEGMENT_DEFAULT_GW, SEGMENT_FALLBACK_GW } from './defaults';
import { badDhcpDns, dhcpDnsList, isIpv4, isLeaseTime, isNetmask, isIntIn, isSsidValid, passwordProblem, subnetsOverlap, ip4ToInt, maskToPrefix } from './validate';
import type { InterfaceStatus, UciSection } from './schemas';
import { tr } from './i18n';

export type SegmentPreset = 'guest' | 'iot' | 'kids' | 'cameras' | 'servers' | 'custom';
export type InterSegmentPolicy = 'none' | 'lan_to_seg' | 'full';
export type WifiEncryption = 'psk2' | 'sae' | 'sae-mixed' | 'sae-compat' | 'psk-mixed' | 'psk' | 'owe' | 'none';
export type PortMode = 'off' | 'untagged' | 'tagged';

export interface SegmentSsid {
  ssid: string;
  encryption: WifiEncryption;
  key: string;
  radios: string[]; // wifi-device names (e.g. ['radio0', 'radio1'])
  hidden: boolean;
  isolate: boolean;
  ieee80211w: '0' | '1' | '2';
}

export interface Segment {
  slug: string;       // <= 11 chars; UCI names use `seg_${slug}` (<= 15 chars for IFNAMSIZ)
  name: string;
  preset: SegmentPreset;
  vlanId: number | null;
  gatewayIp: string;
  netmask: string;
  dhcpEnabled: boolean;
  dhcpStart: number;
  dhcpLimit: number;
  dhcpLeasetime: string;
  dhcpDns: string;
  internetAccess: boolean;
  interSegment: InterSegmentPolicy;
  routerAdmin: boolean;
  wifiIsolate: boolean;
  ssids: SegmentSsid[];
  ports: Record<string, PortMode>;
  /** fw4 zone name in use (kept for legacy segments whose valid zone name predates seg_<slug>). */
  zoneName?: string | undefined;
  /** Set when the router config for this segment is broken and Repair would rewrite it. */
  needsRepair?: string | undefined;
}

export interface UciBundle {
  network: Record<string, UciSection>;
  dhcp: Record<string, UciSection>;
  wireless: Record<string, UciSection>;
  firewall: Record<string, UciSection>;
}

export interface VlanRowLike {
  sectionId: string;
  vlan: number;
  ports: Record<string, PortMode>;
  managed: boolean;
}

export interface RadioInfo {
  id: string;
  bandLabel: string;
  band: '24' | '5' | '6' | '?';
  maxSsids: number;
  existingOtherSsids: number;
}

export interface UciOp {
  op: 'set' | 'add' | 'delete';
  config: 'network' | 'dhcp' | 'wireless' | 'firewall';
  section?: string;
  type?: string;
  name?: string;
  option?: string;
  values?: Record<string, unknown>;
}

export const SEG_PREFIX = 'seg_';
/** The internal ID (slug) is derived from the name and limited to 11 chars (seg_ + 11 = 15 = IFNAMSIZ),
 *  so the name shares the same limit: two names can never shorten to the same ID unnoticed. */
export const SEGMENT_NAME_MAX = 11;

export function toSlug(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return (s || 'net').slice(0, 11).replace(/_+$/g, '') || 'net';
}

export function isOwnedSection(id: string): boolean {
  return id.startsWith(SEG_PREFIX);
}

export function segIfaceName(slug: string): string { return `${SEG_PREFIX}${slug}`; }
export function segVlanSection(slug: string): string { return `${SEG_PREFIX}${slug}_vlan`; }
/** fw4 zone name: an identifier (never the display name, which may contain spaces). */
export function segZoneName(slug: string): string { return `${SEG_PREFIX}${slug}`; }
/** UCI `config device` section for a segment without a VLAN (Wi-Fi only). */
export function segDeviceSection(slug: string): string { return `${SEG_PREFIX}${slug}_dev`; }
/** Linux bridge name for a segment without a VLAN: 'brs-' + slug (<= 15 chars = IFNAMSIZ). */
export function segBridgeName(slug: string): string { return `brs-${slug}`; }
/** fw4 skips zones whose name is not an identifier (verified on 25.12.6: "skipped due to invalid options"). */
export function isValidZoneName(name: string): boolean {
  return /^[A-Za-z0-9_]{1,15}$/.test(name);
}
/** All firewall section ids a segment owns (exact names, never a prefix match). */
function segFirewallIds(slug: string): string[] {
  return [segZoneName(slug), segFwdWanName(slug), segFwdLanName(slug), segFwdBothName(slug),
    segRuleDhcpName(slug), segRuleDnsName(slug), segRuleAdminName(slug)];
}
/** Another segment whose internal names meet the ones of `slug`: "x_lan" and the way "x" to the main network. */
export function sharesIds(slug: string, others: readonly string[]): string | undefined {
  const ids = (s: string) => [segIfaceName(s), segVlanSection(s), segDeviceSection(s), ...segFirewallIds(s)];
  const mine = new Set(ids(slug));
  return others.find((o) => o !== slug && ids(o).some((id) => mine.has(id)));
}
export function segFwdWanName(slug: string): string { return `${SEG_PREFIX}${slug}_wan`; }
export function segFwdLanName(slug: string): string { return `${SEG_PREFIX}${slug}_lan`; }
export function segFwdBothName(slug: string): string { return `${SEG_PREFIX}${slug}_to_lan`; }
export function segRuleDhcpName(slug: string): string { return `${SEG_PREFIX}${slug}_dhcp`; }
export function segRuleDnsName(slug: string): string { return `${SEG_PREFIX}${slug}_dns`; }
export function segRuleAdminName(slug: string): string { return `${SEG_PREFIX}${slug}_admin`; }
export function segSsidSection(slug: string, radio: string, idx: number): string {
  return `${SEG_PREFIX}${slug}_${radio}_${idx}`.replace(/[^a-zA-Z0-9_]/g, '_');
}

export const PRESET_DEFAULTS: Record<SegmentPreset, {
  label: string;
  desc: string;
  internetAccess: boolean;
  interSegment: InterSegmentPolicy;
  routerAdmin: boolean;
  wifiIsolate: boolean;
  suggestedVlan: number;
}> = {
  guest: {
    label: 'Guest',
    desc: 'Visitors get internet access only, isolated from your devices and each other.',
    internetAccess: true, interSegment: 'none', routerAdmin: false, wifiIsolate: true, suggestedVlan: 10
  },
  iot: {
    label: 'IoT',
    desc: 'Smart plugs, TVs, and appliances. Your main devices can reach them, not vice versa.',
    internetAccess: true, interSegment: 'lan_to_seg', routerAdmin: false, wifiIsolate: false, suggestedVlan: 20
  },
  kids: {
    label: 'Kids',
    desc: 'Safe internet access isolated from work computers and router admin.',
    internetAccess: true, interSegment: 'none', routerAdmin: false, wifiIsolate: false, suggestedVlan: 30
  },
  cameras: {
    label: 'Cameras',
    desc: 'No internet access (local NVR only); reachable from your main network.',
    internetAccess: false, interSegment: 'lan_to_seg', routerAdmin: false, wifiIsolate: true, suggestedVlan: 40
  },
  servers: {
    label: 'Servers',
    desc: 'Homelab / NAS network with controlled access from main LAN.',
    internetAccess: true, interSegment: 'lan_to_seg', routerAdmin: false, wifiIsolate: false, suggestedVlan: 50
  },
  custom: {
    label: 'Custom',
    desc: 'Start with balanced isolation defaults and tailor every policy.',
    internetAccess: true, interSegment: 'none', routerAdmin: false, wifiIsolate: false, suggestedVlan: 60
  }
};

export const WIFI_ENC_LABELS: { value: WifiEncryption; label: string }[] = [
  { value: 'psk2', label: 'WPA2-PSK (strong security)' },
  { value: 'sae', label: 'WPA3-SAE (strong security)' },
  { value: 'sae-mixed', label: 'WPA2-PSK/WPA3-SAE Mixed Mode (strong security) — Recommended' },
  { value: 'sae-compat', label: 'WPA2-PSK/WPA3-SAE Compatibility Mode (strong security)' },
  { value: 'psk-mixed', label: 'WPA-PSK/WPA2-PSK Mixed Mode (medium security)' },
  { value: 'psk', label: 'WPA-PSK (weak security)' },
  { value: 'owe', label: 'OWE (open network)' },
  { value: 'none', label: 'No Encryption (open network)' }
];

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
const toArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v.trim() ? v.trim().split(/\s+/) : [];

/** Collect every existing UCI section belonging to `seg_<slug>*` across all 4 configs. */
export function collectOwnedSections(slug: string, uci: UciBundle): Record<keyof UciBundle, string[]> {
  // Exact names only: a prefix match on `seg_<slug>_` would also claim sections of another segment
  // whose slug starts with this one (e.g. "kids" vs "kids_room") and delete them on edit/remove.
  const iface = segIfaceName(slug);
  const netOwned = new Set([iface, segVlanSection(slug), segDeviceSection(slug)]);
  const netIds = Object.keys(uci.network).filter((id) => netOwned.has(id));
  const dhcpIds = Object.keys(uci.dhcp).filter((id) => id === iface || text(uci.dhcp[id]?.interface) === iface);
  const wifiIds = Object.keys(uci.wireless).filter(
    (id) => uci.wireless[id]?.['.type'] === 'wifi-iface' && toArr(uci.wireless[id]?.network).includes(iface)
  );
  const fwOwned = new Set(segFirewallIds(slug));
  const fwIds = Object.keys(uci.firewall).filter((id) => fwOwned.has(id));
  return { network: netIds, dhcp: dhcpIds, wireless: wifiIds, firewall: fwIds };
}

/**
 * The firewall zones segments forward to/from: the zone that holds the main `lan` interface and the
 * masquerading (WAN) zone, so renamed zones keep working. Falls back to the OpenWrt defaults.
 */
export function resolveForwardZones(uci: UciBundle): { lan: string; wan: string } {
  let lan = '';
  let wan = '';
  for (const [id, z] of Object.entries(uci.firewall ?? {}) as [string, Record<string, unknown> | undefined][]) {
    if (z?.['.type'] !== 'zone' || isOwnedSection(id)) continue;
    const name = text(z.name);
    if (!name) continue;
    if (!wan && text(z.masq) === '1') wan = name;
    if (!lan && toArr(z.network).includes('lan')) lan = name;
  }
  return { lan: lan || 'lan', wan: wan || 'wan' };
}

/** The zone name a segment should use: keep a valid legacy name, otherwise seg_<slug>. */
export function resolveZoneName(seg: Pick<Segment, 'slug' | 'zoneName'>): string {
  return seg.zoneName && isValidZoneName(seg.zoneName) ? seg.zoneName : segZoneName(seg.slug);
}

/** Suggest the next unused VLAN ID (preferring preset's suggested tens digit). */
export function suggestFreeVlan(usedVlans: number[], preferred = 10): number {
  const used = new Set(usedVlans);
  for (let v = preferred; v <= 4090; v += 10) if (!used.has(v)) return v;
  for (let v = 2; v <= 4094; v++) if (!used.has(v)) return v;
  return 100;
}

function intToIp4(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

function rfc1918Container(ipInt: number): { start: number; end: number } | null {
  if (((ipInt & 0xff000000) >>> 0) === 0x0a000000) return { start: 0x0a000000, end: 0x0affffff }; // 10.0.0.0/8
  if (((ipInt & 0xfff00000) >>> 0) === 0xac100000) return { start: 0xac100000, end: 0xac1fffff }; // 172.16.0.0/12
  if (((ipInt & 0xffff0000) >>> 0) === 0xc0a80000) return { start: 0xc0a80000, end: 0xc0a8ffff }; // 192.168.0.0/16
  return null;
}

function resolveLanSubnet(
  uci: UciBundle,
  ifaceDump?: { interface?: InterfaceStatus[] } | null
): { ip: string; mask: string } {
  const lan = uci.network?.lan;
  if (lan?.['.type'] === 'interface') {
    const raw = text(lan.ipaddr);
    if (raw) {
      const [ip = '', pfx] = raw.split('/');
      const mask = pfx ? prefixToNetmask(+pfx) : (text(lan.netmask) || DEFAULT_NETMASK);
      if (isIpv4(ip) && isNetmask(mask)) return { ip, mask };
    }
  }
  const activeLan = (ifaceDump?.interface ?? []).find((i) => text(i?.interface) === 'lan');
  const firstV4 = activeLan?.['ipv4-address']?.[0];
  if (firstV4?.address && isIpv4(text(firstV4.address))) {
    return {
      ip: text(firstV4.address),
      mask: firstV4.mask != null ? prefixToNetmask(Number(firstV4.mask)) : DEFAULT_NETMASK
    };
  }
  return { ip: OPENWRT_LAN_IP, mask: DEFAULT_NETMASK };
}

/** Check if a candidate IP/mask overlaps any existing UCI or runtime interface/route. */
export function findSubnetClash(
  ip: string,
  mask: string,
  uci: UciBundle,
  ignoreIface?: string,
  ifaceDump?: { interface?: InterfaceStatus[] } | null
): { source: string; ip: string; mask: string } | null {
  if (!isIpv4(ip) || !isNetmask(mask)) return null;
  const existing = collectExistingSubnets(uci, ignoreIface, ifaceDump);
  return existing.find((s) => subnetsOverlap(ip, mask, s.ip, s.mask)) ?? null;
}

/**
 * Suggest the next unused /24 subnet derived relative to the router's actual `lan` IP/mask,
 * avoiding overlaps with every UCI and runtime interface (including DHCP WAN/WWAN/VPN).
 */
export function suggestFreeSubnet(
  uci: UciBundle,
  offsetBlocks = 10,
  ifaceDump?: { interface?: InterfaceStatus[] } | null
): string {
  const existing = collectExistingSubnets(uci, undefined, ifaceDump);
  const fitsIp = (ip: string) => !existing.some((s) => subnetsOverlap(ip, DEFAULT_NETMASK, s.ip, s.mask));
  const rangeCovered = (start: number, end: number) =>
    existing.some((s) => {
      const m = ip4ToInt(s.mask);
      const net = (ip4ToInt(s.ip) & m) >>> 0;
      const bcast = (net + (~m >>> 0)) >>> 0;
      return net <= start && bcast >= end;
    });

  const lan = resolveLanSubnet(uci, ifaceDump);
  const lanIpInt = ip4ToInt(lan.ip);
  const lanMaskInt = ip4ToInt(lan.mask);
  const lanNet = (lanIpInt & lanMaskInt) >>> 0;
  const lanSize = (~lanMaskInt >>> 0) + 1;
  const afterLanBlock24 = (((lanNet + lanSize) >>> 0) & 0xffffff00) >>> 0;

  const lanBox = rfc1918Container(lanIpInt);
  const allContainers = [
    ...(lanBox ? [lanBox] : []),
    { start: 0xc0a80000, end: 0xc0a8ffff }, // 192.168.0.0/16
    { start: 0xac100000, end: 0xac1fffff }, // 172.16.0.0/12
    { start: 0x0a000000, end: 0x0affffff }  // 10.0.0.0/8
  ];

  const seenBoxes = new Set<number>();
  for (const box of allContainers) {
    if (seenBoxes.has(box.start)) continue;
    seenBoxes.add(box.start);
    if (rangeCovered(box.start, box.end)) continue;

    const totalBlocks = Math.floor((box.end - box.start + 1) / 256);
    const maxScan = Math.min(totalBlocks, 512);
    const inLanBox = lanBox && box.start === lanBox.start;
    const baseBlock =
      inLanBox && afterLanBlock24 >= box.start && afterLanBlock24 <= box.end
        ? afterLanBlock24
        : box.start;
    const baseIdx = Math.floor((baseBlock - box.start) / 256);
    const startOffset = Math.max(0, Math.trunc(offsetBlocks) - 1);

    for (let step = 0; step < maxScan; step++) {
      const idx = (baseIdx + startOffset + step) % totalBlocks;
      const net24 = (box.start + idx * 256) >>> 0;
      const gwIp = intToIp4((net24 + 1) >>> 0);
      if (fitsIp(gwIp)) return gwIp;
    }
  }
  return SEGMENT_FALLBACK_GW;
}

export function collectExistingSubnets(
  uci: UciBundle,
  ignoreIface?: string,
  ifaceDump?: { interface?: InterfaceStatus[] } | null
): { source: string; ip: string; mask: string }[] {
  const out: { source: string; ip: string; mask: string }[] = [];
  for (const [id, s] of Object.entries(uci.network ?? {})) {
    if (id === ignoreIface) continue;
    if (s?.['.type'] === 'interface') {
      // Every address of a list counts, and those of a WireGuard tunnel, also while it is off.
      const vpn = text(s.proto) === 'wireguard' ? toArr(s.addresses).map((a) => (a.includes('/') ? a : `${a}/32`)) : [];
      for (const raw of [...toArr(s.ipaddr), ...vpn]) {
        const [ip = '', pfx] = raw.split('/');
        const mask = pfx ? prefixToNetmask(+pfx) : (text(s.netmask) || DEFAULT_NETMASK);
        if (isIpv4(ip) && isNetmask(mask)) out.push({ source: `interface ${id}`, ip, mask });
      }
    } else if (s?.['.type'] === 'route') {
      const ip = text(s.target);
      const mask = text(s.netmask) || DEFAULT_NETMASK;
      if (isIpv4(ip) && isNetmask(mask)) out.push({ source: `route ${id}`, ip, mask });
    }
  }
  for (const iface of ifaceDump?.interface ?? []) {
    const name = text(iface?.interface);
    if (!name || name === 'loopback' || name === ignoreIface) continue;
    for (const a of iface?.['ipv4-address'] ?? []) {
      const ip = text(a?.address);
      const mask = a?.mask != null ? prefixToNetmask(Number(a.mask)) : DEFAULT_NETMASK;
      if (isIpv4(ip) && isNetmask(mask)) out.push({ source: `active interface ${name}`, ip, mask });
    }
  }
  return out;
}

function prefixToNetmask(p: number): string {
  const n = Math.min(32, Math.max(0, Math.trunc(p) || 0));
  const m = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  return [24, 16, 8, 0].map((s) => (m >>> s) & 255).join('.');
}

export function isValidWpaKey(key: string): boolean {
  return passwordProblem(key, { maxLen: 63, label: 'Wi-Fi password' }) === '';
}

export interface ValidationContext {
  uci: UciBundle;
  vlanRows: VlanRowLike[];
  radios: RadioInfo[];
  hasSwitchVlan: boolean;
  mgmtVlanId: number | null;
  mgmtIfaceName: string;
  mgmtUntaggedPorts: string[];
  isEdit: boolean;
  existingSegments: Segment[];
  /** Bridge the segment VLAN device hangs off (e.g. br-lan) for the 15-char name check. */
  bridgeDevice?: string;
  /** Runtime `network.interface dump`, so DHCP WAN/WWAN/VPN subnets count for overlaps (C-46). */
  ifaceDump?: { interface?: InterfaceStatus[] } | null;
}

export interface ValidationResult {
  errors: string[];
  warnings: string[];
}

export function validateSegment(seg: Segment, ctx: ValidationContext): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const label = seg.name.trim();
  if (!label) errors.push('Enter a network name.');
  else if (label.length > SEGMENT_NAME_MAX) errors.push(`Network name can be at most ${SEGMENT_NAME_MAX} characters.`);
  // eslint-disable-next-line no-control-regex -- intentional: rejects ASCII control characters in the name
  else if (/[\u0000-\u001f\u007f]/.test(label)) errors.push('Network name contains invalid characters.');
  else if (!/[a-zA-Z0-9]/.test(label))
    errors.push(tr('segmentsModel.nameNeedsAlnum', 'Network name must contain at least one letter or number.'));
  if (!/^[a-z0-9][a-z0-9_]{0,10}$/.test(seg.slug)) {
    errors.push('Internal network ID must be 1–11 lowercase letters, digits, or underscores.');
  }
  if (!ctx.isEdit && ctx.existingSegments.some((s) => s.slug === seg.slug)) {
    errors.push(`A network named "${seg.name}" (${seg.slug}) already exists.`);
  }
  const near = ctx.isEdit ? undefined : sharesIds(seg.slug, ctx.existingSegments.map((s) => s.slug));
  if (near) {
    const other = ctx.existingSegments.find((s) => s.slug === near)?.name || near;
    errors.push(
      tr(
        'segmentsModel.sharesIds',
        'The name "{name}" is too close to "{other}": both would use the same internal names. Choose another name.',
        { name: label, other }
      )
    );
  }

  // Subnet checks
  if (!isIpv4(seg.gatewayIp)) errors.push('Gateway IP must be a valid IPv4 address.');
  if (!isNetmask(seg.netmask)) errors.push('Subnet mask must be a valid contiguous IPv4 mask.');
  if (isIpv4(seg.gatewayIp) && isNetmask(seg.netmask)) {
    const myIface = segIfaceName(seg.slug);
    for (const ex of ctx.collectSubnets ?? collectExistingSubnets(ctx.uci, myIface, ctx.ifaceDump)) {
      if (subnetsOverlap(seg.gatewayIp, seg.netmask, ex.ip, ex.mask)) {
        errors.push(`Subnet ${seg.gatewayIp}/${maskToPrefix(seg.netmask)} overlaps with ${ex.source} (${ex.ip}).`);
      }
    }
    const gwInt = ip4ToInt(seg.gatewayIp);
    const pfx = maskToPrefix(seg.netmask);
    const hostBits = 32 - pfx;
    const hostOffset = gwInt & ((1 << hostBits) - 1);
    if (hostOffset === 0 || hostOffset === (1 << hostBits) - 1) {
      errors.push('Gateway IP cannot be the network or broadcast address.');
    }
    // The pool (offset start .. start+limit-1) must stay inside the usable hosts of the subnet (C-50).
    if (seg.dhcpEnabled && isIntIn(seg.dhcpStart, 2, 253) && isIntIn(seg.dhcpLimit, 1, 250)
      && seg.dhcpStart + seg.dhcpLimit - 1 > 2 ** hostBits - 2) {
      errors.push(`The DHCP range (offset ${seg.dhcpStart}, ${seg.dhcpLimit} addresses) does not fit in the ${seg.gatewayIp}/${pfx} subnet.`);
    }
  }

  if (seg.dhcpEnabled) {
    if (!isIntIn(seg.dhcpStart, 2, 253)) errors.push('DHCP start offset must be between 2 and 253.');
    if (!isIntIn(seg.dhcpLimit, 1, 250)) errors.push('DHCP pool size must be between 1 and 250.');
    if (seg.dhcpLeasetime && !isLeaseTime(seg.dhcpLeasetime)) errors.push('DHCP lease duration looks like 12h, 30m or 7d, two minutes or more.');
    const badDns = badDhcpDns(seg.dhcpDns);
    if (badDns) errors.push(`DHCP DNS "${badDns}" is not an IPv4 address (e.g. 1.1.1.1).`);
  }

  // VLAN & Port checks (when switch VLANs are active)
  if (ctx.hasSwitchVlan && seg.vlanId !== null) {
    if (!isIntIn(seg.vlanId, 1, 4094)) {
      errors.push('VLAN ID must be between 1 and 4094.');
    } else if (ctx.bridgeDevice && `${ctx.bridgeDevice}.${seg.vlanId}`.length > 15) {
      errors.push(`Device name ${ctx.bridgeDevice}.${seg.vlanId} would exceed Linux's 15-character limit.`);
    } else {
      const dup = ctx.vlanRows.find(
        (r) => r.vlan === seg.vlanId && r.sectionId !== segVlanSection(seg.slug)
      );
      if (dup) errors.push(`VLAN ${seg.vlanId} is already in use (${dup.sectionId}).`);
      const lane = Object.entries(ctx.uci.network ?? {}).find(
        ([id, s]) => id.startsWith('flux_share_') && s['.type'] === 'device' && Number(s.vid) === seg.vlanId
      );
      if (lane)
        errors.push(
          tr('segmentsModel.vlanOfSharedWifi', 'VLAN {vlan} carries your Guest or IoT Wi-Fi to the access points. Choose another number.', {
            vlan: seg.vlanId
          })
        );
      if (seg.vlanId === 1) warnings.push('VLAN 1 is typically reserved for your main network.');
      // Editing the segment you are connected through is fine while its VLAN stays the same (C-49).
      const unchangedOnEdit = ctx.isEdit && ctx.existingSegments.some((s) => s.slug === seg.slug && s.vlanId === seg.vlanId);
      if (ctx.mgmtVlanId !== null && seg.vlanId === ctx.mgmtVlanId && !unchangedOnEdit) {
        errors.push(`VLAN ${seg.vlanId} is used by your current management session.`);
      }
    }

    // Single PVID (untagged) per physical port across all non-self VLANs
    const myUntagged = Object.entries(seg.ports).filter(([, m]) => m === 'untagged').map(([p]) => p);
    const movedFromMgmt: string[] = [];
    for (const port of myUntagged) {
      const owner = ctx.vlanRows.find(
        (r) => r.sectionId !== segVlanSection(seg.slug) && r.ports[port] === 'untagged'
      );
      if (owner && owner.vlan !== ctx.mgmtVlanId) {
        errors.push(`Port ${port} is already untagged in VLAN ${owner.vlan}. Only one untagged network per port is allowed.`);
      } else if (owner && owner.vlan === ctx.mgmtVlanId) {
        movedFromMgmt.push(port);
      }
    }
    // Checked for all moved ports together (C-42): per port, moving two of the last two passed.
    if (movedFromMgmt.length) {
      const remainingMgmt = ctx.mgmtUntaggedPorts.filter((p) => !movedFromMgmt.includes(p));
      if (remainingMgmt.length === 0) {
        errors.push(
          movedFromMgmt.length === 1
            ? `Cannot move port ${movedFromMgmt[0]} — it is the last untagged port on your management network (${ctx.mgmtIfaceName}).`
            : `Cannot move ports ${movedFromMgmt.join(', ')} — that would leave no wired port on your management network (${ctx.mgmtIfaceName}).`
        );
      } else {
        for (const port of movedFromMgmt) warnings.push(`Port ${port} will be moved from your main network to ${seg.name}.`);
      }
    }
  }

  // Wi-Fi SSID & per-radio limits
  const countPerRadio: Record<string, number> = {};
  for (const s of seg.ssids) {
    if (!isSsidValid(s.ssid)) errors.push(`Wi-Fi name "${s.ssid || '(blank)'}" must be 1–32 UTF-8 bytes.`);
    if (s.encryption !== 'none' && s.encryption !== 'owe') {
      const bad = passwordProblem(s.key, { maxLen: 63, label: `Password for "${s.ssid || 'Wi-Fi'}"` });
      if (bad) errors.push(bad);
    }
    if (!s.radios.length) errors.push(`Select at least one radio band for Wi-Fi "${s.ssid}".`);
    for (const rId of s.radios) countPerRadio[rId] = (countPerRadio[rId] ?? 0) + 1;
  }
  for (const r of ctx.radios) {
    const added = countPerRadio[r.id] ?? 0;
    if (added > 0 && r.existingOtherSsids + added > r.maxSsids) {
      errors.push(
        `Radio ${r.bandLabel} (${r.id}) supports at most ${r.maxSsids} SSIDs (${r.existingOtherSsids} already exist; adding ${added} exceeds limit).`
      );
    }
  }

  const hasPort = Object.values(seg.ports).some((m) => m === 'untagged' || m === 'tagged');
  if (!seg.ssids.length && !hasPort) {
    warnings.push('No Wi-Fi name and no wired port selected yet, so no device can join this network.');
  }

  return { errors, warnings };
}

// Type helper for optional internal test injection
declare module './segmentsModel' {
  interface ValidationContext {
    collectSubnets?: { source: string; ip: string; mask: string }[];
  }
}

/** Reverse-map all `seg_*` sections in UCI back into Segment objects. */
export function extractSegmentsFromUci(uci: UciBundle, vlanRows: VlanRowLike[]): Segment[] {
  const out: Segment[] = [];
  for (const [id, netSec] of Object.entries(uci.network ?? {})) {
    if (netSec?.['.type'] !== 'interface' || !id.startsWith(SEG_PREFIX)) continue;
    const slug = id.slice(SEG_PREFIX.length);
    const dev = text(netSec.device || netSec.ifname);
    const vm = dev.match(/\.(\d+)$/);
    const vlanId = vm?.[1] ? +vm[1] : null;

    const dhcpSec = uci.dhcp?.[id];
    const dnsOpt = toArr(dhcpSec?.dhcp_option).find((o) => o.startsWith('6,'));

    // Firewall policy reconstruction (forwardings reference the zone NAME)
    const zoneSec = uci.firewall?.[id];
    const zoneName = text(zoneSec?.name);
    const displayName = text(netSec.flux_label) || zoneName || slug;
    const needsRepair = !zoneSec
      ? 'Firewall zone is missing, so this network has no isolation rules.'
      : !isValidZoneName(zoneName)
        ? `Firewall zone name "${zoneName}" is invalid, so the router ignores this network's isolation rules.`
        : (vlanId === null && dev && !Object.values(uci.network ?? {}).some((d) => d?.['.type'] === 'device' && text(d.name) === dev))
          ? `Bridge device ${dev} does not exist, so this network never comes up.`
          : undefined;
    const fwVals = Object.entries(uci.firewall ?? {});
    const fz = resolveForwardZones(uci);
    const internetAccess = fwVals.some(
      ([fid, fs]) => fs?.['.type'] === 'forwarding' && (fid === segFwdWanName(slug) || (text(fs.src) === zoneName && text(fs.dest) === fz.wan))
    );
    const lanToSeg = fwVals.some(
      ([fid, fs]) => fs?.['.type'] === 'forwarding' && (fid === segFwdLanName(slug) || (text(fs.src) === fz.lan && text(fs.dest) === zoneName))
    );
    const segToLan = fwVals.some(
      ([fid, fs]) => fs?.['.type'] === 'forwarding' && (fid === segFwdBothName(slug) || (text(fs.src) === zoneName && text(fs.dest) === fz.lan))
    );
    const interSegment: InterSegmentPolicy = lanToSeg && segToLan ? 'full' : lanToSeg ? 'lan_to_seg' : 'none';
    const routerAdmin = Boolean(uci.firewall?.[segRuleAdminName(slug)]);

    // Group wireless interfaces on `seg_<slug>` with identical SSID/security across radios
    const ssidsMap = new Map<string, SegmentSsid>();
    for (const [, ws] of Object.entries(uci.wireless ?? {})) {
      if (ws?.['.type'] !== 'wifi-iface' || !toArr(ws.network).includes(id)) continue;
      const key = `${text(ws.ssid)}|${text(ws.encryption)}|${text(ws.key)}|${text(ws.hidden)}|${text(ws.isolate)}`;
      const radio = text(ws.device);
      const cur = ssidsMap.get(key);
      if (cur) {
        if (radio && !cur.radios.includes(radio)) cur.radios.push(radio);
      } else {
        ssidsMap.set(key, {
          ssid: text(ws.ssid),
          encryption: (text(ws.encryption) || 'sae-mixed') as WifiEncryption,
          key: text(ws.key),
          radios: radio ? [radio] : [],
          hidden: text(ws.hidden) === '1',
          isolate: text(ws.isolate) === '1',
          ieee80211w: (text(ws.ieee80211w) || '1') as '0' | '1' | '2'
        });
      }
    }

    const vRow = vlanRows.find((v) => v.sectionId === segVlanSection(slug) || (vlanId !== null && v.vlan === vlanId));

    out.push({
      slug,
      name: displayName,
      preset: 'custom',
      vlanId,
      gatewayIp: text(netSec.ipaddr) || SEGMENT_DEFAULT_GW,
      netmask: text(netSec.netmask) || DEFAULT_NETMASK,
      dhcpEnabled: Boolean(dhcpSec) && text(dhcpSec?.ignore) !== '1',
      dhcpStart: parseInt(text(dhcpSec?.start) || '100', 10) || 100,
      dhcpLimit: parseInt(text(dhcpSec?.limit) || '150', 10) || 150,
      dhcpLeasetime: text(dhcpSec?.leasetime) || '12h',
      dhcpDns: dnsOpt ? dnsOpt.slice(2) : '',
      internetAccess,
      interSegment,
      routerAdmin,
      wifiIsolate: [...ssidsMap.values()].some((s) => s.isolate),
      ssids: [...ssidsMap.values()],
      ports: vRow ? { ...vRow.ports } : {},
      zoneName: zoneName || undefined,
      needsRepair
    });
  }
  return out;
}

/** Build deterministic UCI ops to create/update `seg` without touching non-`seg_<slug>` sections
 *  (except moving untagged ports off the main LAN VLAN when explicitly reassigned). */
export function buildSegmentWriteOps(
  seg: Segment,
  uci: UciBundle,
  vlanOps: UciOp[],
  bridgeDevice = 'br-lan'
): UciOp[] {
  const ops: UciOp[] = [];
  const iface = segIfaceName(seg.slug);
  const owned = collectOwnedSections(seg.slug, uci);

  // 1. VLAN sections (from adapter)
  ops.push(...vlanOps);

  // 2. Network interface. Without a VLAN the segment needs its OWN bridge device: netifd does not
  //    create one implicitly, and an empty bridge only comes up with bridge_empty=1 (verified 25.12.6).
  const devSec = segDeviceSection(seg.slug);
  const netDevice = seg.vlanId !== null ? `${bridgeDevice}.${seg.vlanId}` : segBridgeName(seg.slug);
  if (seg.vlanId === null) {
    const devValues = { name: netDevice, type: 'bridge', bridge_empty: '1' };
    ops.push(owned.network.includes(devSec)
      ? { op: 'set', config: 'network', section: devSec, values: devValues }
      : { op: 'add', config: 'network', type: 'device', name: devSec, values: devValues });
  } else if (owned.network.includes(devSec)) {
    ops.push({ op: 'delete', config: 'network', section: devSec });
  }
  const netValues: Record<string, unknown> = {
    device: netDevice,
    proto: 'static',
    ipaddr: seg.gatewayIp,
    netmask: seg.netmask,
    // Display name (may contain spaces); netifd ignores unknown options.
    flux_label: seg.name.trim()
  };
  if (owned.network.includes(iface)) {
    ops.push({ op: 'set', config: 'network', section: iface, values: netValues });
  } else {
    ops.push({ op: 'add', config: 'network', type: 'interface', name: iface, values: netValues });
  }

  // 3. DHCP pool
  if (seg.dhcpEnabled) {
    const dhcpVals: Record<string, unknown> = {
      interface: iface,
      ignore: '0',
      start: String(seg.dhcpStart),
      limit: String(seg.dhcpLimit),
      leasetime: seg.dhcpLeasetime || '12h'
    };
    const dnsList = dhcpDnsList(seg.dhcpDns);
    if (dnsList.length) dhcpVals.dhcp_option = [`6,${dnsList.join(',')}`];
    if (owned.dhcp.includes(iface)) {
      ops.push({ op: 'set', config: 'dhcp', section: iface, values: dhcpVals });
      if (!dnsList.length && uci.dhcp?.[iface]?.dhcp_option !== undefined) {
        ops.push({ op: 'delete', config: 'dhcp', section: iface, option: 'dhcp_option' });
      }
    } else {
      ops.push({ op: 'add', config: 'dhcp', type: 'dhcp', name: iface, values: dhcpVals });
    }
  } else if (owned.dhcp.includes(iface)) {
    ops.push({ op: 'delete', config: 'dhcp', section: iface });
  }

  // 4. Wireless SSIDs. Existing owned wifi-ifaces are `set` (not deleted and re-added) so options
  //    set elsewhere (LuCI, e.g. 802.11r, MAC filters) survive; only unwanted ones are deleted (C-47).
  const wantedWifi = new Set<string>();
  let ssidCounter = 0;
  for (const s of seg.ssids) {
    ssidCounter++;
    for (const radio of s.radios) {
      const wName = segSsidSection(seg.slug, radio, ssidCounter);
      const iso = Boolean(s.isolate || seg.wifiIsolate);
      const wVals: Record<string, unknown> = {
        device: radio,
        mode: 'ap',
        network: iface,
        ssid: s.ssid,
        encryption: s.encryption,
        hidden: s.hidden ? '1' : '0',
        isolate: iso ? '1' : '0',
        // HW-102: separate isolated clients across bands in the same bridge.
        ...(iso ? { bridge_isolate: '1' } : {})
      };
      if (s.encryption !== 'none' && s.encryption !== 'owe') wVals.key = s.key;
      if (s.encryption === 'sae' || s.encryption === 'owe') wVals.ieee80211w = '2';
      else if (s.encryption === 'sae-mixed') wVals.ieee80211w = s.ieee80211w || '1';
      wantedWifi.add(wName);
      if (owned.wireless.includes(wName)) {
        ops.push({ op: 'set', config: 'wireless', section: wName, values: wVals });
        // Options this SSID no longer uses must not linger (an open network keeping its old key, or bridge_isolate when off).
        for (const opt of ['key', 'ieee80211w', 'bridge_isolate']) {
          if (!(opt in wVals) && uci.wireless?.[wName]?.[opt] !== undefined) {
            ops.push({ op: 'delete', config: 'wireless', section: wName, option: opt });
          }
        }
      } else {
        // HW-55: a new SSID gets only non-default flags (hidden/isolate '0' are the defaults).
        const addVals = Object.fromEntries(
          Object.entries(wVals).filter(([k, v]) => !((k === 'hidden' || k === 'isolate') && v === '0'))
        );
        ops.push({ op: 'add', config: 'wireless', type: 'wifi-iface', name: wName, values: addVals });
      }
    }
  }
  for (const oldW of owned.wireless) {
    if (!wantedWifi.has(oldW)) ops.push({ op: 'delete', config: 'wireless', section: oldW });
  }

  // 5. Firewall. The zone NAME must be an identifier: fw4 silently skips a zone named e.g. "Kids Room"
  //    and the segment loses isolation. Owned sections are `set` in place (C-47), unwanted ones deleted.
  const zone = resolveZoneName(seg);
  const fz = resolveForwardZones(uci);
  const wantedFw = new Set<string>();
  const fw = (type: string, name: string, values: Record<string, unknown>) => {
    wantedFw.add(name);
    ops.push(owned.firewall.includes(name)
      ? { op: 'set', config: 'firewall', section: name, values }
      : { op: 'add', config: 'firewall', type, name, values });
  };
  fw('zone', segZoneName(seg.slug), {
    name: zone,
    network: [iface],
    input: 'REJECT',
    output: 'ACCEPT',
    forward: 'REJECT'
  });
  if (seg.internetAccess) fw('forwarding', segFwdWanName(seg.slug), { src: zone, dest: fz.wan });
  if (seg.interSegment === 'lan_to_seg' || seg.interSegment === 'full') {
    fw('forwarding', segFwdLanName(seg.slug), { src: fz.lan, dest: zone });
  }
  if (seg.interSegment === 'full') fw('forwarding', segFwdBothName(seg.slug), { src: zone, dest: fz.lan });
  fw('rule', segRuleDhcpName(seg.slug), { name: `${seg.name.trim()} DHCP`, src: zone, proto: 'udp', dest_port: '67-68', target: 'ACCEPT' });
  fw('rule', segRuleDnsName(seg.slug), { name: `${seg.name.trim()} DNS`, src: zone, proto: ['tcp', 'udp'], dest_port: '53', target: 'ACCEPT' });
  if (seg.routerAdmin) {
    fw('rule', segRuleAdminName(seg.slug), { name: `${seg.name.trim()} Admin`, src: zone, proto: 'tcp', dest_port: '22 80 443', target: 'ACCEPT' });
  }
  for (const oldF of owned.firewall) {
    if (!wantedFw.has(oldF)) ops.push({ op: 'delete', config: 'firewall', section: oldF });
  }

  return ops;
}

/** Build deterministic UCI delete ops removing every `seg_<slug>*` section. */
export function buildSegmentDeleteOps(slug: string, uci: UciBundle): UciOp[] {
  const owned = collectOwnedSections(slug, uci);
  const ops: UciOp[] = [];
  for (const cfg of ['wireless', 'firewall', 'dhcp', 'network'] as const) {
    for (const sec of owned[cfg]) {
      ops.push({ op: 'delete', config: cfg, section: sec });
    }
  }
  return ops;
}
