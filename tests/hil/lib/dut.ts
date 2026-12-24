// Which router a reusable row drives. The s0 rows were written for the Gateway (R1); the same row is
// re-run for the Adopted AP and Monitored AP columns on R2 with HIL_COLUMN:
//   HIL_COLUMN=adopted   npm run hil -- --grep @sl1      (R2 must be an Adopted AP)
//   HIL_COLUMN=monitored npm run hil -- --grep @sl1      (R2 must be a Monitored AP)
// Unset (or "gw") = the Gateway, exactly as before. A re-run reports under its own matrix row id
// (rowId('A1') = A1 / A1-ADP / A1-MON), so a Gateway pass never counts for an AP column.
import { expect } from '@playwright/test';
import { GW, AP, sh, uciGet } from './router';

export type Column = 'gw' | 'adopted' | 'monitored';
const raw = process.env.HIL_COLUMN ?? '';
if (raw && !['gw', 'adopted', 'monitored'].includes(raw)) throw new Error(`HIL_COLUMN must be gw, adopted or monitored (got "${raw}")`);
export const COLUMN: Column = (raw || 'gw') as Column;
/** The router under test: R1 for the Gateway column, R2 for both AP columns. */
export const DUT = COLUMN === 'gw' ? GW : AP;
/** The other router (probe client, ping target, listener). */
export const PEER = DUT === GW ? AP : GW;
export const ON_AP = COLUMN !== 'gw';
const SUFFIX: Record<Column, string> = { gw: '', adopted: '-ADP', monitored: '-MON' };
/** Matrix row id for this column. */
export const rowId = (id: string): string => id + SUFFIX[COLUMN];

/** R2 really is in the mode this column claims (no check for the Gateway column: unchanged behaviour). */
export function expectColumn(): void {
  if (COLUMN === 'gw') return;
  expect(uciGet(AP, 'flux.mesh.role'), `R2 must be in the mesh for HIL_COLUMN=${COLUMN}`).toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode'), `R2 mode for HIL_COLUMN=${COLUMN}`).toBe(COLUMN === 'adopted' ? 'adopt' : 'monitor');
  expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe(GW);
}

interface IfaceDump {
  interface: string;
  up: boolean;
  'ipv4-address'?: { address: string }[];
  route?: { target: string; mask: number; nexthop: string }[];
}

/** The netifd interface that holds the router's IPv4 default route (wwan on R1, lan on a wired AP). */
export function uplinkOf(ip: string): { iface: string; address: string; nexthop: string } {
  const dump = (JSON.parse(sh(ip, 'ubus call network.interface dump')) as { interface: IfaceDump[] }).interface;
  for (const i of dump) {
    const r = i.up ? i.route?.find((x) => x.target === '0.0.0.0' && x.mask === 0) : undefined;
    if (r) return { iface: i.interface, address: i['ipv4-address']?.[0]?.address ?? '', nexthop: r.nexthop };
  }
  return { iface: '', address: '', nexthop: '' };
}

/** BSSID of the AP interface that broadcasts `ssid` on this router ('' when none): pins a probe client to R2. */
export function apBssidOf(ip: string, ssid: string, phy = 'phy0'): string {
  // `iw dev` lists phy1 (5 GHz) before phy0: an SSID on both bands must be looked up on the probe's own radio
  // (the probe client is R1's phy0, 2.4 GHz), or the pin is a 5 GHz BSSID it can never see.
  const out = sh(ip, 'iw dev');
  let addr = '';
  let mine = false;
  for (const line of out.split('\n')) {
    const t = line.trim();
    if (t.startsWith('Interface ')) { addr = ''; mine = t.slice(10).startsWith(`${phy}-`); }
    else if (t.startsWith('addr ')) addr = t.slice(5).trim().toLowerCase();
    else if (mine && t.startsWith('ssid ') && t.slice(5) === ssid) return addr;
  }
  return '';
}

/** fw4's ruleset is loaded on this router (a Wired AP may run with its firewall stopped). */
export const fw4Loaded = (ip: string): boolean => sh(ip, 'nft list table inet fw4 >/dev/null 2>&1 && echo y || echo n') === 'y';

/** dnsmasq is running on this router. */
export const dnsmasqRunning = (ip: string): boolean => sh(ip, 'pidof dnsmasq >/dev/null && echo y || echo n') === 'y';

/** Services that decide whether a Guest/IoT network on an AP can work, logged per row (product question). */
export function apServiceState(ip: string): { fw4: boolean; dnsmasq: boolean; firewallEnabled: boolean; wanDisabled: boolean } {
  return {
    fw4: fw4Loaded(ip),
    dnsmasq: dnsmasqRunning(ip),
    firewallEnabled: sh(ip, '/etc/init.d/firewall enabled && echo y || echo n') === 'y',
    wanDisabled: uciGet(ip, 'network.wan.disabled') === '1'
  };
}

/** True when the Gateway lists at least one online Adopted AP (rows that need one skip, with the reason, if not). */
export function gwHasAdoptedAp(): boolean {
  const n = (JSON.parse(sh(GW, `ubus call flux.mesh nodes '{"refresh":true}'`)) as { nodes?: { ip: string; mode: string; online: boolean }[] }).nodes ?? [];
  return n.some((x) => x.ip !== GW && x.mode === 'adopt' && x.online);
}
