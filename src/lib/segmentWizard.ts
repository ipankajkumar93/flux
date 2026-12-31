// Segment wizard (src/components/SegmentWizard.svelte) pure helpers: initial form, preset defaults,
// SSID edits, per-step errors, review texts. The stage/apply flow is in segmentWizardRun.ts.
import { DEFAULT_NETMASK } from './defaults';
import { tr } from './i18n';
import type { SegmentsSnapshot, PortDevice } from './segments';
import {
  PRESET_DEFAULTS,
  buildSegmentWriteOps,
  sharesIds,
  suggestFreeSubnet,
  suggestFreeVlan,
  toSlug,
  validateSegment,
  type InterSegmentPolicy,
  type RadioInfo,
  type Segment,
  type SegmentPreset,
  type SegmentSsid,
  type UciOp,
  type ValidationResult
} from './segmentsModel';
import { buildSegmentVlanAndPortOps } from './vlanAdapters';
import { maskToPrefix } from './validate';

// 3 steps: what it is for → how devices connect (advanced network/access settings collapsed,
// auto-filled from the purpose) → review & apply with rollback.
export const STEPS = ['Purpose', 'Connect', 'Review'] as const;

export const PRESET_ORDER: SegmentPreset[] = ['guest', 'iot', 'kids', 'cameras', 'servers', 'custom'];

export const PRESET_VISUAL: Record<SegmentPreset, { icon: string; tone: string }> = {
  guest: { icon: 'i-guest', tone: 'tone-good' },
  iot: { icon: 'i-smart-home', tone: 'tone-warn' },
  kids: { icon: 'i-kids', tone: 'tone-violet' },
  cameras: { icon: 'i-camera', tone: 'tone-crit' },
  servers: { icon: 'i-services', tone: 'tone-cyan' },
  custom: { icon: 'i-sliders', tone: '' }
};

type Snap = Pick<SegmentsSnapshot, 'inventory' | 'uci' | 'ifaceDump' | 'radios'> &
  Partial<Pick<SegmentsSnapshot, 'segments' | 'mgmtVlanId'>>;

const hasSwitchVlan = (snapshot: Pick<SegmentsSnapshot, 'inventory'>) =>
  snapshot.inventory.model !== 'none' && !snapshot.inventory.needsVlanMigration;

/**
 * Name and VLAN of every template, given out together: nothing that a segment uses (or that validateSegment would
 * refuse) and nothing twice. A template whose own name or VLAN is free keeps it; the others get what is left.
 */
export function templateOffers(snapshot: Snap): Record<SegmentPreset, { name: string; vlanId: number | null }> {
  const segments = snapshot.segments ?? [];
  const own = PRESET_DEFAULTS;

  const slugs = segments.map((s) => s.slug);
  const shown = segments.map((s) => s.name.trim().toLowerCase());
  const nameTaken = (name: string, given: string[]) => {
    const slug = toSlug(name);
    const all = [...slugs, ...given.map(toSlug)];
    return all.includes(slug) || sharesIds(slug, all) !== undefined || shown.includes(name.toLowerCase());
  };
  const names = new Map<SegmentPreset, string>();
  for (const p of PRESET_ORDER) if (!nameTaken(own[p].label, [])) names.set(p, own[p].label);
  for (const p of PRESET_ORDER)
    if (!names.has(p)) {
      const given = [...names.values()];
      let n = 2;
      while (nameTaken(`${own[p].label} ${n}`, given)) n++;
      names.set(p, `${own[p].label} ${n}`);
    }

  const vlans = new Map<SegmentPreset, number>();
  if (hasSwitchVlan(snapshot)) {
    const used = [
      ...snapshot.inventory.vlanRows.map((v) => v.vlan),
      ...(snapshot.inventory.sharedLanes ?? []).map((l) => l.vid),
      ...segments.flatMap((s) => s.vlanId ?? []),
      ...(snapshot.mgmtVlanId ? [snapshot.mgmtVlanId] : [])
    ];
    for (const p of PRESET_ORDER) if (!used.includes(own[p].suggestedVlan)) vlans.set(p, own[p].suggestedVlan);
    for (const p of PRESET_ORDER)
      if (!vlans.has(p)) vlans.set(p, suggestFreeVlan([...used, ...vlans.values()], own[p].suggestedVlan));
  }
  return Object.fromEntries(
    PRESET_ORDER.map((p) => [p, { name: names.get(p) ?? own[p].label, vlanId: vlans.get(p) ?? null }])
  ) as Record<SegmentPreset, { name: string; vlanId: number | null }>;
}

