// Fleet-wide Config Health Auditor, Safe Fix Engine (with Option B Adopted-AP Auto-Sync),
// and Role-Aware Normalized Config Drift Analyzer (never exposing secrets).
import { hasNoRootPassword, NO_ROOT_PASSWORD, noteRootPasswords } from './rootPassword';
import { tr } from './i18n';
import { DEFAULT_NETMASK, OPENWRT_LAN_IP, TIMEOUT_MS } from './defaults';
import { get } from 'svelte/store';
import { autoAuthenticateBeacons, getBeaconAuthState, getBeaconClient } from './beaconSession';
import { fleetAuditState } from './auditStore';
import { notePairing } from './meshPairing';
import { inferMeshRadioBand, isIpInNetmask, sha256Hex } from './meshCrypto';
import { meshSyncState, readGatewayMainWifiProfile, syncAdoptedBeacons, syncSingleAdoptedBeacon } from './meshSync';
import { readRouterTimeState, configureBeaconTimeAndCountry, ensureRouterClockSynced } from './timeSync';
import { defaultUbusClient, registerLogoutHook, UbusError, type BatchReq, type UbusClient } from './ubus';

import { applyWithVerifiedConfirm } from './confirm';
import { httpsRedirectProblem } from './system';
import { isIpv4, prefixToMask } from './validate';
import { FT_KEY_LOCAL, fastRoamingOptions } from './wireless';
import { ROAM_RULES, roamingHealthIssues, usteerSectionName, type RoamRuleId } from './roamingHealth';
import { stageRoamCodes } from './roamCode';
import {
  BoardInfo,
  InterfaceDump,
  MeshInfo,
  MeshNodes,
  MonitorDhcpServers,
  MeshStatus,
  RcList,
  SystemInfo,
  UciConfigReply,
  batchReply,
  callChecked,
  getUciConfig,
  getUciSection,
  noUci,
  optStr,
  type InterfaceStatus,
  type UciSection
} from './schemas';
import type { InferOutput } from 'valibot';
import { errorText } from './errors';

const UBUS_NOT_FOUND = 4;

export type AuditSeverity = 'critical' | 'warning' | 'info';

export interface AuditChoiceOption {
  value: string;
  label: string;
}

export interface AuditFinding {
  id: string;              // unique across fleet: `${routerIp}:${ruleId}:${subject}`
  ruleId: string;
  routerIp: string;
  routerName: string;
  routerRole: 'gateway' | 'adopt' | 'monitor';
  severity: AuditSeverity;
  category: 'security' | 'misconfig' | 'sync';
  title: string;
  description: string;
  fixable: boolean;
  fixLabel?: string;
  requiresRestart?: boolean;
  options?: AuditChoiceOption[];
  defaultOption?: string;
  allowPassphraseInput?: boolean;
  meta?: Record<string, string>;
}

export interface DriftEntry {
  key: string;
  label: string;
  gatewayVal: string;
  beaconVal: string;
  status: 'match' | 'differs' | 'expected_role';
  isSecret?: boolean;
}

export interface RouterAuditSummary {
  /** Undefined when the router could not be asked. */
  noRootPassword?: boolean;
  ip: string;
  name: string;
  role: 'gateway' | 'adopt' | 'monitor';
  authenticated: boolean;
  reachable: boolean;
  profileRev: string;
  outOfSync: boolean;
  findings: AuditFinding[];
  drift: DriftEntry[];
}

export interface FleetAuditReport {
  generatedAt: number;
  localIp?: string;
  gatewayIp: string;
  gatewayName: string;
  gatewayProfileRev: string;
  routers: RouterAuditSummary[];
  findings: AuditFinding[];
}

export interface AuditStoreState {
  loading: boolean;
  lastRunAt: number;
  report: FleetAuditReport | null;
  lastError: string;
}

export { fleetAuditState };

// The report holds per-router config findings for the signed-in session: drop it on logout so
// the next user (or the login screen's notifications) never sees the previous session's data.
// A scan still in flight at logout must not write its result back afterwards.
let auditGeneration = 0;
registerLogoutHook(() => {
  auditGeneration++;
  fleetAuditState.set({ loading: false, lastRunAt: 0, report: null, lastError: '' });
});

export interface RouterRawSnapshot {
  /** No root password is set; undefined when the router could not be asked. */
  noRootPassword?: boolean;
  ip: string;
  name: string;
  role: 'gateway' | 'adopt' | 'monitor';
  backhaul?: 'wired' | 'wireless';
  profileRev?: string;
  wireless?: Record<string, UciSection>;
  network?: Record<string, UciSection>;
  dhcp?: Record<string, UciSection>;
  firewall?: Record<string, UciSection>;
  uhttpd?: Record<string, UciSection>;
  system?: Record<string, UciSection>;
  sqm?: Record<string, UciSection>;
  flux?: Record<string, UciSection>;
  sysInfo?: InferOutput<typeof SystemInfo> | null;
  timeDriftSec?: number | undefined;
  routerEpochSec?: number | undefined;
  buildDateSec?: number | undefined;
  wanDump?: InterfaceStatus | null;
  usteerPresent?: boolean;
  dawnPresent?: boolean;
  usteerActive?: boolean;
  dawnActive?: boolean;
  /** `uci get usteer` and the peers in `usteer remote_hosts` (null = not readable), for Roaming health. */
  usteer?: Record<string, UciSection>;
  usteerPeers?: string[] | null;
  /** Other DHCP servers that answered on this router's own networks (Gateway only). */
  otherDhcp?: { network: string; ip: string }[];
  /** flux.mesh info `wnm`: this router's wpad has 802.11v. */
  wnm?: boolean;
}

const truthy = (v: unknown) => v === '1' || v === 1 || v === true;
const toArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v.trim() ? v.trim().split(/\s+/) : [];

const COMMON_WEAK_KEYS = new Set([
  '12345678', '123456789', '1234567890', 'password', 'password123', 'admin123',
  'qwerty123', 'letmein123', 'welcome123', 'wifipassword', 'changeme', 'openwrt123'
]);

export function isWeakWifiPassphrase(key: string): boolean {
  const k = String(key || '');
  if (!k) return true;
  if (k.length < 12) return true;
  if (COMMON_WEAK_KEYS.has(k.toLowerCase())) return true;
  return false;
}

function getCountry(wireless: Record<string, UciSection> | undefined): string {
  for (const s of Object.values(wireless ?? {})) {
    if (s?.['.type'] === 'wifi-device' && typeof s.country === 'string' && s.country.trim()) {
      return s.country.trim().toUpperCase();
    }
  }
  return '';
}

function extractMainLanSsids(wireless: Record<string, UciSection> | undefined) {
  const out: { section: string; band: string; ssid: string; enc: string; key: string; roaming: boolean; wps: boolean }[] = [];
  for (const [id, s] of Object.entries(wireless ?? {})) {
    if (s?.['.type'] !== 'wifi-iface') continue;
    if ((s.mode || 'ap') !== 'ap') continue;
    if (!toArr(s.network).includes('lan')) continue;
    if (truthy(s.disabled)) continue;
    const dev = s.device ? wireless?.[String(s.device)] : undefined;
    out.push({
      section: id,
      band: dev ? inferMeshRadioBand(dev) : '',
      ssid: String(s.ssid || '').trim(),
      enc: String(s.encryption || 'none'),
      key: String(s.key || ''),
      roaming: s.ieee80211r !== '0',
      wps: truthy(s.wps_pushbutton)
    });
  }
  return out;
}

// ---- Wi-Fi regulatory country -------------------------------------------------------------
// Without a country the driver uses the world domain (00), where 5 GHz 5250-5835 MHz (ch 52-165)
// is DFS/PASSIVE-SCAN: an access point cannot start there (verified on 25.12.6 mt7986: "Could not
// set channel for kernel driver"), so every 5 GHz SSID silently stays off the air.
const ZONE_COUNTRY: Record<string, string> = {
  'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Asia/Dubai': 'AE', 'Asia/Dhaka': 'BD', 'Asia/Bangkok': 'TH',
  'Asia/Singapore': 'SG', 'Asia/Tokyo': 'JP', 'Asia/Seoul': 'KR', 'Australia/Sydney': 'AU', 'Pacific/Auckland': 'NZ',
  'Europe/London': 'GB', 'Europe/Paris': 'FR', 'Europe/Berlin': 'DE', 'Europe/Amsterdam': 'NL', 'Europe/Warsaw': 'PL',
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US', 'America/Los_Angeles': 'US',
  'America/Toronto': 'CA', 'America/Sao_Paulo': 'BR'
};
const COMMON_COUNTRIES = ['US', 'GB', 'DE', 'FR', 'IN', 'AU', 'CA', 'JP'];

