// This router's mesh membership (role/mode/Gateway), shared by every screen that behaves differently
// on an Adopted AP, so each page does not ask flux.mesh on its own.
import { derived, get, writable } from 'svelte/store';
import { registerLogoutHook } from './ubus';
import { MeshStatus, callChecked, getUciSection } from './schemas';
import { isIpv4 } from './validate';
import { tr } from './i18n';

export interface MeshMembership {
  role: string;
  mode: string;
  gatewayIp: string;
  loaded: boolean;
  /** HW-57: a Monitored AP whose own LAN DHCP is off (dhcp `ignore=1`): its clients get addresses from the Gateway. */
  ownDhcpOff?: boolean;
}

const EMPTY: MeshMembership = { role: '', mode: '', gatewayIp: '', loaded: false, ownDhcpOff: false };
export const meshMembership = writable<MeshMembership>(EMPTY);

/** An Adopted AP follows its Gateway: routing, firewall and extra networks are the Gateway's job. */
export function isAdopted(m: Pick<MeshMembership, 'role' | 'mode'>): boolean {
  return m.role === 'agent' && m.mode !== 'monitor';
}
export const isAdoptedAp = derived(meshMembership, isAdopted);

export interface MeshRoleLabel {
  text: string;
  /** Status colour, the same as everywhere else: Gateway blue, Adopted AP green, Monitored AP amber. */
  cls: 'st-gw' | 'st-ok' | 'st-sched';
  title: string;
}

/** This router's role for the top bar; null outside a mesh or while the role is not known (never guessed). */
export function meshRoleLabel(m: Pick<MeshMembership, 'role' | 'mode'>): MeshRoleLabel | null {
  if (m.role === 'controller') {
    return { text: tr('common.gateway', 'Gateway'), cls: 'st-gw', title: tr('meshRole.gatewayTitle', 'This router is the mesh Gateway') };
  }
  if (m.role !== 'agent') return null;
  return m.mode === 'monitor'
    ? { text: tr('common.monitoredAp', 'Monitored AP'), cls: 'st-sched', title: tr('meshRole.monitoredTitle', 'The Gateway watches this router; it keeps its own settings') }
    : { text: tr('common.adoptedAp', 'Adopted AP'), cls: 'st-ok', title: tr('meshRole.adoptedTitle', 'This router gets its Wi-Fi settings from the Gateway') };
}

/**
 * HW-57: a Monitored AP that hands out no addresses itself. It only bridges its clients to the
 * Gateway, so static addresses and pauses written here would never take effect.
 */
export function isMonitoredDhcpOff(m: Pick<MeshMembership, 'role' | 'mode' | 'ownDhcpOff'>): boolean {
  return m.role === 'agent' && m.mode === 'monitor' && m.ownDhcpOff === true;
}
export const monitoredDhcpOff = derived(meshMembership, isMonitoredDhcpOff);

/**
 * HW-57 (U-MON-DHCPOFF-2): on a Monitored AP with DHCP off, parental rules (pause, block, schedule,
 * bandwidth limit) would not take effect. A change is allowed there only when it leaves the rule off
 * (Resume, Unblock, schedule off, limit off or removed), so nothing gets stuck; elsewhere always.
 */
export function parentalChangeAllowed(locked: boolean, enabledAfter: boolean): boolean {
  return !locked || !enabledAfter;
}

/**
 * Static addresses (DHCP reservations) only work on the router that hands out addresses. An
 * Adopted AP's DHCP is off and its devices get addresses from the Gateway, so they are set there;
 * the same for a Monitored AP whose own DHCP is off (HW-57).
 */
export function staticLeasesOnGateway(m: Pick<MeshMembership, 'role' | 'mode' | 'ownDhcpOff'>): boolean {
  return isAdopted(m) || isMonitoredDhcpOff(m);
}

/**
 * Where static-address actions belong: 'pending' until the first membership read finishes (render
 * none, so an Adopted AP never flashes them), then 'gateway' on an Adopted AP or on a Monitored AP
 * whose own DHCP is off (HW-57), else 'here'. A read
 * that failed or reported no role counts as finished and not adopted, so a standalone router
 * without flux.mesh keeps its actions.
 */
export type StaticLeasePlace = 'pending' | 'here' | 'gateway';
export function staticLeasePlace(m: Pick<MeshMembership, 'role' | 'mode' | 'loaded' | 'ownDhcpOff'>): StaticLeasePlace {
  if (!m.loaded) return 'pending';
  return staticLeasesOnGateway(m) ? 'gateway' : 'here';
}

/** Flux on the Gateway, opened with the protocol this page uses; '' while the Gateway is unknown (or not an IPv4 address). */
export function gatewayFluxUrl(gatewayIp: string, protocol: string): string {
  return isIpv4(gatewayIp) ? `${protocol === 'https:' ? 'https:' : 'http:'}//${gatewayIp}/flux/` : '';
}

let lastLoad = 0;
/** Re-reads membership (at most every 15 s unless forced); failures keep the last known value. */
export async function refreshMeshMembership(force = false): Promise<void> {
  if (!force && Date.now() - lastLoad < 15_000) return;
  lastLoad = Date.now();
  try {
    const st = await callChecked(MeshStatus, 'flux.mesh', 'status', {}, { retries: 0 });
    const role = st.role || 'standalone';
    const mode = st.mode || '';
    // Only a Monitored AP needs its own DHCP state; a failed read keeps the actions (not "off").
    const ownDhcpOff = role === 'agent' && mode === 'monitor' ? await lanDhcpOff().catch(() => false) : false;
    meshMembership.set({ role, mode, gatewayIp: st.gateway_ip || '', loaded: true, ownDhcpOff });
  } catch {
    meshMembership.update((m) => ({ ...m, loaded: true }));
  }
}

/** A page has just read the mesh status itself: when role or mode changed, re-read the membership now. */
export function noteMeshStatus(st: { role?: string | undefined; mode?: string | undefined } | null | undefined): void {
  if (!st?.role) return;
  const m = get(meshMembership);
  if (m.role !== st.role || m.mode !== (st.mode || '')) void refreshMeshMembership(true);
}

/** The same reading as the LAN page (lib/lan.ts `loadLan`): `dhcp.lan.ignore` is '1'. */
async function lanDhcpOff(): Promise<boolean> {
  return String((await getUciSection('dhcp', 'lan')).ignore ?? '') === '1';
}

registerLogoutHook(() => { lastLoad = 0; meshMembership.set(EMPTY); });