/** Name and label of a template on the page: what a new segment really gets, never a name or VLAN in use. */
export function templateOffer(snapshot: Snap, preset: SegmentPreset): { name: string; tag: string } {
  const { name, vlanId: vlan } = templateOffers(snapshot)[preset];
  const tag =
    preset === 'custom'
      ? tr('segmentQuickTemplates.flexible', 'Flexible')
      : vlan
        ? `VLAN ${vlan}`
        : tr('segmentCard.wiFiOnly', 'Wi-Fi Only');
  return { name, tag };
}

/** Form when the wizard opens: a deep copy of the edited segment, or the preset's defaults. */
export function makeInitialSegment(snapshot: Snap, ed: Segment | null, preset: SegmentPreset): Segment {
  if (ed) {
    return {
      ...ed,
      ssids: ed.ssids.map((s) => ({ ...s, radios: [...s.radios] })),
      ports: { ...ed.ports }
    };
  }
  const p = PRESET_DEFAULTS[preset];
  const { name, vlanId } = templateOffers(snapshot)[preset];
  const oct = vlanId ? Math.min(250, vlanId) : 10;
  const gw = suggestFreeSubnet(snapshot.uci, oct, snapshot.ifaceDump);
  const defaultSsid: SegmentSsid[] =
    preset === 'cameras' || preset === 'servers'
      ? []
      : [
          {
            ssid: `Home-${name.replace(' ', '-')}`,
            encryption: preset === 'iot' ? 'psk2' : 'sae-mixed',
            key: '',
            radios: snapshot.radios.map((r) => r.id).slice(0, 2),
            hidden: false,
            isolate: p.wifiIsolate,
            ieee80211w: '1'
          }
        ];
  return {
    slug: toSlug(name),
    name,
    preset,
    vlanId,
    gatewayIp: gw,
    netmask: DEFAULT_NETMASK,
    dhcpEnabled: true,
    dhcpStart: 100,
    dhcpLimit: 150,
    dhcpLeasetime: '12h',
    dhcpDns: '',
    internetAccess: p.internetAccess,
    interSegment: p.interSegment,
    routerAdmin: p.routerAdmin,
    wifiIsolate: p.wifiIsolate,
    ssids: defaultSsid,
    ports: {}
  };
}

/** Fields a preset pick changes on a new segment (name, slug unless typed, VLAN, subnet, access rules). */
export function presetPatch(snapshot: Snap, preset: SegmentPreset, keepSlug: boolean): Partial<Segment> {
  const p = PRESET_DEFAULTS[preset];
  const { name, vlanId } = templateOffers(snapshot)[preset];
  return {
    preset,
    name,
    ...(keepSlug ? {} : { slug: toSlug(name) }),
    vlanId,
    gatewayIp: suggestFreeSubnet(snapshot.uci, vlanId ?? p.suggestedVlan, snapshot.ifaceDump),
    internetAccess: p.internetAccess,
    interSegment: p.interSegment,
    routerAdmin: p.routerAdmin,
    wifiIsolate: p.wifiIsolate
  };
}

/** One more SSID for the form: WPA2/WPA3, on the first radio, isolation from the segment default. */
export function newSsid(
  form: Pick<Segment, 'name' | 'ssids' | 'wifiIsolate'>,
  radios: Pick<RadioInfo, 'id'>[]
): SegmentSsid {
  return {
    ssid: `${form.name || 'Network'}-${form.ssids.length + 1}`,
    encryption: 'sae-mixed',
    key: '',
    radios: radios.slice(0, 1).map((r) => r.id),
    hidden: false,
    isolate: form.wifiIsolate,
    ieee80211w: '1'
  };
}

/** SSID list with one radio switched on or off for SSID `idx`. */
export function toggleSsidRadio(ssids: SegmentSsid[], idx: number, radioId: string): SegmentSsid[] {
  const target = ssids[idx];
  if (!target) return ssids;
  const next = target.radios.includes(radioId)
    ? target.radios.filter((r) => r !== radioId)
    : [...target.radios, radioId];
  return ssids.map((s, i) => (i === idx ? { ...s, radios: next } : s));
}

/** Radios with the edited segment's own SSIDs left out of each radio's "other SSIDs" count. */
export function radiosForEdit(
  snapshot: Pick<SegmentsSnapshot, 'radios' | 'uci'>,
  editing: Pick<Segment, 'slug'> | null
): RadioInfo[] {
  if (!editing) return snapshot.radios;
  const net = `seg_${editing.slug}`;
  const ifaces = Object.values(snapshot.uci.wireless ?? {}).filter(
    (ws: Record<string, unknown> | null) =>
      ws?.['.type'] === 'wifi-iface' &&
      String(ws.network ?? '')
        .split(/\s+/)
        .includes(net)
  );
  return snapshot.radios.map((r) => {
    const ownedCount = ifaces.filter((ws: Record<string, unknown>) => String(ws.device) === r.id).length;
    return { ...r, existingOtherSsids: Math.max(0, r.existingOtherSsids - ownedCount) };
  });
}

