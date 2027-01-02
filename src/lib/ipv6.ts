import { tr } from './i18n';
import { uciSet, uciAdd, uciDelete, defaultUbusClient, type UbusClient } from './ubus';
import { InterfaceDump, callChecked, getUciConfig } from './schemas';
import { isIpv6 } from './validate';
import { applyWithVerifiedConfirm } from './confirm';
import { findWan6Section } from './wan';
export { findWan6Section };

// Simplified IPv6 control: enable/disable the IPv6 WAN, and choose how the LAN
// hands out IPv6 (off / server / relay). Maps to network.wan6 + dhcp.lan ra/dhcpv6.
// In server mode the router can also announce specific IPv6 DNS servers to
// clients (RA + DHCPv6) via the dhcp.lan `dns` list; empty = announce itself.
export interface Ipv6Cfg { wanEnabled: boolean; lanMode: string; hasWan6: boolean; dns: string[]; }
export interface Ipv6WanStatus { delegatedPrefixes: string[]; hasGlobalAddress: boolean; missingPrefix: boolean; }

const EMPTY_STATUS: Ipv6WanStatus = { delegatedPrefixes: [], hasGlobalAddress: false, missingPrefix: false };

/** Reads delegated prefix(es) and missing-prefix state for the IPv6 WAN interface from `network.interface dump`. */
export function ipv6WanStatus(dump: InterfaceDump | null, wan6Name: string): Ipv6WanStatus {
  const iface = dump?.interface.find((i) => i.interface === wan6Name);
  if (!iface) return EMPTY_STATUS;
  const delegatedPrefixes = (iface['ipv6-prefix'] ?? [])
    .filter((p) => Boolean(p.address))
    .map((p) => `${p.address}/${p.mask ?? 64}`);
  const hasGlobalAddress = (iface['ipv6-address'] ?? []).some(
    (a) => Boolean(a.address) && !/^fe[89ab]/i.test(a.address ?? '')
  );
  return {
    delegatedPrefixes,
    hasGlobalAddress,
    missingPrefix: Boolean(iface.up && hasGlobalAddress && delegatedPrefixes.length === 0)
  };
}

/** Fetches live IPv6 WAN prefix status; returns empty status if the router dump is unavailable. */
export async function loadIpv6Status(client: UbusClient = defaultUbusClient): Promise<Ipv6WanStatus> {
  const [net, dump] = await Promise.all([
    getUciConfig('network', client),
    callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client).catch(() => null)
  ]);
  const wan6 = findWan6Section(net);
  return wan6 ? ipv6WanStatus(dump, wan6) : EMPTY_STATUS;
}

/** Normalize a UCI value that may be a string or an array into string[]. */
function toList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

type Sections = Record<string, Record<string, unknown>>;

/** The odhcpd/dnsmasq `dhcp` section serving the LAN: section `lan`, else the one with interface `lan`. */
export function findLanDhcpSection(dhcpVals: Sections): string {
  if (dhcpVals?.lan?.['.type'] === 'dhcp') return 'lan';
  for (const [id, s] of Object.entries(dhcpVals ?? {})) {
    if (s?.['.type'] === 'dhcp' && String(s.interface ?? '') === 'lan') return id;
  }
  return 'lan';
}

/** Reads both configs; a failed read throws (C-12): the form must not show a guessed "server" mode. */
async function readConfigs(): Promise<{ net: Sections; dhcp: Sections }> {
  const [net, dhcp] = await Promise.all([getUciConfig('network'), getUciConfig('dhcp')]);
  return { net, dhcp };
}

export async function loadIpv6(): Promise<Ipv6Cfg> {
  const { net, dhcp } = await readConfigs();
  const wan6 = findWan6Section(net);
  const wv = wan6 ? net[wan6] : null;
  const dv = dhcp[findLanDhcpSection(dhcp)] ?? {};
  // RA and DHCPv6 are separate options: when they differ (hybrid etc.) the mode is 'custom' and a
  // save leaves both alone instead of overwriting one with the other.
  // A missing option is off: odhcpd's own default for both.
  const ra = String(dv.ra ?? 'disabled');
  const dh = String(dv.dhcpv6 ?? 'disabled');
  return {
    hasWan6: !!wv,
    wanEnabled: wv ? wv.disabled !== '1' : true,
    lanMode: ra === dh ? ra : 'custom',
    dns: toList(dv.dns)
  };
}