/** Best-guess ISO country for a router from its time zone (empty when unknown). */
export function countryFromZone(zonename: string | undefined): string {
  return ZONE_COUNTRY[String(zonename || '').trim()] ?? '';
}

/** 5 GHz channels an AP may not start on under the world regulatory domain (DFS + passive-scan). */
export function isWorldBlocked5gChannel(channel: unknown): boolean {
  const ch = Number(channel);
  return Number.isFinite(ch) && ch >= 52 && ch <= 177;
}

/** Pure single-router auditor — usable both in live router runs and deterministic unit tests. */
export function auditRouterSnapshot(
  snap: RouterRawSnapshot,
  ctx: {
    gatewayIp: string;
    gatewayCountry?: string | undefined;
    gatewayProfileRev?: string;
    hasAdoptedBeacons?: boolean;
    gatewaySnapshot?: RouterRawSnapshot | undefined;
    /** Adopted APs (ip, name) the Gateway hands devices to: Roaming health. */
    adoptedPeers?: { ip: string; name: string }[];
  }
): RouterAuditSummary {
  const findings: AuditFinding[] = [];
  const usedIds = new Set<string>();
  const add = (f: Omit<AuditFinding, 'id' | 'routerIp' | 'routerName' | 'routerRole'>, subject = 'global') => {
    const base = `${snap.ip}:${f.ruleId}:${subject}`;
    let id = base;
    let idx = 2;
    while (usedIds.has(id)) { id = `${base}#${idx++}`; }
    usedIds.add(id);
    findings.push({
      ...f,
      id,
      routerIp: snap.ip,
      routerName: snap.name,
      routerRole: snap.role
    });
  };

  const w = snap.wireless ?? {};
  const fw = snap.firewall ?? {};
  const net = snap.network ?? {};
  const dhcp = snap.dhcp ?? {};
  const uhttpd = snap.uhttpd ?? {};
  const sqm = snap.sqm ?? {};
  const flux = snap.flux ?? {};

  // LAN-06: a second server gives devices a wrong gateway and DNS, or the same address twice.
  for (const { network, ip } of snap.otherDhcp ?? []) {
    add({
      ruleId: 'second-dhcp-server',
      severity: 'warning',
      category: 'misconfig',
      title: tr('audit.secondDhcp', 'Another DHCP server on "{network}": {ip}', { network, ip }),
      description: tr(
        'audit.secondDhcpDesc',
        'Devices may take their address, internet route and DNS from it instead of from this router, and then lose the connection or get past your filters. If it is your own second router or access point, turn off DHCP there. If you do not know it, look for this address under Devices and disconnect it.'
      ),
      fixable: false
    }, `${network}-${ip}`);
  }

  // 1. Services open to internet (WAN zone input ACCEPT or unrestricted TCP/UDP/all admin port rule)
  const SAFE_WAN_PROTOS = new Set(['icmp', 'icmpv6', 'ipv6-icmp', 'igmp', 'esp', 'ah']);
  const STOCK_SAFE_RULES = new Set(['Allow-Ping', 'Allow-IGMP', 'Allow-ICMPv6-Input']);
  for (const [id, s] of Object.entries(fw)) {
    if (s?.['.type'] === 'zone' && String(s.name || id) === 'wan' && String(s.input || 'REJECT').toUpperCase() === 'ACCEPT') {
      add({
        ruleId: 'wan-open-input',
        severity: 'critical',
        category: 'security',
        title: 'WAN zone accepts incoming connections',
        description: 'Router services (Flux, LuCI, SSH) are exposed directly to the internet because firewall zone "wan" input policy is ACCEPT.',
        fixable: true,
        fixLabel: 'Block unsolicited WAN input (REJECT)',
        meta: { section: id }
      }, id);
    }
    if (s?.['.type'] === 'rule' && String(s.src || '') === 'wan' && !s.dest && String(s.target || '').toUpperCase() === 'ACCEPT') {
      const protos = toArr(s.proto).map((p) => p.toLowerCase());
      const isSafeProto = protos.length > 0 && protos.every((p) => SAFE_WAN_PROTOS.has(p));
      if (s.enabled === '0') {
        if (isSafeProto && STOCK_SAFE_RULES.has(String(s.name || ''))) {
          add({
            ruleId: 'restore-stock-icmp-rule',
            severity: 'info',
            category: 'misconfig',
            title: `Stock WAN rule "${s.name}" is disabled`,
            description: 'OpenWrt relies on standard ICMP/IGMP input rules (especially Allow-ICMPv6-Input for IPv6). Re-enable to restore standard WAN diagnostics & IPv6.',
            fixable: true,
            fixLabel: `Re-enable ${s.name}`,
            meta: { section: id }
          }, id);
        }
        continue;
      }
      if (isSafeProto) continue;
      const dp = String(s.dest_port || '');
      if (!s.src_ip && (!dp || /\b(22|23|80|443)\b/.test(dp))) {
        add({
          ruleId: 'wan-open-admin-rule',
          severity: 'critical',
          category: 'security',
          title: `Admin port${dp ? ` (${dp})` : ''} open on WAN`,
          description: `Firewall rule "${s.name || id}" exposes router management to anyone on the internet.`,
          fixable: true,
          fixLabel: 'Disable WAN admin rule',
          meta: { section: id }
        }, id);
      }
    }
  }

  // 2. Guest / IoT isolation leak to private LAN
  for (const [id, s] of Object.entries(fw)) {
    if (s?.['.type'] !== 'forwarding' || s.enabled === '0') continue;
    const src = String(s.src || '').toLowerCase();
    const dest = String(s.dest || '').toLowerCase();
    if ((src.includes('guest') || src.includes('iot')) && dest === 'lan') {
      add({
        ruleId: 'guest-iot-lan-leak',
        severity: 'critical',
        category: 'security',
        title: `${s.src} network can reach main LAN`,
        description: 'Isolated guest/IoT firewall forwarding allows untrusted devices to reach your private home devices.',
        fixable: true,
        fixLabel: `Remove ${s.src} → lan forwarding`,
        meta: { section: id }
      }, id);
    }
  }

  // 3. Wi-Fi Passphrase, Encryption & WPS checks on local APs
  for (const [id, s] of Object.entries(w)) {
    if (s?.['.type'] !== 'wifi-iface' || (s.mode || 'ap') !== 'ap' || truthy(s.disabled)) continue;
    const parentRadio = typeof s.device === 'string' ? w[s.device] : undefined;
    if (parentRadio?.['.type'] === 'wifi-device' && truthy(parentRadio.disabled)) continue;
    const ssid = String(s.ssid || id);
    const enc = String(s.encryption || 'none');
    const isGuestOpen = enc === 'none' || enc === 'owe';
    const isLan = toArr(s.network).includes('lan');

    if (enc === 'wep' || enc === 'psk' || enc.includes('tkip') || (isLan && enc === 'none')) {
      add({
        ruleId: 'legacy-wifi-enc',
        severity: 'critical',
        category: 'security',
        title: `Weak/legacy Wi-Fi encryption on "${ssid}"`,
        description: `Security mode "${enc}" is vulnerable to offline cracking or eavesdropping. Upgrade to WPA2/WPA3.`,
        fixable: snap.role !== 'adopt',
        fixLabel: snap.role === 'adopt' ? 'Fix on Gateway & Sync' : 'Upgrade to WPA2/WPA3',
        options: [
          { value: 'sae-mixed', label: 'WPA2/WPA3 Mixed (Recommended)' },
          { value: 'sae', label: 'WPA3-SAE Only' },
          { value: 'psk2', label: 'WPA2-PSK' }
        ],
        defaultOption: 'sae-mixed',
        meta: { section: id, ssid }
      }, id);
    }

    if (!isGuestOpen && isWeakWifiPassphrase(String(s.key || ''))) {
      add({
        ruleId: 'weak-wifi-key',
        severity: 'warning',
        category: 'security',
        title: `Weak Wi-Fi password on "${ssid}"`,
        description: 'Password is under 12 characters or uses a common phrase easily guessed by dictionary attacks.',
        fixable: snap.role !== 'adopt',
        fixLabel: snap.role === 'adopt' ? 'Update on Gateway & Sync' : 'Set 12+ character passphrase',
        allowPassphraseInput: snap.role !== 'adopt',
        meta: { section: id, ssid }
      }, id);
    }

    if (truthy(s.wps_pushbutton)) {
      add({
        ruleId: 'wps-enabled',
        severity: 'warning',
        category: 'security',
        title: `WPS pushbutton active on "${ssid}"`,
        description: 'WPS weakens wireless security via PIN brute-force exposure; keep it disabled on modern APs.',
        fixable: true,
        fixLabel: 'Disable WPS',
        meta: { section: id }
      }, id);
    }

    // HW-102: isolate only separates clients on the same band; non-main networks also need bridge_isolate.
    if (toArr(s.network).length > 0 && !isLan && truthy(s.isolate) && !truthy(s.bridge_isolate)) {
      add({
        ruleId: 'missing-bridge-isolate',
        severity: 'warning',
        category: 'security',
        title: tr('audit.missingBridgeIsolate', 'Cross-band isolation missing on "{ssid}"', { ssid }),
        description: tr(
          'audit.missingBridgeIsolateDesc',
          'Client isolation is on, but devices on different Wi-Fi bands (e.g. 2.4 GHz and 5 GHz) can still reach each other across the bridge. Turn on bridge isolation to separate them.'
        ),
        fixable: snap.role !== 'adopt',
        fixLabel: snap.role === 'adopt' ? 'Fix on Gateway & Sync' : tr('audit.fixBridgeIsolate', 'Enable bridge isolation'),
        meta: { section: id, ssid }
      }, id);
    }

    if (snap.role === 'gateway' && ctx.hasAdoptedBeacons && isLan && !isGuestOpen && String(s.ieee80211r ?? '') !== '1') { // unset = off (C-54)
      add({
        ruleId: 'fast-roaming-off',
        severity: 'info',
        category: 'misconfig',
        title: `Fast Roaming (802.11r) off on "${ssid}"`,
        description: 'Adopted APs run 802.11r by default; keeping it off on Gateway breaks fast handoff across mesh nodes.',
        fixable: true,
        fixLabel: 'Enable 802.11r & sync APs',
        meta: { section: id, ssid }
      }, id);
    }
  }

  // HW-85: no root password. Not fixable here: only the owner can choose one (the finding opens the page).
  if (snap.noRootPassword) {
    add({
      ruleId: NO_ROOT_PASSWORD,
      severity: 'critical',
      category: 'security',
      title: tr('audit.noRootPassword', 'No router password is set'),
      description: tr('audit.noRootPasswordText', 'Anyone on your network can sign in to this router and change everything, in Flux, in LuCI and over SSH.'),
      fixable: false
    });
  }

  // 4. Plain HTTP UI without redirect_https
  for (const [id, s] of Object.entries(uhttpd)) {
    const hasHttps = Boolean((Array.isArray(s?.listen_https) ? s.listen_https.length : s?.listen_https) || s?.cert);
    if (s?.['.type'] === 'uhttpd' && hasHttps && !truthy(s.redirect_https)) {
      add({
        ruleId: 'plain-http-ui',
        severity: 'info',
        category: 'security',
        title: 'Web UI allows unencrypted HTTP',
        description: 'HTTPS redirect is disabled on uhttpd; enabling redirect protects admin credentials and session tokens.',
        fixable: true,
        fixLabel: 'Enable HTTPS redirect',
        meta: { section: id }
      }, id);
      break;
    }
  }

  // 5. Quiet Bug: Hardware/Software Flow Offloading bypassing SQM / Bandwidth limits (Gateway & Monitored routers)
  const fwDefEntry = Object.entries(fw).find(([, s]) => s?.['.type'] === 'defaults');
  if (snap.role !== 'adopt' && fwDefEntry && truthy(fwDefEntry[1].flow_offloading)) {
    const sqmActive = Object.values(sqm).some((q) => q?.['.type'] === 'queue' && truthy(q.enabled));
    const bwActive = Object.values(flux).some((x) => x?.['.type'] === 'bw_limit' && x.enabled !== '0');
    if (sqmActive || bwActive) {
      add({
        ruleId: 'offload-bypasses-sqm',
        severity: 'warning',
        category: 'misconfig',
        title: 'Flow Offloading is bypassing Smart Queues',
        description: 'Firewall flow offloading skips the kernel tc/nftables QoS path, silently disabling SQM and bandwidth caps.',
        fixable: true,
        fixLabel: 'Disable Flow Offloading',
        options: [
          { value: 'disable_offload', label: 'Disable Flow Offloading (restore SQM · Recommended)' },
          ...(sqmActive ? [{ value: 'disable_sqm', label: 'Keep Flow Offloading & disable SQM' }] : [])
        ],
        defaultOption: 'disable_offload',
        meta: { section: fwDefEntry[0] }
      }, fwDefEntry[0]);
    }
  }

  // 6. Quiet Bug: DNS rebinding protection disabled (Gateway & Monitored routers)
  if (snap.role !== 'adopt') {
    const dnsEntry = Object.entries(dhcp).find(([, s]) => s?.['.type'] === 'dnsmasq');
    if (dnsEntry && dnsEntry[1].rebind_protection === '0') {
      add({
        ruleId: 'dns-rebind-off',
        severity: 'warning',
        category: 'security',
        title: 'DNS rebinding protection is disabled',
        description: 'Allowing private IP answers from public DNS puts router and LAN UIs at risk of DNS rebinding attacks.',
        fixable: true,
        fixLabel: 'Enable rebind protection',
        meta: { section: dnsEntry[0] }
      }, dnsEntry[0]);
    }
  }

  // 7. Quiet Bug: Router clock unset or drifting > 60s
  const clockUnset = Boolean(snap.routerEpochSec && snap.buildDateSec && snap.routerEpochSec < snap.buildDateSec);
  const driftBad = snap.timeDriftSec != null && Math.abs(snap.timeDriftSec) > 60;
  if (clockUnset || driftBad) {
    add({
      ruleId: 'clock-drift',
      severity: 'warning',
      category: 'misconfig',
      title: clockUnset ? 'Router clock is not set' : `Router clock is off by ${Math.round(Math.abs(snap.timeDriftSec || 0))}s`,
      description: 'TLS certificate checks, cron jobs, parental schedules, and join-code expiry fail when the clock drifts.',
      fixable: true,
      fixLabel: 'Sync clock & NTP now'
    });
  }

  // 8a. Wi-Fi country not set at all (world rules). Skipped for Beacons when the Gateway has a
  //     country: the mismatch rule below already offers the Gateway's country for them.
  const rCountry = getCountry(w);
  const radios = Object.values(w ?? {}).filter((s) => s?.['.type'] === 'wifi-device' && String(s.disabled ?? '0') !== '1');
  const gatewayHasCountry = typeof ctx.gatewayCountry === 'string' && Boolean(ctx.gatewayCountry);
  if (radios.length && !rCountry && (snap.role === 'gateway' || !gatewayHasCountry)) {
    const blocked = radios.filter((r) => String(r.band || '').startsWith('5') && isWorldBlocked5gChannel(r.channel));
    const zone = Object.values(snap.system ?? {}).find((s) => s?.['.type'] === 'system')?.zonename;
    const suggested = countryFromZone(zone as string | undefined) || 'US';
    const choices = [suggested, ...COMMON_COUNTRIES.filter((c) => c !== suggested)];
    add({
      ruleId: 'country-unset',
      severity: blocked.length ? 'critical' : 'warning',
      category: 'misconfig',
      title: blocked.length
        ? `5 GHz Wi-Fi cannot broadcast: no Wi-Fi country set (channel ${blocked.map((r) => r.channel).join(', ')})`
        : 'Wi-Fi country is not set',
      description: blocked.length
        ? 'Without a country the radio follows world rules, which forbid starting a 5 GHz network on this channel, so its Wi-Fi names stay off the air. Set the country where the router is used.'
        : 'Without a country the radio follows restrictive world rules (lower power, fewer 5 GHz channels). Set the country where the router is used.',
      fixable: true,
      fixLabel: 'Set Wi-Fi country',
      options: choices.map((c) => ({ value: c, label: c === suggested && countryFromZone(zone as string | undefined) ? `${c} (from this router's time zone)` : c })),
      defaultOption: suggested
    });
  }

  // 8. Quiet Bug: Wi-Fi regulatory country mismatch vs Gateway
  if (snap.role !== 'gateway' && typeof ctx.gatewayCountry === 'string' && rCountry !== ctx.gatewayCountry) {
    const gwLabel = ctx.gatewayCountry || 'Driver default';
    const rLabel = rCountry || 'Driver default';
    add({
      ruleId: 'country-mismatch',
      severity: 'warning',
      category: 'misconfig',
      title: `Wi-Fi country (${rLabel}) differs from Gateway (${gwLabel})`,
      description: 'Mismatched regulatory domains cause incompatible 5/6 GHz channels and prevent clients from roaming cleanly.',
      fixable: true,
      fixLabel: `Set Wi-Fi country to ${gwLabel}`,
      meta: { country: ctx.gatewayCountry }
    });
  }

  // 9. Adopted AP Out-of-Sync or AP Bridge Misconfigurations
  // profile_rev only records what the Gateway last pushed; a local/LuCI edit on the AP keeps the
  // old stamp (verified on hardware: renamed SSID went unreported). Compare the actual Wi-Fi too.
  const drift = ctx.gatewaySnapshot ? computeConfigDrift(ctx.gatewaySnapshot, snap) : [];
  const wifiDrift = snap.role === 'adopt'
    ? drift.filter((d) => d.status === 'differs' && /^(ssid|psk|extra-ssid):/.test(d.key))
    : [];
  const outOfSync = wifiDrift.length > 0 || Boolean(
    snap.role === 'adopt' &&
    ctx.gatewayProfileRev &&
    snap.profileRev &&
    snap.profileRev !== ctx.gatewayProfileRev
  );
  if (snap.role === 'adopt') {
    if (outOfSync || get(meshSyncState).outOfSyncIps.includes(snap.ip)) {
      add({
        ruleId: 'adopted-out-of-sync',
        severity: 'warning',
        category: 'sync',
        title: 'Adopted AP Wi-Fi profile is out of sync',
        description: wifiDrift.length
          ? `Its Wi-Fi differs from the Gateway (${wifiDrift.slice(0, 3).map((d) => d.label).join('; ')}${wifiDrift.length > 3 ? `; +${wifiDrift.length - 3} more` : ''}), e.g. after a local or LuCI edit. Syncing replaces it with the Gateway's Wi-Fi.`
          : 'This beacon missed a Gateway Wi-Fi update or password/country change.',
        fixable: true,
        fixLabel: 'Sync WiFi now'
      });
    }
    const dhcpLan = dhcp?.lan;
    if (dhcpLan && (dhcpLan.ignore !== '1' || dhcpLan.ra !== 'disabled' || dhcpLan.dhcpv6 !== 'disabled')) {
      add({
        ruleId: 'adopted-dhcp-active',
        severity: 'critical',
        category: 'misconfig',
        title: 'DHCP/RA server still active on Adopted AP',
        description: 'An Adopted Wired AP running DHCP causes IP conflicts and rogue gateways across your LAN.',
        fixable: true,
        fixLabel: 'Disable AP DHCPv4 & IPv6 RA'
      });
    }
  }

  // Roaming health (U-ROAM-HEALTH): on the Gateway of a mesh, what roaming between its routers needs.
  if (snap.role === 'gateway' && ctx.hasAdoptedBeacons) {
    for (const r of roamingHealthIssues({
      wireless: snap.wireless,
      usteer: snap.usteer,
      usteerPresent: Boolean(snap.usteerPresent),
      usteerActive: Boolean(snap.usteerActive),
      dawnActive: Boolean(snap.dawnActive),
      ...(snap.wnm !== undefined ? { wnm: snap.wnm } : {}),
      usteerPeers: snap.usteerPeers ?? null,
      adoptedPeers: ctx.adoptedPeers ?? []
    })) {
      const { subject, ...f } = r;
      add({ ...f, category: 'misconfig' }, subject);
    }
  }

  // Dual roaming steering daemons (applies identically to Gateway, Adopted APs, and Monitored APs)
  const dawnConflict = snap.dawnActive !== undefined ? snap.dawnActive : Boolean(snap.dawnPresent);
  if (snap.usteerPresent && dawnConflict) {
    add({
      ruleId: 'dual-steering-daemons',
      severity: 'warning',
      category: 'misconfig',
      title: 'Both usteer and dawn are installed/active',
      description: 'Running dawn alongside usteer causes conflicting roaming kicks; Flux recommends usteer only.',
      fixable: true,
      fixLabel: 'Stop & disable dawn'
    });
  }

  // 10. WAN / LAN subnet overlap check
  const lanIp = String(net?.lan?.ipaddr || '').split('/')[0]!; // split() always yields at least one element
  const lanMask = String(net?.lan?.netmask || DEFAULT_NETMASK);
  const wanV4 = (snap.wanDump?.['ipv4-address'] ?? [])[0];
  if (isIpv4(lanIp) && wanV4?.address && isIpv4(wanV4.address)) {
    const wanMask = prefixToMask(Number(wanV4.mask ?? 24));
    if (isIpInNetmask(wanV4.address, lanIp, lanMask) || isIpInNetmask(lanIp, wanV4.address, wanMask)) {
      add({
        ruleId: 'wan-lan-overlap',
        severity: 'critical',
        category: 'misconfig',
        title: `WAN (${wanV4.address}) overlaps LAN (${lanIp})`,
        description: 'When upstream WAN and router LAN share the same subnet, internet traffic cannot route properly.',
        fixable: false
      });
    }
  }

  // 11. Critical storage (> 90%). ruleId kept as 'critical-flash' so existing dismissals still match.
  const rootDisk = snap.sysInfo?.root;
  if (rootDisk && Number(rootDisk.total) > 0) {
    const pct = Math.round(((Number(rootDisk.total) - Number(rootDisk.free)) / Number(rootDisk.total)) * 100);
    if (pct >= 90) {
      add({
        ruleId: 'critical-flash',
        severity: pct >= 95 ? 'critical' : 'warning',
        category: 'misconfig',
        title: `Storage ${pct}% full`,
        description: 'Very low storage space can prevent saving UCI settings or installing updates cleanly.',
        fixable: false
      });
    }
  }

  return {
    ip: snap.ip,
    name: snap.name,
    role: snap.role,
    authenticated: true,
    reachable: true,
    profileRev: snap.profileRev || '',
    ...(snap.noRootPassword === undefined ? {} : { noRootPassword: snap.noRootPassword }),
    outOfSync,
    findings,
    drift
  };
}

