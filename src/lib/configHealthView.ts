// Config Health page helpers (U-R5n): labels, choice/passphrase slots after a scan, which fixes "Fix All"
// may run, and the toasts after a fix or sign-in run.
import { tr } from './i18n';
import type { AuditFinding, RouterAuditSummary } from './audit';

/** Shortest Wi-Fi passphrase a passphrase fix accepts. */
export const MIN_FIX_PASSPHRASE = 12;

export type ToastKind = 'success' | 'info' | 'error';
export interface ToastMsg {
  msg: string;
  kind: ToastKind;
}

export function sevChipCls(s: AuditFinding['severity']): string {
  if (s === 'critical') return 'st-paused';
  if (s === 'warning') return 'st-sched';
  return 'st-ok';
}

/** A router was scanned only when its settings were really read: signed in and answering. */
export const wasScanned = (r: Pick<RouterAuditSummary, 'authenticated' | 'reachable'>) => r.authenticated && r.reachable;

/** "5", or "1 of 5" when some routers could not be scanned. */
export function scannedLabel(routers: Pick<RouterAuditSummary, 'authenticated' | 'reachable'>[]): string {
  const n = routers.filter(wasScanned).length;
  return n === routers.length ? String(n) : tr('configHealth.scannedOf', '{n} of {total}', { n, total: routers.length });
}

export function healthRoleLabel(role: string): string {
  if (role === 'gateway') return 'Gateway';
  return role === 'monitor' ? 'Monitored AP' : 'Adopted AP';
}

const passReady = (f: AuditFinding, pass: Record<string, string>) =>
  (pass[f.id]?.trim().length ?? 0) >= MIN_FIX_PASSPHRASE;

/** After a scan: each finding gets its default option (kept if chosen) and an empty passphrase slot. */
export function scanSlots(
  findings: AuditFinding[],
  choices: Record<string, string>,
  pass: Record<string, string>
): { choices: Record<string, string>; pass: Record<string, string> } {
  const nextChoice = { ...choices };
  const nextPass = { ...pass };
  for (const f of findings) {
    if (f.defaultOption && !nextChoice[f.id]) nextChoice[f.id] = f.defaultOption;
    if (f.allowPassphraseInput && nextPass[f.id] === undefined) nextPass[f.id] = '';
  }
  return { choices: nextChoice, pass: nextPass };
}

/** Fix All: every safe fix plus passphrase fixes whose new key is long enough; else why nothing runs. */
export function fixAllPlan(findings: AuditFinding[], pass: Record<string, string>): AuditFinding[] | ToastMsg {
  const list = [
    ...findings.filter((f) => f.fixable && !f.allowPassphraseInput),
    ...findings.filter((f) => f.fixable && f.allowPassphraseInput && passReady(f, pass))
  ];
  if (list.length) return list;
  if (findings.some((f) => f.allowPassphraseInput)) {
    return { msg: 'Enter or generate strong Wi-Fi passphrases before fixing passphrase findings.', kind: 'info' };
  }
  return { msg: 'No automatic fixes needed right now.', kind: 'info' };
}

/** A passphrase fix needs a typed or generated key first. */
export const singleFixBlocked = (f: AuditFinding, pass: Record<string, string>): boolean =>
  Boolean(f.allowPassphraseInput) && !passReady(f, pass);

export function selectAllSafe(findings: AuditFinding[]): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const f of findings) if (f.fixable && !f.allowPassphraseInput) next[f.id] = true;
  return next;
}

export interface FixFailure {
  findingId: string;
  title: string;
  router: string;
  error: string;
}

export function fixFailuresFrom(failed: { findingId: string; error: string }[], list: AuditFinding[]): FixFailure[] {
  return failed.map((x) => {
    const f = list.find((l) => l.id === x.findingId);
    return { findingId: x.findingId, title: f?.title ?? x.findingId, router: f?.routerName ?? '', error: x.error };
  });
}

export function batchFixToast(applied: number, failed: { error: string }[], okWord: string): ToastMsg | null {
  if (applied > 0 && failed.length === 0) {
    return { msg: `Applied ${applied} fix${applied === 1 ? '' : 'es'} ${okWord}.`, kind: 'success' };
  }
  if (applied > 0 && failed.length > 0) {
    return { msg: `Applied ${applied}; ${failed.length} failed. See the list below.`, kind: 'info' };
  }
  if (failed.length > 0) {
    return {
      msg: failed.length === 1 ? failed[0]!.error : `${failed.length} fixes failed. See the list below.`, // length checked
      kind: 'error'
    };
  }
  return null;
}

export function singleFixToast(
  title: string,
  res: { failed: { error: string }[]; outOfSyncIps: string[]; syncedAdoptedCount: number }
): ToastMsg {
  if (res.failed.length) return { msg: res.failed[0]!.error, kind: 'error' }; // length checked
  const extra = res.outOfSyncIps.length
    ? ` (${res.outOfSyncIps.length} Adopted AP marked Out of sync)`
    : res.syncedAdoptedCount > 0
      ? ` (synced to ${res.syncedAdoptedCount} Adopted APs)`
      : '';
  return { msg: `Fixed: ${title}${extra}`, kind: 'success' };
}

/** Sign In All: a beacon that signed in loses its "Sign in failed" mark, a failed one gets it. */
export function afterSignInAll(
  prev: Record<string, string>,
  res: { succeeded: string[]; failed: { ip: string; error?: string }[] }
): { failedAuthByIp: Record<string, string>; toast: ToastMsg | null } {
  const next = { ...prev };
  for (const ip of res.succeeded) delete next[ip];
  for (const f of res.failed) next[f.ip] = f.error || 'Sign in failed';
  let toast: ToastMsg | null = null;
  if (res.failed.length) {
    toast = {
      msg: `Signed in to ${res.succeeded.length} beacons; ${res.failed.length} marked "Sign in failed" and skipped.`,
      kind: 'info'
    };
  } else if (res.succeeded.length) {
    toast = {
      msg: `Signed in to ${res.succeeded.length} beacon${res.succeeded.length === 1 ? '' : 's'}.`,
      kind: 'success'
    };
  }
  return { failedAuthByIp: next, toast };
}

/** Fixes that can cut devices off make the confirm button red. */
export const fixPlanDanger = (plan: AuditFinding[] | null): boolean =>
  plan?.some((f) => f.ruleId === 'guest-iot-lan-leak' || f.ruleId === 'weak-wifi-key' || f.requiresRestart) ?? false;

/** Where each check looks (the "Where to verify in LuCI" table). */
export const HEALTH_LUCI_ROWS = [
  {
    what: 'WAN firewall zones, offloading & traffic rules',
    luci: 'Network → Firewall',
    config: '/etc/config/firewall'
  },
  {
    what: 'Wi-Fi security, passphrases, 802.11r & country',
    luci: 'Network → Wireless',
    config: '/etc/config/wireless'
  },
  {
    what: 'DNS rebinding & DHCP AP suppression',
    luci: 'Network → DNS → Filter (rebind) · Network → Interfaces → lan → Edit → DHCP Server (ignore)',
    config: '/etc/config/dhcp'
  },
  {
    what: 'HTTPS redirect & system time/NTP',
    luci: 'System → Administration → HTTP(S) Access · System → System → Time Synchronization',
    config: '/etc/config/system · /etc/config/uhttpd'
  }
];
