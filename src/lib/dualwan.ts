// Dual WAN (mwan3): use two internet connections for failover or load
// balancing. This is a *simplified* front-end — saving rewrites a clean,
// known-good mwan3 config for the two chosen interfaces. Degrades to "not
// installed" when mwan3 is absent.
import { tr } from './i18n';
import { DEFAULT_TRACK_IPS } from './defaults';
import { call, uciSet, uciAdd, uciDelete, UbusError } from './ubus';
import { getUciConfig, noUci, type UciSection } from './schemas';
import { execOk } from './exec';
import { isIpv4, isIpv6 } from './validate';
import { applyWithVerifiedConfirm } from './confirm';
import { statExists } from './capabilities';

/** mwan3's CLI: apk keeps a changed /etc/config/mwan3 after `apk del mwan3`, so installed needs the program too. */
export const MWAN3_BIN = '/usr/sbin/mwan3';

export type DualMode = 'off' | 'failover' | 'balance';

export interface WanIf { name: string; proto: string; up?: boolean; status?: string; }

export interface DualWanState {
  installed: boolean;
  mode: DualMode;
  primary: string;
  backup: string;
  candidates: WanIf[];
  /** Addresses pinged to decide an uplink is up (space separated). */
  trackIps: string;
  /** Interface currently carrying traffic (failover mode, from mwan3 status). */
  activeLine?: string;
  /** Per-interface tracking status from `ubus call mwan3 status` ('online' | 'offline' | ...). */
  lineStatus?: Record<string, string>;
}

const UBUS_NOT_FOUND = 4;
export { DEFAULT_TRACK_IPS };
const IFACE_NAME_RE = /^[A-Za-z0-9_]+$/;