/**
 * Role-aware normalized Config Drift comparison between Gateway and a Beacon.
 * Matches SSIDs semantically by `(ssid + enc)` rather than positional `cfgXXXXXX` IDs,
 * understands expected AP-vs-Router differences, and NEVER reveals plaintext passwords.
 */
export function computeConfigDrift(gateway: RouterRawSnapshot, beacon: RouterRawSnapshot): DriftEntry[] {
  const entries: DriftEntry[] = [];
  const gwCountry = getCountry(gateway.wireless) || '—';
  const bCountry = getCountry(beacon.wireless) || '—';
  entries.push({
    key: 'country',
    label: 'Wi-Fi Regulatory Country',
    gatewayVal: gwCountry,
    beaconVal: bCountry,
    status: gwCountry === bCountry ? 'match' : 'differs'
  });

  if (beacon.role === 'adopt') {
    const gwRev = gateway.profileRev || '—';
    const bRev = beacon.profileRev || '—';
    entries.push({
      key: 'profile_rev',
      label: 'Synced Wi-Fi Revision',
      gatewayVal: gwRev,
      beaconVal: bRev,
      status: gwRev !== '—' && gwRev === bRev ? 'match' : 'differs'
    });

    const gwSsids = extractMainLanSsids(gateway.wireless);
    const bSsids = extractMainLanSsids(beacon.wireless);
    const matchedBeaconIdx = new Set<number>();
    const usedDriftKeys = new Set(entries.map((e) => e.key));
    const pushDrift = (entry: DriftEntry, hint?: string) => {
      let key = entry.key;
      if (usedDriftKeys.has(key) && hint) key = `${entry.key}:${hint}`;
      let idx = 2;
      const base = key;
      while (usedDriftKeys.has(key)) key = `${base}#${idx++}`;
      usedDriftKeys.add(key);
      entries.push({ ...entry, key });
    };
    const bandTag = (b: string) => (b === '2g' ? '2.4 GHz' : b === '5g' ? '5 GHz' : b === '6g' ? '6 GHz' : '');

    for (const g of gwSsids) {
      let exactIdx = g.band
        ? bSsids.findIndex((b, idx) => !matchedBeaconIdx.has(idx) && b.band === g.band && b.ssid === g.ssid && b.enc === g.enc)
        : -1;
      if (exactIdx < 0 && g.band) {
        exactIdx = bSsids.findIndex((b, idx) => !matchedBeaconIdx.has(idx) && b.band === g.band && b.ssid === g.ssid);
      }
      if (exactIdx < 0) {
        exactIdx = bSsids.findIndex((b, idx) => !matchedBeaconIdx.has(idx) && b.ssid === g.ssid && b.enc === g.enc);
      }
      if (exactIdx < 0) {
        exactIdx = bSsids.findIndex((b, idx) => !matchedBeaconIdx.has(idx) && b.ssid === g.ssid);
      }
      if (exactIdx >= 0) matchedBeaconIdx.add(exactIdx);
      const b = exactIdx >= 0 ? bSsids[exactIdx] : null;
      const bLbl = bandTag(g.band);

      pushDrift({
        key: `ssid:${g.ssid}:${g.enc}`,
        label: `Main SSID "${g.ssid}"${bLbl ? ` (${bLbl})` : ''}`,
        gatewayVal: g.enc + (g.roaming ? ' · 802.11r' : ''),
        beaconVal: b ? b.enc + (b.roaming ? ' · 802.11r' : '') : 'Missing',
        status: b && b.enc === g.enc && b.roaming === g.roaming ? 'match' : 'differs'
      }, g.band || g.section);

      if (g.enc !== 'none' && g.enc !== 'owe') {
        const gwHash = sha256Hex(g.key).slice(0, 8);
        const bHash = b ? sha256Hex(b.key).slice(0, 8) : '';
        pushDrift({
          key: `psk:${g.ssid}`,
          label: `Passphrase "${g.ssid}"${bLbl ? ` (${bLbl})` : ''}`,
          gatewayVal: 'Configured (hidden)',
          beaconVal: !b ? 'Missing' : bHash === gwHash ? 'Matches Gateway' : 'Differs',
          status: b && bHash === gwHash ? 'match' : 'differs',
          isSecret: true
        }, g.band || g.section);
      }
    }

    for (let i = 0; i < bSsids.length; i++) {
      if (matchedBeaconIdx.has(i)) continue; // i < bSsids.length
      const bLbl = bandTag(bSsids[i]!.band);
      pushDrift({
        key: `extra-ssid:${bSsids[i]!.ssid}`,
        label: `Extra SSID "${bSsids[i]!.ssid}"${bLbl ? ` (${bLbl})` : ''}`,
        gatewayVal: 'Not on Gateway',
        beaconVal: bSsids[i]!.enc,
        status: 'differs'
      }, bSsids[i]!.band || bSsids[i]!.section);
    }

    const bDhcpIgnored = beacon.dhcp?.lan?.ignore === '1';
    entries.push({
      key: 'ap-dhcp',
      label: 'LAN DHCP Server (Expected Off on Adopted AP)',
      gatewayVal: 'Enabled (Gateway)',
      beaconVal: bDhcpIgnored ? 'Disabled (Bridge AP)' : 'Active (Drift!)',
      status: bDhcpIgnored ? 'expected_role' : 'differs'
    });
  } else {
    // Monitored AP: independent SSIDs/DHCP are expected by design; track NTP upstream & country alignment
    const ntpServers = toArr(beacon.system?.ntp?.server);
    const hasGwNtp = Boolean(gateway.ip && ntpServers.includes(gateway.ip));
    entries.push({
      key: 'monitor-ntp',
      label: 'Gateway NTP Upstream',
      gatewayVal: gateway.ip,
      beaconVal: hasGwNtp ? gateway.ip : ntpServers.join(', ') || 'Default pool',
      status: hasGwNtp ? 'match' : 'differs'
    });
    entries.push({
      key: 'monitor-ssids',
      label: 'Local Wi-Fi Networks',
      gatewayVal: `${extractMainLanSsids(gateway.wireless).length} SSID(s)`,
      beaconVal: `${extractMainLanSsids(beacon.wireless).length} local SSID(s) (Independent)`,
      status: 'expected_role'
    });
  }

  return entries;
}

