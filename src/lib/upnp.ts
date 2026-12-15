// UPnP / NAT-PMP (miniupnpd) + active lease table.
import { call, uciGet, uciSet, uciAdd } from './ubus';
import { applyWithVerifiedConfirm } from './confirm';
import { resolveWanSection } from './wan';

export interface UpnpLease {
  proto: string;
  extPort: string;
  intIp: string;
  intPort: string;
  desc: string;
}

export interface UpnpState {
  installed: boolean;
  id: string;
  enabled: boolean;
  secure: boolean;
  leases: UpnpLease[];
}

const truthy = (v: unknown) => v === '1' || v === 1 || v === true;

function findCfg(values: any): { id: string; s: any } | null {
  for (const [id, s] of Object.entries<any>(values ?? {})) {
    if (s?.['.type'] === 'upnpd') return { id, s };
  }
  return null;
}

async function readLeases(leasePath = '/var/run/miniupnpd.leases'): Promise<UpnpLease[]> {
  for (const path of [leasePath, '/tmp/upnp.leases']) {
    try {
      const r = await call<any>('file', 'read', { path });
      const text = String(r?.data ?? '');
      const out: UpnpLease[] = [];
      for (const line of text.split('\n')) {
        // format: PROTO:EXTPORT:INTIP:INTPORT:EXPIRES:DESC
        const parts = line.trim().split(':');
        if (parts.length >= 6) { // indexes 0-3 are in range
          out.push({ proto: parts[0]!, extPort: parts[1]!, intIp: parts[2]!, intPort: parts[3]!, desc: parts.slice(5).join(':') });
        }
      }
      if (out.length) return out;
    } catch { /* try next */ }
  }
  return [];
}

export async function loadUpnp(): Promise<UpnpState> {
  try {
    const r = await uciGet('upnpd');
    const v = (r as any)?.values ?? r ?? {};
    const g = findCfg(v);
    if (!g) return { installed: true, id: 'config', enabled: false, secure: true, leases: [] };
    const enabled = truthy(g.s.enabled) || truthy(g.s.enable_upnp);
    const leases = enabled ? await readLeases(g.s.upnp_lease_file || '/var/run/miniupnpd.leases') : [];
    return {
      installed: true,
      id: g.id,
      enabled,
      secure: g.s.secure_mode === undefined ? true : truthy(g.s.secure_mode),
      leases
    };
  } catch {
    return { installed: false, id: 'config', enabled: false, secure: true, leases: [] };
  }
}

async function ensureSection(state: UpnpState): Promise<string> {
  const r = await uciGet('upnpd').catch(() => ({} as any));
  const v = (r as any)?.values ?? r ?? {};
  if (findCfg(v)) return state.id;
  const wan = await resolveWanSection().catch(() => 'wan'); // not a hardcoded `wan` (C-70)
  await uciAdd('upnpd', 'upnpd', 'config', {
    enabled: '0', secure_mode: '1', enable_natpmp: '1', enable_upnp: '1',
    internal_iface: 'lan', external_iface: wan, log_output: '0'
  });
  return 'config';
}

export async function saveUpnp(state: UpnpState): Promise<void> {
  const id = await ensureSection(state);
  await uciSet('upnpd', id, {
    enabled: state.enabled ? '1' : '0',
    enable_upnp: state.enabled ? '1' : '0',
    enable_natpmp: state.enabled ? '1' : '0',
    secure_mode: state.secure ? '1' : '0'
  });
  await applyWithVerifiedConfirm({ configs: ['upnpd'] });
  try {
    for (const action of state.enabled ? ['restart', 'enable'] : ['stop']) {
      const r = await call<{ code?: number }>('file', 'exec', { command: '/etc/init.d/miniupnpd', params: [action] });
      if (r && typeof r.code === 'number' && r.code !== 0) throw new Error(`${action} exited with ${r.code}`);
    }
  } catch (e) {
    throw Object.assign(new Error(`Settings saved, but the UPnP service could not be ${state.enabled ? 'started' : 'stopped'}: ${e instanceof Error ? e.message : String(e)}`), { cause: e });
  }
}
