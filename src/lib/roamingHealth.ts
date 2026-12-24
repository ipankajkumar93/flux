// Roaming health (approved plan AUDIT/PLAN-MESH-ROAMING.md): what seamless roaming between the Gateway and its
// Adopted APs needs, checked on the Gateway from data it already has. One implementation for Config Health
// (audit.ts) and the Mesh Wi-Fi page (via the plugin API); the fixes run through audit.ts applyAuditFixes
// (apply-with-rollback, then sync to the Adopted APs).
//
// Verified on OpenWrt 25.12.7 (R1/R2, 2026-12-24): `ubus call usteer remote_hosts` = { "<peer ip>": { id } } for
// every router usteer hears on the LAN; Flux writes mobility_domain 4f57 on the Gateway and on every Adopted AP
// (flux.mesh), so FT only works across routers when the Gateway uses it too.
import { tr } from './i18n';
import { DEFAULT_MOBILITY_DOMAIN } from './apMode';
import type { UciSection } from './schemas';

export const ROAM_RULES = [
  'roam-kv-off',
  'roam-mobility-domain',
  'roam-ft-key-local',
  'roam-random-bssid',
  'roam-usteer-stopped',
  'roam-usteer-network',
  'roam-peer-missing'
] as const;
export type RoamRuleId = (typeof ROAM_RULES)[number];

export interface RoamHealthInput {
  wireless: Record<string, UciSection> | undefined;
  usteer: Record<string, UciSection> | undefined;
  usteerPresent: boolean;
  usteerActive: boolean;
  /** dawn is the steering engine instead: usteer is not expected to run. */
  dawnActive: boolean;
  /** The Wi-Fi driver has 802.11v (full wpad); without it flux.mesh writes 802.11k only (false = k only). */
  wnm?: boolean;
  /** Keys of `usteer remote_hosts`; null when it could not be read. */
  usteerPeers: string[] | null;
  adoptedPeers: { ip: string; name: string }[];
}

export interface RoamIssue {
  ruleId: RoamRuleId;
  subject: string;
  severity: 'warning' | 'info';
  title: string;
  description: string;
  fixable: boolean;
  fixLabel?: string;
  meta?: Record<string, string>;
}

const on = (x: unknown) => x === '1' || x === 1 || x === true;
/** WPA2-PSK only (any cipher suffix): local FT key generation (ft_psk_generate_local 1) is right there. */
const PSK_ONLY = new Set(['psk', 'psk2', 'psk-mixed']);
const str = (x: unknown) => (typeof x === 'string' ? x : '');
const list = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : str(x).split(/\s+/).filter(Boolean));

/** The usteer section Flux manages (first `usteer` type section). */
export function usteerSectionName(usteer: Record<string, UciSection> | undefined): string {
  for (const [name, s] of Object.entries(usteer ?? {})) if (s['.type'] === 'usteer') return name;
  return '';
}

/** Main LAN access points with 802.11r on: the ones that roam between routers. */
function roamingAps(wireless: Record<string, UciSection> | undefined) {
  return Object.entries(wireless ?? {}).filter(([, s]) =>
    s['.type'] === 'wifi-iface' &&
    str(s.mode) === 'ap' &&
    list(s.network).includes('lan') &&
    !on(s.disabled) &&
    on(s.ieee80211r)
  );
}