async function fetchRouterRawSnapshot(
  ip: string,
  name: string,
  role: 'gateway' | 'adopt' | 'monitor',
  profileRev: string,
  client: UbusClient
): Promise<RouterRawSnapshot> {
  const reqs: BatchReq[] = [
    { object: 'uci', method: 'get', params: { config: 'wireless' } },
    { object: 'uci', method: 'get', params: { config: 'network' } },
    { object: 'uci', method: 'get', params: { config: 'dhcp' } },
    { object: 'uci', method: 'get', params: { config: 'firewall' } },
    { object: 'uci', method: 'get', params: { config: 'uhttpd' } },
    { object: 'uci', method: 'get', params: { config: 'system' } },
    { object: 'uci', method: 'get', params: { config: 'sqm' } },
    { object: 'uci', method: 'get', params: { config: 'flux' } },
    { object: 'system', method: 'info' },
    { object: 'network.interface', method: 'dump' },
    { object: 'flux.mesh', method: 'info' },
    { object: 'rc', method: 'list' },
    { object: 'uci', method: 'get', params: { config: 'usteer' } },
    { object: 'usteer', method: 'remote_hosts' }
  ];
  const [batch, timeSt, noPassword, dhcpAsk] = await Promise.all([
    client.callBatch(reqs, TIMEOUT_MS.nodeBatch),
    readRouterTimeState((obj, meth, p, o) => client.call(obj, meth, p, o)).catch(() => null),
    hasNoRootPassword(client),
    // An access point is not meant to hand out addresses. A refusal (read-only sign-in, older helper) = not known.
    role === 'gateway' ? client.callBatch([{ object: 'flux.monitor', method: 'dhcp_servers' }], TIMEOUT_MS.dhcpAsk) : []
  ]);
  const otherDhcp = batchReply(dhcpAsk[0], MonitorDhcpServers, 'flux.monitor.dhcp_servers')?.servers;
  // A failed or malformed entry reads as "no data" ({} / null), as before.
  const vals = (i: number) => batchReply(batch[i], UciConfigReply, 'uci.get')?.values ?? {};
  const ifaceList = batchReply(batch[9], InterfaceDump, 'network.interface.dump')?.interface ?? [];
  const wanDump = ifaceList.find((x) => x.interface === 'wan' || x.interface === 'wwan') ?? null;
  const meshInfo = batchReply(batch[10], MeshInfo, 'flux.mesh.info');
  const rcList = batchReply(batch[11], RcList, 'rc.list');
  // Failed (usteer stopped or not installed) = null: the peer check is skipped, never guessed.
  // HW-173: ubus returns [0] with no data element when usteer hears zero peers; treat ok + undefined/null as [].
  const peersRaw = batch[13];
  const usteerPeers = !peersRaw?.ok
    ? null
    : peersRaw.data === undefined || peersRaw.data === null
      ? []
      : typeof peersRaw.data === 'object' && !Array.isArray(peersRaw.data)
        ? Object.keys(peersRaw.data as Record<string, unknown>)
        : null;
  const usteerPresent = Boolean(meshInfo?.usteer);
  const dawnPresent = Boolean(meshInfo?.dawn);
  // HW-169: prefer live rc.list running state so an enabled-but-stopped usteer is always caught.
  const usteerActive =
    rcList?.usteer && typeof rcList.usteer.running === 'boolean'
      ? rcList.usteer.running
      : typeof meshInfo?.usteer_active === 'boolean'
        ? meshInfo.usteer_active
        : usteerPresent;
  const dawnActive =
    typeof meshInfo?.dawn_active === 'boolean'
      ? meshInfo.dawn_active
      : rcList?.dawn
        ? Boolean(rcList.dawn.running || rcList.dawn.enabled)
        : dawnPresent;

  return {
    ip,
    name,
    role,
    profileRev,
    ...(noPassword === null ? {} : { noRootPassword: noPassword }),
    wireless: vals(0),
    network: vals(1),
    dhcp: vals(2),
    firewall: vals(3),
    uhttpd: vals(4),
    system: vals(5),
    sqm: vals(6),
    flux: vals(7),
    sysInfo: batchReply(batch[8], SystemInfo, 'system.info'),
    wanDump,
    usteerPresent,
    dawnPresent,
    usteerActive,
    dawnActive,
    usteer: vals(12),
    usteerPeers,
    ...(typeof meshInfo?.wnm === 'boolean' ? { wnm: meshInfo.wnm } : {}),
    ...(otherDhcp ? { otherDhcp } : {}),
    timeDriftSec: timeSt?.driftSec,
    routerEpochSec: timeSt?.routerEpochSec,
    buildDateSec: timeSt?.buildDateSec
  };
}

