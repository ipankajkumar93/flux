// LAN screen flows with injectable deps (tested in tests/lan-view.test.ts): the page load with its
// fallbacks, and the review / lockout warnings shown before a LAN apply.
import { loadActiveLeases, loadDnsAndRecords, loadInterfaces, loadLan, loadRoutesAndVlans, type LanCfg } from './lan';
import { assessLanRisk } from './mgmtGuard';
import { getExternalConflictWarning } from './uciTx';
import { lanDiffs, type LanDiff } from './lanView';

export const lanDeps = { getExternalConflictWarning, assessLanRisk };
export type LanDeps = typeof lanDeps;

export const lanLoadDeps = { loadLan, loadDnsAndRecords, loadActiveLeases, loadRoutesAndVlans, loadInterfaces };
export type LanLoadDeps = typeof lanLoadDeps;

/**
 * Management-path warnings (new address, DHCP off) plus foreign pending network/dhcp edits, and the
 * change list. The page asks for confirmation when either is non-empty.
 */
export async function lanPreflight(
  prev: LanCfg,
  next: LanCfg,
  deps: LanDeps = lanDeps
): Promise<{ warnings: string[]; diffs: LanDiff[] }> {
  const diffs = lanDiffs(prev, next);
  const risk = deps.assessLanRisk({
    prevIp: prev.ipaddr,
    prevMask: prev.netmask,
    nextIp: next.ipaddr,
    nextMask: next.netmask,
    prevDhcp: prev.dhcp,
    nextDhcp: next.dhcp
  });
  const extWarn = await deps.getExternalConflictWarning(['network', 'dhcp']);
  return { warnings: [...risk.warnings, ...(extWarn ? [extWarn] : [])], diffs };
}

/** Everything the LAN page shows; only the LAN itself is required, the rest fall back to empty. */
export async function fetchLanPage(deps: LanLoadDeps = lanLoadDeps) {
  const [lan, dr, leases, rv, ifaces] = await Promise.all([
    deps.loadLan(),
    deps.loadDnsAndRecords().catch(() => ({ dns: null, domains: [], cnames: [] })),
    deps.loadActiveLeases().catch(() => []),
    deps.loadRoutesAndVlans().catch(() => ({ routes: [], vlans: [], bridges: ['br-lan'] })),
    deps.loadInterfaces().catch(() => [])
  ]);
  return { lan, dns: dr.dns, domains: dr.domains, cnames: dr.cnames, leases, routes: rv.routes, ifaces };
}