export function roamingHealthIssues(i: RoamHealthInput): RoamIssue[] {
  const out: RoamIssue[] = [];
  for (const [sec, s] of roamingAps(i.wireless)) {
    const ssid = str(s.ssid) || sec;
    if (!on(s.ieee80211k) || (i.wnm !== false && !on(s.bss_transition))) {
      out.push({
        ruleId: 'roam-kv-off', subject: sec, severity: 'warning', fixable: true,
        title: tr('roamHealth.kvOffTitle', 'Roaming help (802.11k/v) off on "{ssid}"', { ssid }),
        description: tr('roamHealth.kvOffDesc', 'Without 802.11k/v the router cannot tell devices which other router is near or suggest a move, so devices hold on to a weak signal.'),
        fixLabel: tr('roamHealth.kvOffFix', 'Turn on 802.11k/v and sync APs'),
        meta: { section: sec, ssid, wnm: i.wnm === false ? '0' : '1' }
      });
    }
    if (str(s.mobility_domain) !== DEFAULT_MOBILITY_DOMAIN) {
      out.push({
        ruleId: 'roam-mobility-domain', subject: sec, severity: 'warning', fixable: true,
        title: tr('roamHealth.mdTitle', 'Fast roaming group differs on "{ssid}"', { ssid }),
        description: str(s.mobility_domain)
          ? tr('roamHealth.mdDesc', 'Adopted APs use roaming group {md}; this network uses {cur}. Fast roaming (802.11r) only works between routers in the same group.', { md: DEFAULT_MOBILITY_DOMAIN, cur: str(s.mobility_domain) })
          : tr('roamHealth.mdNoneDesc', 'Adopted APs use roaming group {md}; this network has none set. Fast roaming (802.11r) only works between routers in the same group.', { md: DEFAULT_MOBILITY_DOMAIN }),
        fixLabel: tr('roamHealth.mdFix', 'Use group {md} and sync APs', { md: DEFAULT_MOBILITY_DOMAIN }),
        meta: { section: sec, ssid }
      });
    }
    // U-FT-KEYHOLDER: '1' only suits WPA2-PSK; on WPA3 / WPA2+WPA3 / Enterprise it breaks FT between routers
    // (verified R1↔R2: Invalid PMKID, ~5 s reconnect). Removed = OpenWrt's per-security default.
    if (on(s.ft_psk_generate_local) && !PSK_ONLY.has(str(s.encryption).split('+')[0]!)) {
      out.push({
        ruleId: 'roam-ft-key-local', subject: sec, severity: 'warning', fixable: true,
        title: tr('roamHealth.ftKeyTitle', 'Fast roaming keys are not shared on "{ssid}"', { ssid }),
        description: tr('roamHealth.ftKeyDesc', 'With WPA3, each router must share fast roaming keys with the others. This network makes its own, so WPA3 devices fully reconnect (about 5 seconds) when they move between routers.'),
        fixLabel: tr('roamHealth.ftKeyFix', 'Share the keys and sync APs'),
        meta: { section: sec, ssid }
      });
    }
    if (str(s.macaddr).toLowerCase() === 'random') {
      out.push({
        ruleId: 'roam-random-bssid', subject: sec, severity: 'warning', fixable: true,
        title: tr('roamHealth.randomTitle', 'Random router address (BSSID) on "{ssid}"', { ssid }),
        description: tr('roamHealth.randomDesc', 'The address changes on every restart, so devices and other routers lose track of this access point and fast roaming fails.'),
        fixLabel: tr('roamHealth.randomFix', 'Use the fixed address'),
        meta: { section: sec, ssid }
      });
    }
  }

  if (!i.usteerPresent || i.dawnActive) return out;
  const usec = usteerSectionName(i.usteer);
  if (!i.usteerActive) {
    out.push({
      ruleId: 'roam-usteer-stopped', subject: 'usteer', severity: 'warning', fixable: true,
      title: tr('roamHealth.stoppedTitle', 'Roaming service (usteer) is not running'),
      description: tr('roamHealth.stoppedDesc', 'Seamless roaming, Band Steering and the Roaming assistant need it on every router.'),
      fixLabel: tr('roamHealth.stoppedFix', 'Start usteer')
    });
  }
  if (usec && str(i.usteer?.[usec]?.network) !== 'lan') {
    out.push({
      ruleId: 'roam-usteer-network', subject: 'usteer', severity: 'warning', fixable: true,
      title: tr('roamHealth.netTitle', 'Roaming service listens on the wrong network'),
      description: tr('roamHealth.netDesc', 'usteer talks to the other routers on "{cur}" instead of the LAN, so it cannot hand devices to them.', { cur: str(i.usteer?.[usec]?.network) || '-' }),
      fixLabel: tr('roamHealth.netFix', 'Use the LAN'),
      meta: { section: usec }
    });
  }
  if (i.usteerActive && i.usteerPeers) {
    const heard = new Set(i.usteerPeers);
    for (const p of i.adoptedPeers) {
      if (heard.has(p.ip)) continue;
      out.push({
        ruleId: 'roam-peer-missing', subject: p.ip, severity: 'info', fixable: false,
        title: tr('roamHealth.peerTitle', '{name} is not heard by the roaming service', { name: p.name || p.ip }),
        description: tr('roamHealth.peerDesc', 'Devices cannot be handed to {ip}. Check that it is online with usteer running, on the same LAN (same switch and VLAN, multicast not blocked). It can take a minute after a restart.', { ip: p.ip }),
        meta: { peer: p.ip }
      });
    }
  }
  return out;
}