/** Run full Config Health & Drift audit across Gateway and all Mesh/Monitored beacons. */
export async function runFleetConfigAudit(): Promise<FleetAuditReport> {
  const gen = auditGeneration;
  fleetAuditState.update((s) => ({ ...s, loading: true, lastError: '' }));
  try {
    const [gwProfile, boardRes, lanRes, localMeshRes, nodesRes] = await Promise.all([
      readGatewayMainWifiProfile(),
      callChecked(BoardInfo, 'system', 'board').catch(() => null),
      getUciSection('network', 'lan').catch((): UciSection => ({})),
      callChecked(MeshStatus, 'flux.mesh', 'status', {}).catch(() => null),
      callChecked(MeshNodes, 'flux.mesh', 'nodes', { refresh: false }).catch(() => ({ nodes: [] }))
    ]);
    const localIp = optStr(lanRes.ipaddr || OPENWRT_LAN_IP).split('/')[0]!; // split() always yields at least one element
    const localName = boardRes?.hostname || 'Gateway';
    const localIsAgent = localMeshRes?.role === 'agent';
    const localRole: 'gateway' | 'adopt' | 'monitor' = localIsAgent
      ? (localMeshRes?.mode === 'monitor' ? 'monitor' : 'adopt')
      : 'gateway';
    const gwIp = localIsAgent && localMeshRes?.gateway_ip ? localMeshRes.gateway_ip.trim() : localIp;
    const gwName = localIsAgent ? gwIp : localName;
    const rawNodes = nodesRes.nodes;
    notePairing(rawNodes);
    const seenRemoteIps = new Set<string>([localIp, gwIp]);
    const remoteNodes = localIsAgent
      ? []
      : rawNodes.filter((n) => {
          const ip = String(n?.ip || '').trim();
          if (!n || n.self || n.role === 'controller' || !ip || seenRemoteIps.has(ip)) return false;
          seenRemoteIps.add(ip);
          return true;
        });
    const hasAdoptedBeacons = remoteNodes.some((n) => n.mode !== 'monitor');
    const adoptedPeers = remoteNodes.filter((n) => n.mode !== 'monitor').map((n) => ({ ip: String(n.ip).trim(), name: String(n.name || n.hostname || n.ip) }));

    const remoteIps = remoteNodes.map((n) => String(n.ip).trim()).filter(Boolean);
    if (remoteIps.length) {
      await autoAuthenticateBeacons(remoteIps).catch(() => {});
    }

    const localRev = localIsAgent ? String(localMeshRes?.profile_rev || '') : gwProfile.profileRev;
    const localRaw = await fetchRouterRawSnapshot(localIp, localName, localRole, localRev, defaultUbusClient);
    const gwCountry = localIsAgent ? undefined : (getCountry(localRaw.wireless) || gwProfile.country);
    const gwSummary = auditRouterSnapshot(localRaw, {
      gatewayIp: gwIp,
      gatewayCountry: gwCountry,
      gatewayProfileRev: localIsAgent ? '' : gwProfile.profileRev,
      hasAdoptedBeacons,
      adoptedPeers
    });

    const summaries: RouterAuditSummary[] = [gwSummary];

    await Promise.all(
      remoteNodes.map(async (n) => {
        const ip = String(n.ip).trim();
        const name = String(n.name || ip);
        const role: 'adopt' | 'monitor' = n.mode === 'monitor' ? 'monitor' : 'adopt';
        const rev = String(n.profile_rev || '');
        const auth = getBeaconAuthState(ip);

        if (!auth.authenticated) {
          const outOfSync = role === 'adopt' && Boolean((gwProfile.profileRev && rev && rev !== gwProfile.profileRev) || get(meshSyncState).outOfSyncIps.includes(ip));
          const findings: AuditFinding[] = [];
          if (outOfSync) {
            findings.push({
              id: `${ip}:adopted-out-of-sync:global`,
              ruleId: 'adopted-out-of-sync',
              routerIp: ip,
              routerName: name,
              routerRole: 'adopt',
              severity: 'warning',
              category: 'sync',
              title: 'Adopted AP Wi-Fi profile is out of sync',
              description: 'Sign in to this beacon to push the latest Gateway Wi-Fi configuration.',
              fixable: false
            });
          }
          summaries.push({
            ip,
            name,
            role,
            authenticated: false,
            reachable: true,
            profileRev: rev,
            outOfSync,
            findings,
            drift: []
          });
          return;
        }

        try {
          const raw = await fetchRouterRawSnapshot(ip, name, role, rev, getBeaconClient(ip));
          summaries.push(
            auditRouterSnapshot(raw, {
              gatewayIp: gwIp,
              gatewayCountry: gwCountry,
              gatewayProfileRev: gwProfile.profileRev,
              hasAdoptedBeacons,
              gatewaySnapshot: localIsAgent ? undefined : localRaw
            })
          );
        } catch {
          summaries.push({
            ip,
            name,
            role,
            authenticated: true,
            reachable: false,
            profileRev: rev,
            outOfSync: role === 'adopt',
            findings: [
              {
                id: `${ip}:beacon-unreachable:global`,
                ruleId: 'beacon-unreachable',
                routerIp: ip,
                routerName: name,
                routerRole: role,
                severity: 'warning',
                category: 'sync',
                title: 'Beacon did not respond',
                description: 'Verify Ethernet cable/Wi-Fi uplink and power on this access point.',
                fixable: false
              }
            ],
            drift: []
          });
        }
      })
    );

    const allFindings = summaries.flatMap((r) => r.findings);
    const report: FleetAuditReport = {
      generatedAt: Date.now(),
      localIp,
      gatewayIp: gwIp,
      gatewayName: gwName,
      gatewayProfileRev: gwProfile.profileRev,
      routers: summaries,
      findings: allFindings
    };
    if (gen === auditGeneration) fleetAuditState.set({ loading: false, lastRunAt: report.generatedAt, report, lastError: '' });
    if (gen === auditGeneration) noteRootPasswords(summaries, localIp);
    return report;
  } catch (e) {
    const msg = errorText(e, tr('audit.couldNotCompleteConfigHealth', 'Could not complete Config Health scan.'));
    if (gen === auditGeneration) fleetAuditState.update((s) => ({ ...s, loading: false, lastError: msg }));
    throw e;
  }
}

