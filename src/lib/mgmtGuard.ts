// Management-path detection & anti-lockout risk assessment (AGENTS.md §4).
import { call } from './ubus';
import { wirelessStatus } from './net';
import { isRouterLink } from './routerLinks';
import { isIpv4, isIpv6, isNetmask, ip4ToInt, maskToPrefix, prefixToMask } from './validate';

export interface MgmtRiskReport {
  hasRisk: boolean;
  warnings: string[];
  newUrl?: string | undefined;
}

export function isSameSubnet(ipA: string, maskA: string, ipB: string): boolean {
  if (!isIpv4(ipA) || !isIpv4(ipB) || !isNetmask(maskA)) return false;
  const p = maskToPrefix(maskA);
  const netMask = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
  return (ip4ToInt(ipA) & netMask) === (ip4ToInt(ipB) & netMask);
}

export type ManagementPath = 'yes' | 'no' | 'unknown';

/**
 * Does this interface carry the browser's own connection? `host` is `location.hostname`.
 * IPv4: any interface address on the same subnet. IPv6: exact address match (a miss cannot rule it
 * out). A host name cannot be mapped to an interface, so it is 'unknown': callers must ask first.
 */
export function carriesManagementPath(iface: { ipv4: string[]; ipv6: string[] }, host: string): ManagementPath {
  const h = host.replace(/^\[|\]$/g, '');
  if (isIpv4(h)) {
    const onSubnet = iface.ipv4.some((cidr) => {
      const [addr = '', prefix = '32'] = cidr.split('/');
      return isSameSubnet(addr, prefixToMask(Number(prefix)), h);
    });
    return onSubnet ? 'yes' : 'no';
  }
  if (isIpv6(h)) {
    if (iface.ipv6.some((cidr) => (cidr.split('/')[0] ?? '').toLowerCase() === h.toLowerCase())) return 'yes';
    return iface.ipv6.length || iface.ipv4.length ? 'unknown' : 'no';
  }
  return 'unknown';
}

export function assessLanRisk(params: {
  prevIp: string;
  prevMask: string;
  nextIp: string;
  nextMask: string;
  prevDhcp: boolean;
  nextDhcp: boolean;
  browserHost?: string;
  protocol?: string;
}): MgmtRiskReport {
  const warnings: string[] = [];
  let newUrl: string | undefined;
  const host = (params.browserHost ?? (typeof location !== 'undefined' ? location.hostname : '')).trim();
  const proto = params.protocol ?? (typeof location !== 'undefined' ? location.protocol : 'http:');

  if (params.prevIp.trim() !== params.nextIp.trim()) {
    const viaPrevIp = host === params.prevIp.trim() || isIpv4(host);
    if (viaPrevIp && isIpv4(params.nextIp)) {
      newUrl = `${proto}//${params.nextIp.trim()}/flux/`;
      warnings.push(
        `Changing the router LAN IP from ${params.prevIp} to ${params.nextIp} will drop this connection; reconnect at ${newUrl}.`
      );
    } else {
      warnings.push(
        `Changing the router LAN IP from ${params.prevIp} to ${params.nextIp} moves the LAN gateway address.`
      );
    }
  }

  if (!isSameSubnet(params.nextIp, params.nextMask, params.prevIp) || params.prevMask !== params.nextMask) {
    warnings.push(
      `Changing the LAN subnet (${params.nextIp}/${params.nextMask}) requires connected devices to renew their IP addresses.`
    );
  }

  if (params.prevDhcp && !params.nextDhcp) {
    warnings.push(
      'Disabling the LAN DHCP server stops automatic IP assignment. Only do this if another DHCP server exists on this network.'
    );
  }

  return { hasRisk: warnings.length > 0, warnings, newUrl };
}

export function assessWirelessRisk(params: {
  bandLabel: string;
  radioDisabled: boolean;
  prevRadioDisabled: boolean;
  ssids: Array<{
    ssid: string;
    network: string;
    disabled: boolean;
    prevDisabled: boolean;
    connectedClients?: number;
  }>;
}): MgmtRiskReport {
  const warnings: string[] = [];
  const totalClients = params.ssids.reduce((acc, s) => acc + (s.connectedClients ?? 0), 0);

  if (!params.prevRadioDisabled && params.radioDisabled) {
    warnings.push(
      totalClients > 0
        ? `Disabling the ${params.bandLabel} radio will disconnect ${totalClients} currently associated wireless client(s).`
        : `Disabling the ${params.bandLabel} radio will turn off all Wi-Fi networks on this band.`
    );
  } else {
    for (const s of params.ssids) {
      if (!s.prevDisabled && s.disabled && (s.network === 'lan' || !s.network)) {
        const countNote = s.connectedClients && s.connectedClients > 0
          ? ` (${s.connectedClients} device(s) connected)`
          : '';
        warnings.push(`Disabling LAN Wi-Fi "${s.ssid || 'unnamed'}"${countNote} may drop wireless management access.`);
      }
    }
  }

  return { hasRisk: warnings.length > 0, warnings };
}

/** Probe currently associated stations per wifi interface (best-effort read-only). */
export async function getAssociatedCountsByIfname(): Promise<Record<string, number>> {
  const macs = await getAssociatedMacsByIfname();
  return Object.fromEntries(Object.entries(macs).map(([ifname, list]) => [ifname, list.length]));
}

/** The connected stations (upper-case MACs) per Wi-Fi interface; an interface that does not answer is left out. */
export async function getAssociatedMacsByIfname(): Promise<Record<string, string[]>> {
  const macs: Record<string, string[]> = {};
  try {
    const ws = await wirelessStatus();
    const ifnames: string[] = [];
    for (const radio of Object.values(ws ?? {})) {
      if (!radio || typeof radio !== 'object') continue;
      for (const iface of radio.interfaces ?? []) {
        if (iface?.ifname && !isRouterLink(iface.section)) ifnames.push(String(iface.ifname));
      }
    }
    await Promise.all(
      ifnames.map(async (ifname) => {
        try {
          const res = await call<{ clients?: Record<string, unknown> }>(`hostapd.${ifname}`, 'get_clients', {}, { retries: 0 });
          macs[ifname] = Object.keys(res?.clients ?? {}).map((m) => m.toUpperCase());
        } catch { /* ignore */ }
      })
    );
  } catch { /* ignore */ }
  return macs;
}