export async function saveIpv6(c: Ipv6Cfg): Promise<void> {
  const mode = c.lanMode; // 'server' | 'relay' | 'disabled' | 'custom' (RA and DHCPv6 differ: left as is)
  if (!['server', 'relay', 'disabled', 'custom'].includes(mode)) throw new Error(tr('ipv6.unknownIpv6Mode', 'Unknown IPv6 mode'));
  const dns = mode === 'server' ? c.dns.map((s) => s.trim()).filter(Boolean) : [];
  const badDns = dns.find((x) => !isIpv6(x));
  if (badDns) throw new Error(tr('ipv6.isNotAValidIpv6', '"{badDns}" is not a valid IPv6 address', { badDns }));
  const { net, dhcp } = await readConfigs();
  const wan6 = findWan6Section(net);
  const lan = findLanDhcpSection(dhcp);
  // HW-25: on = remove `disabled` (netifd's default), as LuCI does, so off → on leaves the config as it was.
  if (c.hasWan6 && wan6) {
    if (!c.wanEnabled) await uciSet('network', wan6, { disabled: '1' });
    else if (net[wan6]?.disabled !== undefined) await uciDelete('network', wan6, 'disabled');
  }
  if (mode === 'custom') {
    await applyWithVerifiedConfirm({ configs: ['network', 'dhcp'] });
    return;
  }
  // Announced IPv6 DNS servers only apply in server mode; clear the list
  // otherwise so a mode switch doesn't leave stale entries behind.
  if (dns.length) {
    await uciSet('dhcp', lan, { ra: mode, dhcpv6: mode, dns });
  } else {
    // Writing an empty list leaves a bogus empty element, so set the modes and
    // remove the option entirely instead (same pattern as the WAN DNS field).
    await uciSet('dhcp', lan, { ra: mode, dhcpv6: mode });
    await uciDelete('dhcp', lan, 'dns');
  }
  // The odhcpd section for the upstream interface (the relay "master"), found by its interface.
  const masterId = Object.entries(dhcp).find(([, s]) => s?.['.type'] === 'dhcp' && wan6 && String(s.interface ?? '') === wan6)?.[0]
    ?? (dhcp[wan6]?.['.type'] === 'dhcp' ? wan6 : '');
  // Relay only works as a pair: the LAN relays, and the upstream interface is
  // the "master" it relays from (odhcpd needs ra/dhcpv6/ndp relay + master on
  // wan6). Without that half, relay mode hands out no IPv6 at all.
  if (mode === 'relay') {
    await uciSet('dhcp', lan, { ndp: 'relay' });
    if (c.hasWan6 && wan6) {
      const master = { interface: wan6, ignore: '1', ra: 'relay', dhcpv6: 'relay', ndp: 'relay', master: '1' };
      if (masterId) await uciSet('dhcp', masterId, master);
      else await uciAdd('dhcp', 'dhcp', wan6, master);
    }
  } else {
    await uciDelete('dhcp', lan, 'ndp');
    if (masterId) {
      const RELAY_OPTS = ['master', 'ra', 'dhcpv6', 'ndp'];
      // HW-26: the section relay created holds only interface + ignore '1' once the relay options go;
      // then delete it whole. A section with anything else in it (made by hand or LuCI) keeps the rest.
      const rest = Object.entries(dhcp[masterId] ?? {}).filter(([k]) => !k.startsWith('.') && !RELAY_OPTS.includes(k));
      const onlyRelayShell = rest.every(([k, v]) => k === 'interface' || (k === 'ignore' && String(v) === '1'));
      if (onlyRelayShell) await uciDelete('dhcp', masterId);
      else for (const opt of RELAY_OPTS) await uciDelete('dhcp', masterId, opt);
    }
  }
  await applyWithVerifiedConfirm({ configs: ['network', 'dhcp'] });
}
