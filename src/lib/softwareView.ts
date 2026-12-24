// Software screen logic (U-R5h): package search, the fleet update selection and the outcome of a
// fleet update batch. Pure helpers; the screen keeps the router calls and the reload.
import type { Pkg } from './software';
import type { FleetApplyResult, FleetRouterUpdateStatus } from './update';

/** Below this much free storage an install is refused before apk runs. */
export const MIN_INSTALL_FREE_KB = 256;

export function filterPackages(pkgs: Pkg[], q: string): Pkg[] {
  const needle = q.toLowerCase();
  return pkgs.filter((p) => !q || p.name.toLowerCase().includes(needle));
}

export function installedSets(pkgs: Pkg[]): { names: Set<string>; featureIds: Set<string> } {
  return {
    names: new Set(pkgs.map((p) => p.name)),
    featureIds: new Set(pkgs.map((p) => p.notable?.id).filter((id): id is string => Boolean(id)))
  };
}

export function roleLabel(role: FleetRouterUpdateStatus['role']): string {
  return role === 'gateway' ? 'Gateway' : role === 'adopt' ? 'Adopted AP' : 'Monitored AP';
}

export function formatCheckedAgo(ts: number | null, now = Date.now()): string {
  if (!ts) return 'Checks automatically every 12h';
  const mins = Math.max(0, Math.round((now - ts) / 60_000));
  if (mins < 1) return 'Checked just now · auto-checks every 12h';
  if (mins < 60) return `Checked ${mins}m ago · auto-checks every 12h`;
  return `Checked ${Math.round(mins / 60)}h ago · auto-checks every 12h`;
}

/** Package version without the apk release suffix ("0.2.0-r1" → "0.2.0"). */
export function shortVersion(v: string | undefined): string {
  return v?.replace(/-r?\d+$/, '') ?? '';
}

/** Nodes first, the Gateway last (its update reloads this page). */
export function orderTargetsBeaconsFirst(targets: FleetRouterUpdateStatus[]): FleetRouterUpdateStatus[] {
  return [...targets].sort((a, b) => (a.role === 'gateway' ? 1 : 0) - (b.role === 'gateway' ? 1 : 0));
}

/** Routers that need a sign-in before they can be updated. */
export const needsSignIn = (r: FleetRouterUpdateStatus) => r.role !== 'gateway' && !r.authenticated;

/**
 * Routers the sign-in dialog signs in (HW-31): the unsigned update targets plus the router whose own
 * "Sign in" button opened it, even when that router has nothing to update. Each address once.
 */
export function signInIpsFor(targets: FleetRouterUpdateStatus[], alsoSignIn: FleetRouterUpdateStatus[] = []): string[] {
  return [...new Set([...targets, ...alsoSignIn].filter(needsSignIn).map((r) => r.ip))];
}

/** The user's own ticks and unticks, by router address; untouched routers follow the default. */
export type SelectionChoices = Record<string, boolean>;

/** Selected routers: every router with an update is pre-checked unless the user unticked it. */
export function selectedFrom(routers: FleetRouterUpdateStatus[], choices: SelectionChoices): Set<string> {
  return new Set(routers.filter((r) => r.hasUpdate && (choices[r.ip] ?? true)).map((r) => r.ip));
}

/** Targets still runnable after a sign-in: the Gateway, signed-in nodes and those that just signed in. */
export function runnableAfterSignIn(
  targets: FleetRouterUpdateStatus[],
  succeeded: string[]
): FleetRouterUpdateStatus[] {
  const ok = new Set(succeeded);
  return targets.filter((r) => !needsSignIn(r) || ok.has(r.ip));
}

export interface FleetOutcome {
  notes: string[];
  /** Set when the Gateway was held back because a node failed (C-55). */
  heldGateway: FleetRouterUpdateStatus | null;
  error: string;
  /** Success toast when only nodes were updated and all cleanly. */
  successToast: string;
}

export function fleetOutcome(
  res: FleetApplyResult,
  targets: FleetRouterUpdateStatus[],
  overrideHold: boolean
): FleetOutcome {
  const gw = targets.find((t) => t.role === 'gateway');
  const notes = [
    ...res.beaconSucceeded.map((s) => `${s}: updated cleanly`),
    ...res.beaconFailed.map((f) => `${f.name}: ${f.error}`),
    ...(res.gatewayError ? [`Gateway: ${res.gatewayError}`] : [])
  ];
  const failed = res.beaconFailed.length > 0 || Boolean(res.gatewayError);
  return {
    notes,
    heldGateway: gw && !res.gatewayUpdated && res.beaconFailed.length > 0 && !overrideHold ? gw : null,
    error: failed ? res.gatewayError || `${res.beaconFailed.length} beacon update(s) did not complete.` : '',
    successToast:
      !failed && res.beaconSucceeded.length > 0 && !res.gatewayUpdated
        ? `Updated ${res.beaconSucceeded.length} beacon(s) cleanly.`
        : ''
  };
}
