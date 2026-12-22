// Beacons list: names and modes read live from each signed-in beacon (mDNS discovery can be stale).
import { autoAuthenticateBeacons, getBeaconAuthState, getBeaconClient } from './beaconSession';
import { getBoard } from './net';
import type { UbusClient } from './ubus';
import type { MeshNode, MeshStatus } from './beaconsView';

export interface LivePeerDeps {
  autoAuthenticate: (ips: string[]) => Promise<unknown>;
  isAuthenticated: (ip: string) => boolean;
  clientFor: (ip: string) => UbusClient;
  hostnameOf: (client: UbusClient) => Promise<string | undefined>;
}

const defaultDeps: LivePeerDeps = {
  autoAuthenticate: (ips) => autoAuthenticateBeacons(ips),
  isAuthenticated: (ip) => getBeaconAuthState(ip).authenticated,
  clientFor: (ip) => getBeaconClient(ip),
  hostnameOf: async (client) => (await getBoard(client)).hostname
};

type LiveFields = Pick<MeshNode, 'name' | 'mode' | 'profile_rev' | 'backhaul'>;

/**
 * Online peers (not this router) get their hostname, mode, profile revision and backhaul from the
 * beacon itself when this tab is signed in to it. Anything that fails keeps the discovered values.
 */
export async function enrichLivePeerHostnames(
  nodes: MeshNode[],
  deps: LivePeerDeps = defaultDeps
): Promise<MeshNode[]> {
  const peerIps = nodes.filter((n) => !n.self && n.ip && n.online !== false).map((n) => String(n.ip));
  if (!peerIps.length) return nodes;
  await deps.autoAuthenticate(peerIps).catch(() => {});
  const liveByIp = new Map<string, LiveFields>();
  await Promise.all(
    peerIps.map(async (ip) => {
      if (!deps.isAuthenticated(ip)) return;
      try {
        const bClient = deps.clientFor(ip);
        const [hostname, st] = await Promise.all([
          deps.hostnameOf(bClient).catch(() => undefined),
          bClient.call<MeshStatus>('flux.mesh', 'status', {}, { retries: 0 }).catch(() => null)
        ]);
        const entry: LiveFields = {};
        if (hostname) entry.name = String(hostname);
        if (st?.mode) entry.mode = String(st.mode);
        if (st?.profile_rev !== undefined) entry.profile_rev = String(st.profile_rev || '');
        if (st?.backhaul) entry.backhaul = String(st.backhaul);
        if (Object.keys(entry).length) liveByIp.set(ip, entry);
      } catch {
        /* keep mDNS discovery fields */
      }
    })
  );
  if (!liveByIp.size) return nodes;
  return nodes.map((n) => (n.ip && liveByIp.has(n.ip) ? { ...n, ...liveByIp.get(n.ip) } : n));
}
