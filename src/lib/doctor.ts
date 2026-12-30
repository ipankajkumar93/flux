// Network Doctor: a one-shot battery of read-only health checks over state the
// app already fetches (net.ts). Runs in the browser; the router only answers a
// handful of cheap ubus reads, once per run. No writes, no polling — diagnosis
// only. Each check returns one Finding; the UI renders one line per finding.
import { writable, get } from 'svelte/store';
import { registerLogoutHook } from './ubus';

export type Severity = 'ok' | 'warn' | 'crit';

export interface Finding {
  id: string;
  title: string;    // plain-language, one sentence
  severity: Severity;
  detail?: string;  // optional extra context (log lines, the raw diag string)
  screen?: string;  // nav id to jump to for the fix, when there is one; "page/tab" opens a tab inside it
}

export interface CheckOptions {
  /**
   * The CGNAT check asks api.ipify.org for the public IP (a third-party request). Background
   * runs (Overview) pass false and only use an IP the user already looked up (AGENTS.md §5).
   */
  allowPublicIpLookup?: boolean;
}

/** Worst severity across findings, for the screen's overall headline. */
export function overall(findings: Finding[]): Severity {
  if (findings.some((f) => f.severity === 'crit')) return 'crit';
  if (findings.some((f) => f.severity === 'warn')) return 'warn';
  return 'ok';
}

// --- shared last result (Network Doctor page + Overview "Health" card) -----
export interface DoctorState {
  loading: boolean;
  lastRunAt: number; // epoch ms of the last completed run, 0 = never
  findings: Finding[];
}

export const doctorState = writable<DoctorState>({ loading: false, lastRunAt: 0, findings: [] });

/** Overview re-uses a recent result instead of re-running the checks on every visit. */
export const DOCTOR_CACHE_MS = 5 * 60_000;

let inflight: Promise<Finding[]> | null = null;
/** Whether the in-flight run may use the third-party public-IP lookup; a run with a different setting is not shared. */
let inflightLookup = true;

// Results belong to the signed-in session; never show them to the next user.
let doctorGeneration = 0;
registerLogoutHook(() => {
  doctorGeneration++;
  inflight = null;
  doctorState.set({ loading: false, lastRunAt: 0, findings: [] });
});

/**
 * Runs the checks and publishes them to `doctorState`. Concurrent callers share one run.
 * With `maxAgeMs`, a result younger than that is returned as-is (no router calls).
 */
export function runDoctor(maxAgeMs = 0, opts: CheckOptions = {}): Promise<Finding[]> {
  const cur = get(doctorState);
  if (maxAgeMs > 0 && cur.lastRunAt && Date.now() - cur.lastRunAt < maxAgeMs) return Promise.resolve(cur.findings);
  const wantLookup = opts.allowPublicIpLookup !== false;
  if (inflight && inflightLookup === wantLookup) return inflight;
  const gen = doctorGeneration;
  doctorState.update((s) => ({ ...s, loading: true }));
  // Loaded when needed: this file is part of the main bundle (the Overview shows the result).
  const run: Promise<Finding[]> = import('./doctorChecks')
    .then((m) => m.runChecks(opts))
    .then((findings) => {
      // Logged out meanwhile: hand the result to the caller but keep it out of the shared store.
      if (gen === doctorGeneration) doctorState.set({ loading: false, lastRunAt: Date.now(), findings });
      return findings;
    })
    .catch((e) => {
      if (gen === doctorGeneration) doctorState.update((s) => ({ ...s, loading: false }));
      throw e;
    })
    .finally(() => { if (inflight === run) inflight = null; });
  inflight = run;
  inflightLookup = wantLookup;
  return run;
}

/** Counts of non-ok findings, for compact summaries. */
export function issueCounts(findings: Finding[]): { warn: number; crit: number } {
  let warn = 0, crit = 0;
  for (const f of findings) {
    if (f.severity === 'crit') crit++;
    else if (f.severity === 'warn') warn++;
  }
  return { warn, crit };
}

// --- self-check (assert-based; runs only when explicitly invoked) -----------
// Guards the pure severity-rollup logic, the one bit of non-trivial branching
// here that isn't just reading ubus. Call from a dev console if needed.
export function _selfCheck(): void {
  const S = (sev: Severity): Finding => ({ id: 'x', title: '', severity: sev });
  console.assert(overall([]) === 'ok', 'empty -> ok');
  console.assert(overall([S('ok'), S('ok')]) === 'ok', 'all ok -> ok');
  console.assert(overall([S('ok'), S('warn')]) === 'warn', 'any warn -> warn');
  console.assert(overall([S('warn'), S('crit')]) === 'crit', 'any crit -> crit');
}
