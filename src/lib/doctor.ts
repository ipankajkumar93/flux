// Network Doctor: a one-shot battery of read-only health checks over state the
// app already fetches (net.ts). Runs in the browser; the router only answers a
// handful of cheap ubus reads, once per run. No writes, no polling — diagnosis
// only. Each check returns one Finding; the UI renders one line per finding.
import { writable, get } from 'svelte/store';
import { registerLogoutHook } from './ubus';
import { getWan, getSysInfo, getPublicIp, cachedPublicIp, isPrivateIp, isCgnatIp, getClients, getLog, wifiDiag, wifiAbsent } from './net';

export type Severity = 'ok' | 'warn' | 'crit';

export interface Finding {
  id: string;
  title: string;    // plain-language, one sentence
  severity: Severity;
  detail?: string;  // optional extra context (log lines, the raw diag string)
  screen?: string;  // nav id to jump to for the fix, when there is one
}

// Thresholds kept conservative and visible. memUsedPct is Linux "used incl.
// cache" via net.ts (total-available), so only flag when genuinely high.
const MEM_WARN = 90;

export interface CheckOptions {
  /**
   * The CGNAT check asks api.ipify.org for the public IP (a third-party request). Background
   * runs (Overview) pass false and only use an IP the user already looked up (AGENTS.md §5).
   */
  allowPublicIpLookup?: boolean;
}

export async function runChecks(opts: CheckOptions = {}): Promise<Finding[]> {
  const allowLookup = opts.allowPublicIpLookup !== false;
  const out: Finding[] = [];

  // 1–3. WAN reachability, DNS, and CGNAT/double-NAT — all from one dump.
  try {
    const wan = await getWan();
    if (wan.iface === 'lan') {
      // Access point: no WAN of its own; internet arrives through the LAN from another router.
      out.push({ id: 'wan', title: wan.up && wan.gateway ? `Internet comes through the LAN from ${wan.gateway} (access point).` : 'This router is an access point; its LAN has no internet route.', severity: wan.up && wan.gateway ? 'ok' : 'warn' });
    } else if (!wan.up) {
      out.push({ id: 'wan', title: 'Internet connection (WAN) is down.', severity: 'crit', screen: 'connection-vlan' });
    } else if (!wan.ipv4) {
      out.push({ id: 'wan', title: 'WAN is up but has no IP address yet.', severity: 'crit', screen: 'connection-vlan' });
    } else {
      out.push({ id: 'wan', title: 'Internet connection is up.', severity: 'ok' });
      if (!wan.dns.length) {
        out.push({ id: 'dns', title: 'No DNS servers on the WAN — names may not resolve.', severity: 'warn', screen: 'connection-vlan' });
      }
      // A private WAN address means another NAT in front of this router. 100.64/10 is the ISP's
      // carrier-grade NAT; an RFC 1918 address is another router/modem on your side (double NAT,
      // seen on hardware: 192.168.0.x was wrongly reported as CGNAT). The fixes differ.
      if (isPrivateIp(wan.ipv4)) {
        const pub = allowLookup ? await getPublicIp() : cachedPublicIp();
        if (pub && !isPrivateIp(pub)) {
          out.push(isCgnatIp(wan.ipv4)
            ? {
                id: 'cgnat',
                title: 'Your ISP puts you behind carrier-grade NAT.',
                severity: 'warn',
                detail: `WAN address ${wan.ipv4} is in the ISP's shared range; the internet sees ${pub}. Port forwarding and inbound VPN will not work unless your ISP gives you a public IP.`
              }
            : {
                id: 'double-nat',
                title: 'This router is behind another router (double NAT).',
                severity: 'warn',
                detail: `WAN address ${wan.ipv4} comes from ${wan.gateway || 'another router or modem'}; the internet sees ${pub}. For port forwarding or inbound VPN, forward the ports on that device too, or put it in bridge / IP-passthrough mode.`
              });
        }
      }
    }
  } catch {
    out.push({ id: 'wan', title: 'Could not read the WAN status from the router.', severity: 'warn', screen: 'connection-vlan' });
  }

  // 4. Memory pressure.
  try {
    const sys = await getSysInfo();
    if (sys.memUsedPct >= MEM_WARN) {
      out.push({ id: 'mem', title: `Memory is ${sys.memUsedPct}% used — services may restart under load.`, severity: 'warn' });
    } else {
      out.push({ id: 'mem', title: `Memory use is healthy (${sys.memUsedPct}%).`, severity: 'ok' });
    }
  } catch {
    out.push({ id: 'mem', title: 'Could not read system memory info.', severity: 'warn' });
  }

  // 5. Wireless subsystem answered. getClients() populates net.ts's wifiDiag
  //    live binding: '' means the radios answered, otherwise it holds the first
  //    problem (e.g. a hostapd error) that the rest of the UI only whispers.
  try {
    await getClients();
    if (wifiAbsent) {
      out.push({ id: 'wifi', title: 'This router has no Wi-Fi radios (wired only).', severity: 'ok' });
    } else if (wifiDiag) {
      out.push({ id: 'wifi', title: 'The Wi-Fi subsystem did not report cleanly.', severity: 'warn', detail: wifiDiag, screen: 'main-wi-fi' });
    } else {
      out.push({ id: 'wifi', title: 'Wi-Fi radios are responding.', severity: 'ok' });
    }
  } catch {
    out.push({ id: 'wifi', title: 'Could not query the Wi-Fi subsystem.', severity: 'warn', screen: 'main-wi-fi' });
  }

  // 6. Error-level events in the recent system log (level <= 3 = err/crit/
  //    alert/emerg; getLog strips the syslog facility). Ignore routine BusyBox notices
  //    that log at error priority on every boot/password change.
  try {
    const log = await getLog(200);
    const errs = log.filter(
      (e) =>
        e.priority <= 3 &&
        !/\bcrond(?:\[\d+\])?:\s.*\bstarted\b/i.test(e.msg) &&
        // BusyBox crond logs EVERY job start at err level ("USER root pid N cmd ..."), incl.
        // Flux's own 5-minute WAN probe: that alone raised a false "critical" (seen on 25.12.6).
        !/\bcrond(?:\[\d+\])?:\s+USER\s+\S+\s+pid\s+\d+\s+cmd\b/.test(e.msg) &&
        // hostapd on every Wi-Fi reload (25.12.6): harmless cleanup of its control directory.
        !/\bhostapd:\s+rmdir\[ctrl_interface=[^\]]*\]:\s+Permission denied\b/.test(e.msg) &&
        !/\bpasswd:\s+password\b.*\bchanged\b/i.test(e.msg)
    );
    if (errs.length) {
      out.push({
        id: 'log',
        title: `${errs.length} error-level event${errs.length > 1 ? 's' : ''} in the recent system log.`,
        severity: errs.length >= 10 ? 'crit' : 'warn',
        detail: errs.slice(-5).map((e) => e.msg).join('\n'),
        screen: 'system-log'
      });
    } else {
      out.push({ id: 'log', title: 'No error-level events in the recent system log.', severity: 'ok' });
    }
  } catch {
    out.push({ id: 'log', title: 'Could not read the system log.', severity: 'warn', screen: 'system-log' });
  }

  return out;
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
  const run: Promise<Finding[]> = runChecks(opts)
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
