// U-TD12 (TO_DO 12): WireGuard client kill switch.
// OpenVPN is intentionally out of scope per user decision (2026-12-20).
//
// How it works: while the kill switch is on, the tunnel interface leaves the WAN firewall zone and
// gets its own zone (`fluxvpn`, masquerading, LAN may forward into it). Then a fw4 rule
// "LAN → WAN: REJECT" for the chosen devices only stops traffic that would leave through the ISP
// link, i.e. exactly when the tunnel is down and the default route falls back to the WAN. Traffic
// through the tunnel is forwarded LAN → fluxvpn and never meets the rule. (Before this design the
// rule sat on LAN → WAN while the tunnel itself was in the WAN zone, so it blocked the tunnel too.)
// IPv6 to the WAN is always rejected for the same devices: a tunnel without IPv6 would otherwise
// leak it, and a tunnel with IPv6 carries it through `fluxvpn` anyway.
// Selected devices are matched by MAC address (covers IPv4 and IPv6, unlike an IPv4 match).
// Bypass destinations need policy routing (pbr): a pbr policy sends them out the WAN, and an
// ACCEPT rule ahead of the REJECT lets them through.
// Everything is staged and applied with rollback (applyWithVerifiedConfirm).
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getUciConfig, noUciIfMissing, type UciSection } from './schemas';
import { resolveWanZoneName, stageWanZone } from './firewall';
import { resolveWanSection } from './wan';
import { applyWithVerifiedConfirm } from './confirm';
import { isCidr4, isIfname, isIpv4, isMac } from './validate';

export const WG_KS_PREFIX = 'Flux-WG-KS';
export const WG_KS_SECTION = 'wg_ks';
/** Firewall zone that holds the tunnel while the kill switch is on (fw4 zone names: max 11 chars). */
export const WG_KS_ZONE = 'fluxvpn';
export const WG_KS_ZONE_SID = 'flux_vpn_zone';
export const WG_KS_FWD_SID = 'flux_vpn_fwd';
export const WG_KS_PBR_SID = 'flux_ks_bypass';

export interface WgKillSwitchConfig {
  enabled: boolean;
  iface: string;
  scope: 'all' | 'selected';
  /** MAC addresses when scope === 'selected'. */
  devices: string[];
  /** IPv4 addresses/networks that leave through the WAN instead of the tunnel (needs pbr). */
  bypass: string[];
}

export interface PlannedFwRule {
  name: string;
  src: string;
  dest: string;
  target: 'ACCEPT' | 'REJECT';
  family: 'ipv4' | 'ipv6';
  dest_ip?: string[];
  src_mac?: string[];
}

/** Problems in what the user typed: one message per bad entry (nothing is dropped silently). */
export function killSwitchInputErrors(
  cfg: Pick<WgKillSwitchConfig, 'enabled' | 'iface' | 'scope' | 'devices' | 'bypass'>
): string[] {
  if (!cfg.enabled) return [];
  const errs: string[] = [];
  if (!isIfname(cfg.iface)) errs.push(tr('vpn.ksNoIface', 'Choose the WireGuard connection the kill switch protects.'));
  if (cfg.scope === 'selected') {
    if (!cfg.devices.length) errs.push(tr('vpn.ksSelectDevice', 'Add at least one device (MAC address).'));
    for (const d of cfg.devices) if (!isMac(d)) errs.push(tr('vpn.ksBadMac', '"{v}" is not a MAC address.', { v: d }));
  }
  for (const b of cfg.bypass) {
    if (!isIpv4(b) && !isCidr4(b))
      errs.push(tr('vpn.ksBadBypass', '"{v}" is not an IPv4 address or network.', { v: b }));
    else if (/\/0$/.test(b))
      errs.push(tr('vpn.ksBypassAll', '"{v}" would send everything around the tunnel.', { v: b }));
  }
  return errs;
}

export function splitList(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((x) => x.trim())
        .filter(Boolean)
    )
  ];
}

