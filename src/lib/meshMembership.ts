// This router's mesh membership (role/mode/Gateway), shared by every screen that behaves differently
// on an Adopted AP, so each page does not ask flux.mesh on its own.
import { derived, writable } from 'svelte/store';
import { registerLogoutHook } from './ubus';
import { MeshStatus, callChecked } from './schemas';

export interface MeshMembership { role: string; mode: string; gatewayIp: string; loaded: boolean }

const EMPTY: MeshMembership = { role: '', mode: '', gatewayIp: '', loaded: false };
export const meshMembership = writable<MeshMembership>(EMPTY);

/** An Adopted AP follows its Gateway: routing, firewall and extra networks are the Gateway's job. */
export const isAdoptedAp = derived(meshMembership, (m) => m.role === 'agent' && m.mode !== 'monitor');

let lastLoad = 0;
/** Re-reads membership (at most every 15 s unless forced); failures keep the last known value. */
export async function refreshMeshMembership(force = false): Promise<void> {
  if (!force && Date.now() - lastLoad < 15_000) return;
  lastLoad = Date.now();
  try {
    const st = await callChecked(MeshStatus, 'flux.mesh', 'status', {}, { retries: 0 });
    meshMembership.set({ role: st.role || 'standalone', mode: st.mode || '', gatewayIp: st.gateway_ip || '', loaded: true });
  } catch {
    meshMembership.update((m) => ({ ...m, loaded: true }));
  }
}

registerLogoutHook(() => { lastLoad = 0; meshMembership.set(EMPTY); });