/** Roaming health rules shown on the Mesh Wi-Fi page (Config Health shows them too, among the rest). */
const MESH_ROAM_RULES = new Set<string>([...ROAM_RULES, 'fast-roaming-off']);

export interface GatewayRoamingHealth {
  gatewayIp: string;
  peers: number;
  findings: AuditFinding[];
}

/**
 * Roaming health of this Gateway for the Mesh Wi-Fi page. null on an Adopted/Monitored AP (its roaming is set on
 * the Gateway). No Adopted AP yet = nothing to roam between: no findings.
 */
export async function readGatewayRoamingHealth(): Promise<GatewayRoamingHealth | null> {
  const [status, nodesRes, lanRes, boardRes] = await Promise.all([
    callChecked(MeshStatus, 'flux.mesh', 'status', {}),
    callChecked(MeshNodes, 'flux.mesh', 'nodes', { refresh: false }),
    getUciSection('network', 'lan').catch((): UciSection => ({})),
    callChecked(BoardInfo, 'system', 'board').catch(() => null)
  ]);
  if (status?.role === 'agent') return null;
  const gatewayIp = optStr(lanRes.ipaddr || OPENWRT_LAN_IP).split('/')[0]!;
  const adoptedPeers = nodesRes.nodes
    .filter((n) => n && !n.self && n.role !== 'controller' && n.mode !== 'monitor' && String(n.ip || '').trim())
    .map((n) => ({ ip: String(n.ip).trim(), name: String(n.name || n.hostname || n.ip) }));
  if (!adoptedPeers.length) return { gatewayIp, peers: 0, findings: [] };
  const snap = await fetchRouterRawSnapshot(gatewayIp, boardRes?.hostname || 'Gateway', 'gateway', '', defaultUbusClient);
  const sum = auditRouterSnapshot(snap, { gatewayIp, hasAdoptedBeacons: true, adoptedPeers });
  return { gatewayIp, peers: adoptedPeers.length, findings: sum.findings.filter((f) => MESH_ROAM_RULES.has(f.ruleId)) };
}