/** fw4 rules in order: bypass ACCEPT first, then the REJECTs (fw4 keeps rule order). */
export function planKillSwitchRules(cfg: WgKillSwitchConfig, lanZone: string, wanZone: string): PlannedFwRule[] {
  if (!cfg.enabled) return [];
  const macs = cfg.scope === 'selected' ? cfg.devices.filter(isMac).map((d) => d.toLowerCase()) : [];
  if (cfg.scope === 'selected' && !macs.length) return [];
  const who = macs.length ? { src_mac: macs } : {};
  const rules: PlannedFwRule[] = [];
  const bypass = cfg.bypass.filter((b) => (isIpv4(b) || isCidr4(b)) && !/\/0$/.test(b));
  if (bypass.length) {
    rules.push({
      name: `${WG_KS_PREFIX}-Bypass`,
      src: lanZone,
      dest: wanZone,
      target: 'ACCEPT',
      family: 'ipv4',
      dest_ip: bypass,
      ...who
    });
  }
  rules.push({
    name: `${WG_KS_PREFIX}-Block-v4`,
    src: lanZone,
    dest: wanZone,
    target: 'REJECT',
    family: 'ipv4',
    ...who
  });
  rules.push({
    name: `${WG_KS_PREFIX}-Block-v6`,
    src: lanZone,
    dest: wanZone,
    target: 'REJECT',
    family: 'ipv6',
    ...who
  });
  return rules;
}

/** The admin's own device may be behind the kill switch (always possible: Flux can't see which device the browser is on). */
export function killSwitchAffectsEveryone(cfg: WgKillSwitchConfig): boolean {
  return cfg.enabled && cfg.scope === 'all';
}

const toArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? v.trim().split(/[\s,]+/) : [];

export function parseKillSwitch(flux: Record<string, UciSection>): WgKillSwitchConfig {
  const s = flux[WG_KS_SECTION];
  return {
    enabled: s?.enabled === '1',
    iface: typeof s?.iface === 'string' ? s.iface : '',
    scope: s?.scope === 'selected' ? 'selected' : 'all',
    devices: toArr(s?.devices),
    bypass: toArr(s?.bypass)
  };
}

export async function loadKillSwitch(client: UbusClient = defaultUbusClient): Promise<WgKillSwitchConfig> {
  return parseKillSwitch(await getUciConfig('flux', client).catch(noUciIfMissing));
}

function lanZoneName(fw: Record<string, UciSection>): string {
  for (const [id, v] of Object.entries(fw)) {
    if (v['.type'] !== 'zone') continue;
    if (toArr(v.network).includes('lan')) return typeof v.name === 'string' && v.name ? v.name : id;
  }
  return 'lan';
}

/**
 * Stage removal of everything the kill switch adds (rules, own zone + forwarding, pbr bypass) and put
 * the tunnel back into the WAN zone. Used when turning it off and when its WireGuard client is deleted.
 */
export async function stageKillSwitchRemoval(
  fw: Record<string, UciSection>,
  pbr: Record<string, UciSection> | null,
  iface: string,
  client: UbusClient
): Promise<void> {
  for (const [sec, v] of Object.entries(fw)) {
    if (v['.type'] === 'rule' && String(v.name ?? '').startsWith(WG_KS_PREFIX)) await client.uciDelete('firewall', sec);
  }
  if (fw[WG_KS_FWD_SID]) await client.uciDelete('firewall', WG_KS_FWD_SID);
  if (fw[WG_KS_ZONE_SID]) await client.uciDelete('firewall', WG_KS_ZONE_SID);
  if (pbr?.[WG_KS_PBR_SID]) await client.uciDelete('pbr', WG_KS_PBR_SID);
  if (iface && isIfname(iface) && fw[WG_KS_ZONE_SID] && toArr(fw[WG_KS_ZONE_SID]?.network).includes(iface)) {
    await stageWanZone(iface, true, client);
  }
}

