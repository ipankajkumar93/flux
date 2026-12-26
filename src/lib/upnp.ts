// UPnP / NAT-PMP (miniupnpd) + active lease table.
import { tr } from './i18n';
import { uciSet, uciAdd } from './ubus';
import { execOk } from './exec';
import { applyWithVerifiedConfirm } from './confirm';
import { resolveWanSection } from './wan';
import { isNotPresent } from './errors';
import { getUciConfig, readFileText, uciStr, type UciSection } from './schemas';
import { statExists } from './capabilities';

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

function findCfg(values: Record<string, UciSection>): { id: string; s: UciSection } | null {
  for (const [id, s] of Object.entries(values)) {
    if (s['.type'] === 'upnpd') return { id, s };
  }
  return null;
}

/**
 * HW-37 (VERIFIED 25.12.7): /var is a symlink to /tmp and rpcd checks file ACLs against the resolved
 * path, so a read of /var/run/miniupnpd.leases is refused even when that path is granted. Read the
 * /tmp form (granted in flux.json).
 */
export function canonicalLeasePath(path: string): string {
  return path.startsWith('/var/') ? `/tmp/${path.slice(5)}` : path;
}

async function readLeases(leasePath = '/var/run/miniupnpd.leases'): Promise<UpnpLease[]> {
  for (const path of [...new Set([canonicalLeasePath(leasePath), '/tmp/upnp.leases'])]) {
    try {
      const text = await readFileText(path);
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

/** HW-37b: shipped by miniupnpd-nftables and removed with it (VERIFIED `apk info -L`); apk keeps a changed /etc/config/upnpd. */
export const UPNP_DAEMON = '/usr/sbin/miniupnpd';
const NOT_INSTALLED: UpnpState = { installed: false, id: 'config', enabled: false, secure: true, leases: [] };

export async function loadUpnp(): Promise<UpnpState> {
  try {
    const values = await getUciConfig('upnpd');
    if (!(await statExists([UPNP_DAEMON]))) return { ...NOT_INSTALLED, leases: [] }; // leftover config only
    const g = findCfg(values);
    if (!g) return { installed: true, id: 'config', enabled: false, secure: true, leases: [] };
    const enabled = truthy(g.s.enabled) || truthy(g.s.enable_upnp);
    const leases = enabled ? await readLeases(uciStr(g.s, 'upnp_lease_file') || '/var/run/miniupnpd.leases') : [];
    return {
      installed: true,
      id: g.id,
      enabled,
      secure: g.s.secure_mode === undefined ? true : truthy(g.s.secure_mode),
      leases
    };
  } catch (e) {
    if (!isNotPresent(e)) throw e; // a failed read is an error (Retry), not "not installed" (U-X5)
    return { ...NOT_INSTALLED, leases: [] };
  }
}

async function ensureSection(state: UpnpState): Promise<string> {
  // Only a missing config means "add a section": after any other failed read there may already be one.
  const v = await getUciConfig('upnpd').catch((e: unknown) => {
    if (!isNotPresent(e)) throw e;
    return {};
  });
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
      await execOk('/etc/init.d/miniupnpd', [action]);
    }
  } catch (e) {
    throw Object.assign(new Error(tr('upnp.settingsSavedButTheUpnp', 'Settings saved, but the UPnP service could not be {v}: {e}', { v: state.enabled ? 'started' : 'stopped', e: e instanceof Error ? e.message : String(e) })), { cause: e });
  }
}
