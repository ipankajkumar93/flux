// The other routers this Gateway manages (U-SCHED-AP, U-PKG-UPDATES): Adopted and Monitored APs from
// `flux.mesh nodes`, with whether this browser holds a session for each. Empty without flux-mesh.
import { defaultUbusClient, type UbusClient } from './ubus';
import { getBeaconAuthState } from './beaconSession';
import { MeshNodes, callChecked } from './schemas';

export interface MeshTarget {
  ip: string;
  name: string;
  kind: 'adopt' | 'mon';
  signedIn: boolean;
  /** LAN MAC from `flux.mesh nodes` (the Gateway's neighbour table); '' while unknown. */
  mac?: string;
}

/** Adopted and Monitored APs of this Gateway, from `flux.mesh nodes` (same rule as the Wi-Fi sync). */
export async function meshTargets(client: UbusClient = defaultUbusClient): Promise<MeshTarget[]> {
  const res = await callChecked(MeshNodes, 'flux.mesh', 'nodes', { refresh: false }, { retries: 0 }, client).catch(
    () => ({ nodes: [] })
  );
  const out: MeshTarget[] = [];
  for (const n of res.nodes) {
    const ip = String(n.ip || '').trim();
    if (!ip || n.self || n.role === 'controller' || n.role === 'standalone') continue;
    out.push({
      ip,
      name: String(n.name || n.hostname || ip),
      kind: n.mode === 'monitor' ? 'mon' : 'adopt',
      signedIn: getBeaconAuthState(ip).authenticated,
      mac: String(n.mac || '')
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