/** Addresses for the mwan3 health check typed as text; '' when valid, else the first bad entry's message. */
export function trackIpsProblem(list: string[]): string {
  if (!list.length) return 'Enter at least one address for the health check.';
  const bad = list.find((a) => !isIpv4(a) && !isIpv6(a));
  return bad ? `"${bad}" is not a valid health-check address.` : '';
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

async function wanCandidates(): Promise<WanIf[]> {
  const [v, dump] = await Promise.all([
    getUciConfig('network').catch(noUci),
    call<{ interface?: Array<{ interface?: string; up?: boolean }> }>('network.interface', 'dump', {}, { retries: 0 }).catch(() => null)
  ]);
  const upMap = new Map<string, boolean>();
  for (const it of dump?.interface ?? []) {
    if (it.interface) upMap.set(it.interface, it.up === true);
  }
  const out: WanIf[] = [];
  for (const [id, s] of Object.entries(v)) {
    if (s?.['.type'] !== 'interface') continue;
    const name = text(s['.name']) || id;
    if (name === 'loopback' || name === 'lan') continue;
    const proto = text(s.proto);
    // The generated mwan3 interface sections are IPv4 (family ipv4): an IPv6 uplink cannot be tracked by them (C-18).
    if (proto === 'dhcpv6') continue;
    if (!['dhcp', 'pppoe', 'static', 'dhcpv6', 'wwan', 'qmi', 'ncm'].includes(proto) && !/^wan/i.test(name)) continue;
    out.push({ name, proto: proto || '?', up: upMap.get(name) ?? false });
  }
  return out;
}

export async function loadDualWan(): Promise<DualWanState> {
  const candidates = await wanCandidates();
  const guessPrimary = candidates[0]?.name ?? 'wan';
  const guessBackup = candidates.find((c) => c.name !== guessPrimary)?.name ?? '';

  const notInstalled: DualWanState = { installed: false, mode: 'off', primary: guessPrimary, backup: guessBackup, candidates, trackIps: DEFAULT_TRACK_IPS.join(' ') };
  let values: Record<string, UciSection>;
  try {
    values = await getUciConfig('mwan3');
  } catch (e) {
    // Only "no mwan3 config" means not installed; any other failure must show as an error (C-17).
    if (e instanceof UbusError && e.code === UBUS_NOT_FOUND) return notInstalled;
    throw e;
  }
  // A leftover config after `apk del mwan3` is not an installed mwan3 (same as HW-36/HW-40).
  if (!(await statExists([MWAN3_BIN]))) return notInstalled;
  const firstIface = Object.values(values).find((s) => s?.['.type'] === 'interface' && text(s.enabled) === '1') as Record<string, unknown> | undefined;
  const trackRaw = firstIface?.track_ip;
  const trackIps = (Array.isArray(trackRaw) ? trackRaw.map(String) : text(trackRaw).split(/\s+/)).filter(Boolean);
  const trackText = (trackIps.length ? trackIps : DEFAULT_TRACK_IPS).join(' ');

  // Best-effort read of our generated shape.
  const members = Object.values(values).filter((s) => s?.['.type'] === 'member');
  const enabledIf = Object.values(values)
    .filter((s) => s?.['.type'] === 'interface' && text(s.enabled) === '1')
    .map((s) => text(s['.name']));

  if (enabledIf.length < 2 || members.length < 2) {
    return { installed: true, mode: 'off', primary: guessPrimary, backup: guessBackup, candidates, trackIps: trackText };
  }
  // Mode from member metrics: equal => balance, different => failover.
  const metrics = members.map((m) => parseInt(text(m.metric) || '1', 10));
  const mode: DualMode = new Set(metrics).size === 1 ? 'balance' : 'failover';
  const sorted = members.slice().sort((a, b) => (parseInt(text(a.metric) || '1') - parseInt(text(b.metric) || '1')));
  const primary = text(sorted[0]?.interface) || guessPrimary;
  const backup = text(sorted[1]?.interface) || guessBackup;
  const mwan = await call<{ interfaces?: Record<string, { status?: string; up?: boolean }> }>('mwan3', 'status', {}, { retries: 0 }).catch(() => null);
  const lineStatus: Record<string, string> = {};
  for (const [k, st] of Object.entries(mwan?.interfaces ?? {})) {
    if (typeof st?.status === 'string') lineStatus[k] = st.status;
  }
  const activeLine =
    mode === 'failover'
      ? lineStatus[primary] === 'online'
        ? primary
        : lineStatus[backup] === 'online'
          ? backup
          : ''
      : '';
  return {
    installed: true,
    mode,
    primary,
    backup,
    candidates: candidates.map((c) => {
      const st = lineStatus[c.name];
      return st ? { ...c, status: st } : c;
    }),
    trackIps: trackText,
    lineStatus,
    activeLine
  };
}

function ifaceSection(trackIps: string[]) {
  return {
    enabled: '1', family: 'ipv4',
    track_ip: trackIps,
    track_method: 'ping',
    reliability: '1', count: '1', timeout: '2', interval: '5',
    down: '3', up: '3'
  };
}

/** Raised when mwan3 holds members/policies/rules Flux did not create: replacing them needs consent. */
export class DualWanReplaceNeeded extends Error {
  constructor(public sections: string[]) {
    super(`These mwan3 sections were not made by Flux and would be removed: ${sections.join(', ')}`);
    this.name = 'DualWanReplaceNeeded';
  }
}

/** mwan3 skips a rule whose name is longer than 15 characters (VERIFIED mwan3 2.12.0). */
const HTTPS_RULE = 'flux_https';
/** Sections Flux writes: members `<iface>_m`, `flux_policy`, its two rules, and the too long name of an older version. */
function isFluxMwan3Section(id: string, s: Record<string, unknown>): boolean {
  if (s['.type'] === 'member') return id === `${text(s.interface)}_m`;
  return ['flux_policy', HTTPS_RULE, 'flux_default', 'flux_https_sticky'].includes(id);
}

/** Members, policies and rules in mwan3 that Flux did not create (shown before replacing them). */
export function foreignMwan3Sections(values: Record<string, Record<string, unknown>>): string[] {
  return Object.entries(values)
    .filter(([id, s]) => ['member', 'policy', 'rule'].includes(String(s?.['.type'])) && !isFluxMwan3Section(id, s))
    .map(([id]) => id);
}

export async function saveDualWan(
  mode: DualMode,
  primary: string,
  backup: string,
  opts: { replaceForeign?: boolean; trackIps?: string[] } = {}
): Promise<string[]> {
  // Checked here, not only in the screen (C-15).
  if (!['off', 'failover', 'balance'].includes(mode)) throw new Error(tr('dualwan.unknownDualWanMode', 'Unknown Dual WAN mode'));
  const trackIps = opts.trackIps !== undefined ? opts.trackIps.map((a) => a.trim()) : DEFAULT_TRACK_IPS;
  if (mode !== 'off') {
    if (!primary || !backup) throw new Error(tr('dualwan.pickBothAPrimaryAnd', 'Pick both a primary and a backup connection'));
    if (primary === backup) throw new Error(tr('dualwan.primaryAndBackupMustBe', 'Primary and backup must be different'));
    if (!IFACE_NAME_RE.test(primary) || !IFACE_NAME_RE.test(backup)) throw new Error(tr('dualwan.invalidInterfaceName', 'Invalid interface name'));
    const badTrack = trackIpsProblem(trackIps);
    if (badTrack) throw new Error(badTrack);
  }
  // Flux owns the whole mwan3 setup (a stock catch-all rule would otherwise shadow its own), so a
  // setup it didn't create is only replaced after the user confirmed the listed sections (C-07).
  // The read must succeed: deciding what to remove from an empty guess would be wrong.
  const v = await getUciConfig('mwan3');
  const foreign = foreignMwan3Sections(v);
  if (foreign.length && !opts.replaceForeign) throw new DualWanReplaceNeeded(foreign);
  for (const [id, s] of Object.entries(v)) {
    const t = s?.['.type'];
    if (t === 'member' || t === 'policy' || t === 'rule') await uciDelete('mwan3', id);
    if (t === 'interface') await uciSet('mwan3', id, { enabled: '0' });
  }

  if (mode !== 'off' && primary && backup) {
    // Recreate the two interface sections cleanly. Delete first so uciAdd
    // always produces a well-formed, correctly-typed section (a plain uciSet
    // on a missing named section can leave it untyped on some uci builds).
    for (const name of [primary, backup]) {
      if (v[name]) await uciDelete('mwan3', name);
      await uciAdd('mwan3', 'interface', name, ifaceSection(trackIps));
    }
    // mwan3 only manages an interface whose network section carries its own
    // route metric (it needs both default routes present side by side); without
    // one it logs "no metric" and ignores the interface. Keep existing distinct
    // metrics, otherwise assign primary 10 / backup 20.
    const net = (await getUciConfig('network'));
    const mp = text(net[primary]?.metric), mb = text(net[backup]?.metric);
    if (!mp || !mb || mp === mb) {
      await uciSet('network', primary, { metric: '10' });
      await uciSet('network', backup, { metric: '20' });
    }
    const pm = `${primary}_m`, bm = `${backup}_m`;
    await uciAdd('mwan3', 'member', pm, { interface: primary, metric: '1', weight: '3' });
    await uciAdd('mwan3', 'member', bm, {
      interface: backup,
      metric: mode === 'failover' ? '2' : '1',   // same metric = balance
      weight: '2'
    });
    await uciAdd('mwan3', 'policy', 'flux_policy', { use_member: [pm, bm] });
    // Keep HTTPS/TLS sessions sticky to one WAN line in load-balance mode so sign-ins do not break.
    if (mode === 'balance') {
      await uciAdd('mwan3', 'rule', HTTPS_RULE, {
        family: 'ipv4',
        proto: 'tcp',
        dest_port: '443',
        sticky: '1',
        timeout: '600',
        use_policy: 'flux_policy'
      });
    }
    await uciAdd('mwan3', 'rule', 'flux_default', {
      dest_ip: '0.0.0.0/0', use_policy: 'flux_policy'
    });
  }

  // Nothing staged (e.g. Off on a setup that is already off) is not a failure: the service steps
  // below must still run so Off really keeps mwan3 stopped (HW-46, seen on R1: status 5, no toast kept).
  await applyWithVerifiedConfirm({ configs: ['mwan3', 'network'] }).catch((e: unknown) => {
    if (!(e instanceof UbusError && e.code === 5)) throw e;
  });
  // The config is applied and confirmed; a failed restart is reported instead of swallowed (C-20).
  const warnings: string[] = [];
  // HW-46: mwan3 runs (and starts at boot) only with a Dual WAN setup; Off stops it and keeps it off.
  for (const action of mode === 'off' ? ['stop', 'disable'] : ['enable', 'restart']) {
    const failed = await execOk('/etc/init.d/mwan3', [action]).then(() => false, (e: unknown) => {
      warnings.push(`mwan3 did not ${action} (${(e as Error)?.message || 'no answer'}); ${action} it from Services.`);
      return true;
    });
    if (failed) break;
  }
  return warnings;
}