/** Fix roaming findings on this Gateway (apply-with-rollback, then sync the Adopted APs), as Config Health does. */
export function fixGatewayRoamingHealth(h: GatewayRoamingHealth, ids?: string[]): Promise<FixExecutionResult> {
  const pick = h.findings.filter((f) => f.fixable && MESH_ROAM_RULES.has(f.ruleId) && (!ids || ids.includes(f.id)));
  return applyAuditFixes(pick, { gatewayIp: h.gatewayIp, localIp: h.gatewayIp });
}

export interface FixExecutionResult {
  applied: number;
  failed: { findingId: string; error: string }[];
  syncedAdoptedCount: number;
  outOfSyncIps: string[];
}

/** One line saying what applying this fix changes (shown before Fix all / Fix selected). */
export function fixChangeSummary(f: AuditFinding): string {
  const what = f.fixLabel || f.description;
  const bits = [what];
  if (f.ruleId === 'guest-iot-lan-leak') bits.push('Deletes the firewall rule.');
  if (f.ruleId === 'weak-wifi-key') bits.push('Changes the Wi-Fi password; devices must reconnect with the new one.');
  if (f.requiresRestart) bits.push('Wi-Fi or services restart briefly.');
  return bits.filter(Boolean).join(' ');
}

/**
 * Apply one or multiple selected Config Health fixes cleanly via UCI + rollback-safety,
 * respecting concurrent LuCI edits (`findExternalUciChanges`) and auto-syncing Adopted APs
 * whenever Gateway Main LAN Wi-Fi settings change (Option B).
 */