/** Same rules on the open snapshot and on a fresh read before applying (C-48). */
export function validateWizard(
  form: Segment,
  s: SegmentsSnapshot,
  radios: RadioInfo[],
  isEdit: boolean
): ValidationResult {
  return validateSegment(form, {
    uci: s.uci,
    vlanRows: s.inventory.vlanRows,
    radios,
    hasSwitchVlan: hasSwitchVlan(s),
    mgmtVlanId: s.mgmtVlanId,
    mgmtIfaceName: s.mgmtIfaceName,
    mgmtUntaggedPorts: s.mgmtUntaggedPorts,
    isEdit,
    existingSegments: s.segments,
    bridgeDevice: s.inventory.vlanNetdev,
    ifaceDump: s.ifaceDump
  });
}

const NAME_ERR = /network name|Internal network ID|already exists/i;

/** Errors that belong to a step (Next stays disabled until they are fixed); the last step shows all. */
export function stepErrorsFor(step: number, errors: string[]): string[] {
  if (step === 0) return errors.filter((e) => NAME_ERR.test(e));
  if (step === 1) return errors.filter((e) => !NAME_ERR.test(e));
  return errors;
}

/** The step's errors include one fixed in the collapsed "Network settings" block (open it). */
export const hasNetworkSettingsError = (errors: string[]) =>
  errors.some((e) => /VLAN|Gateway|Subnet|DHCP|Device name/i.test(e));

export const devLabel = (d: PortDevice) => (d.name && d.ip ? `${d.name} (${d.ip})` : d.ip || d.name || d.mac);

/** "LAN1: a, b, c +2" per port with wired devices (the browser's own address is not visible via ubus). */
export function connectedSummary(portDevices: Record<string, PortDevice[]> | undefined): string[] {
  return Object.entries(portDevices ?? {})
    .filter(([, list]) => list.length)
    .map(
      ([p, list]) =>
        `${p.toUpperCase()}: ${list.slice(0, 3).map(devLabel).join(', ')}${list.length > 3 ? ` +${list.length - 3}` : ''}`
    );
}

/** Ports leaving the Main LAN with this change, and who is plugged into them right now. */
export function movedDevices(
  ports: Segment['ports'],
  mgmtUntaggedPorts: string[] | undefined,
  portDevices: Record<string, PortDevice[]> | undefined
): { port: string; label: string }[] {
  return Object.entries(ports)
    .filter(([p, m]) => m === 'untagged' && (mgmtUntaggedPorts ?? []).includes(p))
    .flatMap(([p]) => (portDevices?.[p] ?? []).map((d) => ({ port: p, label: devLabel(d) })));
}

export function interLabel(p: InterSegmentPolicy): string {
  if (p === 'full') return 'Full two-way access with Main LAN';
  if (p === 'lan_to_seg') return 'Main LAN can reach devices here (devices cannot reach Main LAN)';
  return 'Completely isolated from Main LAN & other segments';
}

/** Review card rows. */
export function reviewRows(form: Segment): { tag: string; value: string; mono?: boolean }[] {
  return [
    {
      tag: 'Subnet',
      value: `${form.vlanId !== null ? `VLAN ${form.vlanId} · ` : 'Wi-Fi only · '}${form.gatewayIp}/${maskToPrefix(form.netmask)}`,
      mono: true
    },
    {
      tag: 'DHCP Pool',
      value: form.dhcpEnabled
        ? `.${form.dhcpStart}–.${form.dhcpStart + form.dhcpLimit - 1} (${form.dhcpLeasetime})`
        : 'Disabled'
    },
    { tag: 'Isolation', value: interLabel(form.interSegment) },
    { tag: 'Router Admin', value: form.routerAdmin ? 'Allowed from this network' : 'Blocked (recommended)' },
    {
      tag: 'Wi-Fi',
      value: form.ssids.length
        ? form.ssids.map((s) => `${s.ssid} (${s.radios.join(', ')})`).join('; ')
        : 'None (wired only)'
    },
    {
      tag: 'Switch Ports',
      value:
        Object.entries(form.ports)
          .filter(([, m]) => m !== 'off')
          .map(([p, m]) => `${p} (${m})`)
          .join(', ') || 'None'
    }
  ];
}

/** Every UCI op for the segment, built from the given snapshot's inventory and config. */
export function buildWizardOps(form: Segment, snap: SegmentsSnapshot): UciOp[] {
  const vlanOps = buildSegmentVlanAndPortOps(
    form.slug,
    form.vlanId,
    form.ports,
    snap.inventory,
    snap.mgmtVlanId ?? null
  );
  return buildSegmentWriteOps(form, snap.uci, vlanOps, snap.inventory.vlanNetdev);
}