/** Stage turning the kill switch off when its tunnel `iface` is deleted. Returns the extra configs to apply. */
export async function stageKillSwitchOffFor(iface: string, client: UbusClient = defaultUbusClient): Promise<string[]> {
  const flux = await getUciConfig('flux', client).catch(noUciIfMissing);
  const ks = parseKillSwitch(flux);
  if (!flux[WG_KS_SECTION] || ks.iface !== iface) return [];
  const [fw, pbr] = await Promise.all([
    getUciConfig('firewall', client),
    getUciConfig('pbr', client).catch(() => null)
  ]);
  await stageKillSwitchRemoval(fw, pbr, '', client);
  await client.uciSet('flux', WG_KS_SECTION, { enabled: '0', iface: '' });
  return pbr?.[WG_KS_PBR_SID] ? ['flux', 'pbr'] : ['flux'];
}

export async function saveKillSwitch(cfg: WgKillSwitchConfig, client: UbusClient = defaultUbusClient): Promise<void> {
  const errs = killSwitchInputErrors(cfg);
  if (errs.length) throw new Error(errs.join(' '));
  const [fw, flux, net] = await Promise.all([
    getUciConfig('firewall', client),
    getUciConfig('flux', client).catch(noUciIfMissing),
    getUciConfig('network', client)
  ]);
  const pbr = await getUciConfig('pbr', client).catch(() => null);
  if (cfg.enabled && cfg.bypass.length && !pbr) {
    throw new Error(
      tr(
        'vpn.ksBypassNeedsPbr',
        'Bypass addresses need the "VPN Policy Routing" (pbr) package. Install it under Software, or leave Bypass empty.'
      )
    );
  }
  if (cfg.enabled && net[cfg.iface]?.proto !== 'wireguard') {
    throw new Error(tr('vpn.invalidInterface', 'Invalid WireGuard interface name.'));
  }
  const prev = parseKillSwitch(flux);
  const configs = ['firewall', 'flux'];

  // Start from a clean slate, then add the current plan.
  await stageKillSwitchRemoval(fw, pbr, prev.iface, client);
  if (pbr?.[WG_KS_PBR_SID]) configs.push('pbr');

  if (cfg.enabled) {
    const [wanZone, wanSection] = await Promise.all([
      resolveWanZoneName(client),
      resolveWanSection(client).catch(() => 'wan')
    ]);
    const lanZone = lanZoneName(fw);
    await stageWanZone(cfg.iface, false, client);
    await client.uciAdd('firewall', 'zone', WG_KS_ZONE_SID, {
      name: WG_KS_ZONE,
      network: [cfg.iface],
      input: 'REJECT',
      output: 'ACCEPT',
      forward: 'REJECT',
      masq: '1',
      mtu_fix: '1'
    });
    await client.uciAdd('firewall', 'forwarding', WG_KS_FWD_SID, { src: lanZone, dest: WG_KS_ZONE });
    for (const r of planKillSwitchRules(cfg, lanZone, wanZone)) {
      const vals: Record<string, string | string[]> = {
        name: r.name,
        src: r.src,
        dest: r.dest,
        target: r.target,
        family: r.family,
        proto: 'all'
      };
      if (r.dest_ip) vals.dest_ip = r.dest_ip;
      if (r.src_mac) vals.src_mac = r.src_mac;
      await client.uciAdd('firewall', 'rule', undefined, vals);
    }
    if (cfg.bypass.length && pbr) {
      await client.uciAdd('pbr', 'policy', WG_KS_PBR_SID, {
        name: `${WG_KS_PREFIX} bypass`,
        dest_addr: cfg.bypass.join(' '),
        interface: wanSection,
        enabled: '1'
      });
      if (!configs.includes('pbr')) configs.push('pbr');
    }
  }

  const ksVals = {
    enabled: cfg.enabled ? '1' : '0',
    iface: cfg.iface,
    scope: cfg.scope,
    devices: cfg.scope === 'selected' ? cfg.devices.map((d) => d.toLowerCase()) : [],
    bypass: cfg.bypass
  };
  if (flux[WG_KS_SECTION]) await client.uciSet('flux', WG_KS_SECTION, ksVals);
  else await client.uciAdd('flux', 'vpn_killswitch', WG_KS_SECTION, ksVals);

  await applyWithVerifiedConfirm({ client, configs, timeout: 90 });
}