export async function applyAuditFixes(
  findings: AuditFinding[],
  opts: {
    gatewayIp: string;
    localIp?: string;
    choices?: Record<string, string>;
    passphrases?: Record<string, string>;
  }
): Promise<FixExecutionResult> {
  const byRouter = new Map<string, AuditFinding[]>();
  for (const f of findings) {
    if (!f.fixable) continue;
    const list = byRouter.get(f.routerIp) ?? [];
    list.push(f);
    byRouter.set(f.routerIp, list);
  }

  let applied = 0;
  let gatewayWifiTouched = false;
  const failed: { findingId: string; error: string }[] = [];

  for (const [routerIp, list] of byRouter.entries()) {
    const isLocal = Boolean(opts.localIp && routerIp === opts.localIp);
    const isGw = routerIp === opts.gatewayIp || list[0]?.routerRole === 'gateway';
    const client = isLocal || isGw ? defaultUbusClient : getBeaconClient(routerIp);

    // Execute special non-UCI / sync fixes directly first
    const uciFixes: AuditFinding[] = [];
    for (const f of list) {
      if (f.ruleId === 'adopted-out-of-sync') {
        const sr = await syncSingleAdoptedBeacon(routerIp);
        if (sr.ok) applied++;
        else failed.push({ findingId: f.id, error: sr.error || 'Sync failed' });
      } else if (f.ruleId === 'clock-drift') {
        try {
          const stepped = await ensureRouterClockSynced({
            callFn: (obj, method, args, opts2) => client.call(obj, method, args, opts2)
          });
          if (stepped.status !== 'ok' && stepped.status !== 'corrected') {
            throw new Error(stepped.message);
          }
          await configureBeaconTimeAndCountry(
            { gatewayIp: opts.gatewayIp, applyTimezone: false, applyCountry: false, isGateway: isGw },
            client
          );
          applied++;
        } catch (e) {
          failed.push({ findingId: f.id, error: errorText(e, tr('audit.clockSyncFailed', 'Clock sync failed')) });
        }
      } else if (f.ruleId === ('roam-usteer-stopped' satisfies RoamRuleId)) {
        try {
          await client.call('rc', 'init', { name: 'usteer', action: 'enable' }, { retries: 0 });
          await client.call('rc', 'init', { name: 'usteer', action: 'restart' }, { retries: 0 });
          applied++;
        } catch (e) {
          failed.push({ findingId: f.id, error: errorText(e, tr('audit.couldNotStartUsteer', 'Could not start usteer')) });
        }
      } else if (f.ruleId === 'dual-steering-daemons') {
        try {
          await client.call('rc', 'init', { name: 'dawn', action: 'stop' }, { retries: 0 }).catch(() => {});
          await client.call('rc', 'init', { name: 'dawn', action: 'disable' }, { retries: 0 });
          await client.call('rc', 'init', { name: 'usteer', action: 'enable' }, { retries: 0 }).catch(() => {});
          applied++;
        } catch (e) {
          failed.push({ findingId: f.id, error: errorText(e, tr('audit.couldNotDisableDawn', 'Could not disable dawn')) });
        }
      } else {
        uciFixes.push(f);
      }
    }

    if (!uciFixes.length) continue;

    // Abort safely if external uncommitted changes exist outside Flux
    const configsNeeded = ['firewall', 'wireless', 'uhttpd', 'dhcp', 'sqm', 'usteer'];
    let ext: Record<string, unknown[][]>;
    try {
      ext = await client.findExternalUciChanges(configsNeeded);
    } catch (e) {
      for (const f of uciFixes) failed.push({ findingId: f.id, error: `${errorText(e, tr('audit.couldNotCheckForPending', 'Could not check for pending changes'))} (${f.routerName}). Nothing was changed.` });
      continue;
    }
    if (Object.keys(ext).length > 0) {
      for (const f of uciFixes) {
        failed.push({
          findingId: f.id,
          error: `Uncommitted changes exist outside Flux (${Object.keys(ext).join(', ')}) on ${f.routerName}.`
        });
      }
      continue;
    }

    let routerUciCount = 0;
    let reloadSqm = false;
    let reloadFw = false;

    for (const f of uciFixes) {
      try {
        const sec = f.meta?.section || '';
        const chosen = opts.choices?.[f.id] ?? f.defaultOption ?? '';
        switch (f.ruleId) {
          case 'wan-open-input':
            await client.uciSet('firewall', sec, { input: 'REJECT' });
            reloadFw = true;
            routerUciCount++;
            break;
          case 'wan-open-admin-rule':
            await client.uciSet('firewall', sec, { enabled: '0' });
            reloadFw = true;
            routerUciCount++;
            break;
          case 'restore-stock-icmp-rule':
            // HW-29: enabled is fw4's default: remove the option, as LuCI does.
            await client.uciDelete('firewall', sec, 'enabled');
            reloadFw = true;
            routerUciCount++;
            break;
          case 'guest-iot-lan-leak':
            await client.uciDelete('firewall', sec);
            reloadFw = true;
            routerUciCount++;
            break;
          case 'legacy-wifi-enc': {
            const enc = chosen || 'sae-mixed';
            const roam = fastRoamingOptions(enc, true);
            await client.uciSet('wireless', sec, { encryption: enc, ...roam });
            await stageRoamCodes(client);
            if (isGw) gatewayWifiTouched = true;
            routerUciCount++;
            break;
          }
          case 'weak-wifi-key': {
            const pw = (opts.passphrases?.[f.id] || '').trim();
            if (pw.length < 12) throw new Error(tr('audit.passphraseMustBeAtLeast', 'Passphrase must be at least 12 characters.'));
            await client.uciSet('wireless', sec, { key: pw });
            if (isGw) gatewayWifiTouched = true;
            routerUciCount++;
            break;
          }
          case 'wps-enabled':
            await client.uciSet('wireless', sec, { wps_pushbutton: '0' });
            routerUciCount++;
            break;
          case 'missing-bridge-isolate':
            await client.uciSet('wireless', sec, { bridge_isolate: '1' });
            routerUciCount++;
            break;
          case 'fast-roaming-off':
            await client.uciSet('wireless', sec, { ieee80211r: '1', ft_over_ds: '0' });
            await client.uciDelete('wireless', sec, FT_KEY_LOCAL).catch(() => {}); // OpenWrt's per-security default (U-FT-KEYHOLDER)
            await stageRoamCodes(client);
            if (isGw) gatewayWifiTouched = true;
            routerUciCount++;
            break;
          case 'plain-http-ui': {
            // The redirect would break a plain-HTTP management path mid-apply; require HTTPS to already work.
            const viaHttp = client === defaultUbusClient
              ? typeof location !== 'undefined' && location.protocol === 'http:'
              : client.getTransportScheme() !== 'https';
            if (viaHttp) {
              throw new Error(
                client === defaultUbusClient
                  ? 'Turn on the HTTPS redirect from Administration so the page can move to https:// safely.'
                  : `Sign in to ${f.routerName} over HTTPS before enabling its HTTPS redirect.`
              );
            }
            const problem = await httpsRedirectProblem(client);
            if (problem) throw new Error(problem);
            await client.uciSet('uhttpd', sec, { redirect_https: '1' });
            routerUciCount++;
            break;
          }
          case 'offload-bypasses-sqm':
            if (chosen === 'disable_sqm') {
              // Only "no sqm config" means nothing to disable; any other failed read must not report "Applied".
              const sqUci = await getUciConfig('sqm', client).catch((e: unknown) => {
                if (e instanceof UbusError && e.code === UBUS_NOT_FOUND) return noUci();
                throw e;
              });
              for (const [qid, qv] of Object.entries(sqUci)) {
                if (qv['.type'] === 'queue') await client.uciSet('sqm', qid, { enabled: '0' });
              }
              reloadSqm = true;
            } else {
              await client.uciSet('firewall', sec, { flow_offloading: '0', flow_offloading_hw: '0' });
              reloadFw = true;
            }
            routerUciCount++;
            break;
          case 'dns-rebind-off':
            await client.uciSet('dhcp', sec, { rebind_protection: '1' });
            routerUciCount++;
            break;
          case 'country-unset': {
            const country = String(chosen || '').trim().toUpperCase();
            if (!/^[A-Z]{2}$/.test(country)) throw new Error(tr('audit.chooseAValidTwoLetter', 'Choose a valid two-letter country code.'));
            const wUci = await getUciConfig('wireless', client);
            let wrote = false;
            for (const [wid, wv] of Object.entries(wUci)) {
              if (wv['.type'] === 'wifi-device') { await client.uciSet('wireless', wid, { country }); wrote = true; }
            }
            if (!wrote) throw new Error(tr('audit.noWiFiRadioFound', 'No Wi-Fi radio found on {routerName}. Nothing was changed.', { routerName: f.routerName }));
            // The Gateway's country is part of the Wi-Fi profile synced to Adopted APs.
            if (isGw) gatewayWifiTouched = true;
            routerUciCount++;
            break;
          }
          case 'country-mismatch': {
            const country = String(f.meta?.country ?? '').trim().toUpperCase();
            const wUci = await getUciConfig('wireless', client);
            let wrote = false;
            for (const [wid, wv] of Object.entries(wUci)) {
              if (wv['.type'] !== 'wifi-device') continue;
              if (country) await client.uciSet('wireless', wid, { country });
              else await client.uciDelete('wireless', wid, 'country');
              wrote = true;
            }
            if (!wrote) throw new Error(tr('audit.noWiFiRadioFound', 'No Wi-Fi radio found on {routerName}. Nothing was changed.', { routerName: f.routerName }));
            routerUciCount++;
            break;
          }
          // Roaming health (U-ROAM-HEALTH). Wireless ones are the Gateway's main networks: sync APs after.
          case 'roam-kv-off':
            // As flux.mesh set_roaming: 802.11v only where this router's wpad has it.
            await client.uciSet('wireless', sec, f.meta?.wnm === '0' ? { ieee80211k: '1' } : { ieee80211k: '1', ieee80211v: '1', bss_transition: '1' });
            if (isGw) gatewayWifiTouched = true;
            routerUciCount++;
            break;
          case 'roam-mobility-domain':
            await client.uciDelete('wireless', sec, 'mobility_domain');
            if (isGw) gatewayWifiTouched = true;
            routerUciCount++;
            break;
          case 'roam-ft-key-local':
            await client.uciDelete('wireless', sec, FT_KEY_LOCAL);
            if (isGw) gatewayWifiTouched = true;
            routerUciCount++;
            break;
          case 'roam-random-bssid':
            await client.uciDelete('wireless', sec, 'macaddr');
            if (isGw) gatewayWifiTouched = true;
            routerUciCount++;
            break;
          case 'roam-usteer-network': {
            const usec = sec || usteerSectionName(await getUciConfig('usteer', client));
            if (!usec) throw new Error(tr('audit.noUsteerSection', 'usteer has no settings section on {routerName}. Nothing was changed.', { routerName: f.routerName }));
            await client.uciSet('usteer', usec, { network: 'lan' });
            routerUciCount++;
            break;
          }
          case 'adopted-dhcp-active':
            await client.uciSet('dhcp', 'lan', { ignore: '1', ra: 'disabled', dhcpv6: 'disabled', ndp: 'disabled' });
            routerUciCount++;
            break;
        }
      } catch (e) {
        failed.push({ findingId: f.id, error: errorText(e, tr('audit.stageFailed', 'Stage failed')) });
      }
    }

    if (routerUciCount > 0) {
      try {
        // Confirm only after the router keeps answering; otherwise rpcd rolls the fixes back.
        // A failed reload is reported, not hidden. The firewall reloads inside the rollback window (S-37).
        const reloadErrors: string[] = [];
        const reloadFirewall = async () => {
          await client.call('rc', 'init', { name: 'firewall', action: 'reload' }, { retries: 0 }).catch((e: unknown) => { reloadErrors.push(`firewall: ${e instanceof Error && e.message ? e.message : 'reload failed'}`); });
        };
        await applyWithVerifiedConfirm({ client, configs: configsNeeded, timeout: 90, ...(reloadFw ? { beforeVerify: reloadFirewall } : {}) });
        applied += routerUciCount;
        if (reloadSqm) await client.call('rc', 'init', { name: 'sqm', action: 'restart' }, { retries: 0 }).catch((e: unknown) => { reloadErrors.push(`sqm: ${e instanceof Error && e.message ? e.message : 'restart failed'}`); });
        if (reloadErrors.length) {
          failed.push({ findingId: uciFixes[0]!.id, error: `Saved on ${uciFixes[0]!.routerName}, but the service did not reload (${reloadErrors.join('; ')}). Reload it or reboot the router.` });
        }
      } catch (e) {
        for (const c of configsNeeded) await client.uciRevert(c).catch(() => {});
        // Findings that already failed while staging are not counted a second time.
        const already = new Set(failed.map((x) => x.findingId));
        for (const f of uciFixes) if (!already.has(f.id)) failed.push({ findingId: f.id, error: errorText(e, tr('audit.applyFailed', 'Apply failed')) });
      }
    }
  }

  let syncedAdoptedCount = 0;
  let outOfSyncIps: string[] = [...get(meshSyncState).outOfSyncIps];
  if (gatewayWifiTouched) {
    try {
      const syncRes = await syncAdoptedBeacons();
      syncedAdoptedCount = syncRes.syncedIps.length;
      outOfSyncIps = syncRes.outOfSyncIps;
    } catch { /* ignore if no beacons */ }
  }

  return { applied, failed, syncedAdoptedCount, outOfSyncIps };
}
