// Internet downtime logging, connectivity probe scheduling, and speed test client.
// Communicates cleanly with rpcd helper `flux.monitor` and `/etc/config/flux`.
// Degrades gracefully when `flux.monitor` is not installed on the target router.
import { tr } from './i18n';
import { DNS_ONLY_IPS, POLL_MS, PROBE_HOST, TIMEOUT_MS } from './defaults';
import { findExternalUciChanges, uciAdd, uciApply, uciRevert, uciSet } from './ubus';
import { csvCell } from './csv';
import { getWan } from './net';
import { isHostnameOrIp, isIntIn } from './validate';
import { editCrontab, replaceMarkedCronLines } from './services';
import {
  MonitorAction,
  MonitorCapabilities,
  MonitorProbe,
  MonitorSpeedJob,
  MonitorStatus,
  callChecked,
  getUciSection
} from './schemas';

export type SpeedBackend = 'auto' | 'netperf' | 'http' | 'iperf3' | 'cli';
export type SpeedCron = 'off' | 'hourly' | 'every6h' | 'every12h' | 'daily' | 'weekly';

export interface MonitorTools {
  netperf: boolean;
  iperf3: boolean;
  cli: boolean;
  http: boolean;
  curl?: boolean | undefined;
  ping: boolean;
}

export interface SpeedJobState {
  running: boolean;
  phase?: string | undefined;
  ok?: boolean | undefined;
  error?: string | undefined;
  result?: SpeedTestResult | null;
  ts?: number | undefined;
}

export interface MonitorConfig {
  persistFlash: boolean;
  probeEnabled: boolean;
  probeIntervalMin: number;
  probeTarget: string;
  speedBackend: SpeedBackend;
  iperfServer: string;
  speedCron: SpeedCron;
  speedCronTime: string;
}

export interface WanEvent {
  ts: number;
  iface: string;
  action: 'down' | 'up';
  ip: string;
  durationSec: number;
  latencyMs?: number | undefined;
  anyWanUp?: number | boolean | undefined;
  source?: 'hotplug' | 'probe';
}

export interface SpeedTestResult {
  ts: number;
  backend: 'netperf' | 'http' | 'iperf3' | 'cli';
  server: string;
  downMbps: number;
  upMbps: number;
  pingMs: number;
  loadedPingMs: number;
  cpuPct?: number | undefined;
  iface?: string | undefined;
}

export interface MonitorSnapshot {
  available: boolean;
  tools: MonitorTools;
  preferredBackend: 'netperf' | 'http' | 'iperf3' | 'cli' | null;
  config: MonitorConfig;
  probeDown: boolean;
  probeDownSince: number;
  events: WanEvent[];
  results: SpeedTestResult[];
  job: SpeedJobState;
  wanUp: boolean;
  wanIface: string;
  wanUptimeSec: number;
  sqmActive?: boolean | undefined;
}

export interface DowntimeSummary {
  outageCount: number;
  totalDowntimeSec: number;
  currentlyDown: boolean;
  lastOutage: WanEvent | null;
  availabilityPct: number | null;
}

const CRON_PROBE_MARK = '# flux-wan-probe';
const CRON_SPEED_MARK = '# flux-speedtest';

export const DEFAULT_MONITOR_CONFIG: MonitorConfig = {
  persistFlash: false,
  probeEnabled: false, // opt-in: contacts a third party (R8)
  probeIntervalMin: 5,
  probeTarget: PROBE_HOST,
  speedBackend: 'auto',
  iperfServer: '',
  speedCron: 'off',
  speedCronTime: '04:15'
};

export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h < 24) return remM ? `${h}h ${remM}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH ? `${d}d ${remH}h` : `${d}d`;
}

export function validateServerTarget(raw: string): boolean {
  const v = raw.trim();
  if (!v || v.length > 128) return false;
  // Support optional host:port for iperf3
  const colonIdx = v.lastIndexOf(':');
  if (colonIdx > 0 && !v.includes(']')) {
    const host = v.slice(0, colonIdx);
    const portStr = v.slice(colonIdx + 1);
    if (/^\d+$/.test(portStr)) {
      return isHostnameOrIp(host) && isIntIn(portStr, 1, 65535);
    }
  }
  return isHostnameOrIp(v);
}

export { DNS_ONLY_IPS };

export function isValidHHMM(raw: string): boolean {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(raw.trim());
}

const SPEED_CRONS: readonly string[] = ['off', 'hourly', 'every6h', 'every12h', 'daily', 'weekly'] satisfies SpeedCron[];

export function validateMonitorConfig(cfg: MonitorConfig): string | null {
  if (!isHostnameOrIp(cfg.probeTarget.trim())) {
    return 'Probe target must be a valid IPv4/IPv6 address or hostname.';
  }
  if (!isIntIn(String(cfg.probeIntervalMin), 1, 60)) {
    return 'Probe interval must be between 1 and 60 minutes.';
  }
  const srv = cfg.iperfServer.trim();
  if (srv && !validateServerTarget(srv)) {
    return 'iperf3 server must be a valid hostname or IP (optionally host:port).';
  }
  if (srv && DNS_ONLY_IPS.has(srv)) {
    return `${srv} is a DNS/ping IP and does not run an iperf3/netperf speed server.`;
  }
  if (!SPEED_CRONS.includes(cfg.speedCron)) return tr('monitor.badSchedule', 'Choose one of the schedules in the list.');
  if (cfg.speedCronTime && !isValidHHMM(cfg.speedCronTime)) {
    return 'Schedule time must be a valid 24-hour time (HH:MM).';
  }
  return null;
}

/** The two WAN fields the status line reads, from either getWan() or its fallback. */
type WanFields = { iface?: unknown; uptimeSec?: unknown };

export function normEvent(input: unknown): WanEvent | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const ts = Number(raw.ts);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const action = raw.action === 'down' ? 'down' : 'up';
  return {
    ts,
    iface: String(raw.iface || 'wan'),
    action,
    ip: String(raw.ip || ''),
    durationSec: Math.max(0, Number(raw.durationSec) || 0),
    latencyMs: raw.latencyMs != null && Number.isFinite(Number(raw.latencyMs)) ? Number(raw.latencyMs) : undefined,
    anyWanUp: raw.anyWanUp as WanEvent['anyWanUp'],
    source: raw.source === 'probe' ? 'probe' : 'hotplug'
  };
}

export function normSpeed(input: unknown): SpeedTestResult | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const ts = Number(raw.ts);
  const downMbps = Number(raw.downMbps);
  const upMbps = Number(raw.upMbps);
  if (!Number.isFinite(ts) || ts <= 0 || !Number.isFinite(downMbps)) return null;
  const backend = raw.backend === 'iperf3' || raw.backend === 'cli' || raw.backend === 'http' ? raw.backend : 'netperf';
  const cpuRaw = raw.cpuPct != null && Number.isFinite(Number(raw.cpuPct)) ? Math.max(0, Math.min(100, Math.round(Number(raw.cpuPct)))) : undefined;
  const ifaceRaw = typeof raw.iface === 'string' && /^[A-Za-z0-9._@-]{1,32}$/.test(raw.iface.trim()) ? raw.iface.trim() : undefined;
  return {
    ts,
    backend,
    server: String(raw.server || 'auto'),
    downMbps: Math.max(0, downMbps),
    upMbps: Math.max(0, Number.isFinite(upMbps) ? upMbps : 0),
    pingMs: Math.max(0, Number(raw.pingMs) || 0),
    loadedPingMs: Math.max(0, Number(raw.loadedPingMs) || 0),
    ...(cpuRaw !== undefined ? { cpuPct: cpuRaw } : {}),
    ...(ifaceRaw ? { iface: ifaceRaw } : {})
  };
}

export function summarizeDowntime(events: WanEvent[], nowSec = Math.floor(Date.now() / 1000)): DowntimeSummary {
  const ordered = [...events].sort((a, b) => a.ts - b.ts);
  let outageCount = 0;
  let totalDowntimeSec = 0;
  let openDownTs: number | null = null;
  let sawDownOrInitialUp = false;
  let lastOutage: WanEvent | null = null;

  for (const ev of ordered) {
    if (ev.action === 'down') {
      outageCount++;
      openDownTs = ev.ts;
      sawDownOrInitialUp = true;
      lastOutage = { ...ev };
    } else if (ev.action === 'up') {
      if (openDownTs !== null) {
        if (ev.durationSec > 0) {
          totalDowntimeSec += ev.durationSec;
          if (lastOutage) lastOutage.durationSec = ev.durationSec;
        } else if (ev.ts > openDownTs) {
          const d = ev.ts - openDownTs;
          totalDowntimeSec += d;
          if (lastOutage) lastOutage.durationSec = d;
        }
        openDownTs = null;
      } else if (!sawDownOrInitialUp && ev.durationSec > 0) {
        totalDowntimeSec += ev.durationSec;
        sawDownOrInitialUp = true;
      }
    }
  }

  let currentlyDown = false;
  if (openDownTs !== null && nowSec >= openDownTs) {
    currentlyDown = true;
    const openDur = nowSec - openDownTs;
    totalDowntimeSec += openDur;
    if (lastOutage) lastOutage.durationSec = openDur;
  }

  let availabilityPct: number | null = null;
  if (ordered.length > 0) {
    const windowStart = Math.min(ordered[0]!.ts, nowSec - 60);
    const span = Math.max(1, nowSec - windowStart);
    availabilityPct = Math.max(0, Math.min(100, ((span - totalDowntimeSec) / span) * 100));
  }

  return { outageCount, totalDowntimeSec, currentlyDown, lastOutage, availabilityPct };
}

export function downtimeCsv(events: WanEvent[]): string {
  const lines = ['timestamp_iso,interface,event,source,duration_sec,ip,latency_ms'];
  for (const e of events) {
    lines.push([
      csvCell(new Date(e.ts * 1000).toISOString()),
      csvCell(e.iface),
      csvCell(e.action),
      csvCell(e.source || 'hotplug'),
      csvCell(e.durationSec),
      csvCell(e.ip || ''),
      csvCell(e.latencyMs ?? '')
    ].join(','));
  }
  return lines.join('\n') + '\n';
}

export function speedHistoryCsv(results: SpeedTestResult[]): string {
  const lines = ['timestamp_iso,backend,server,download_mbps,upload_mbps,idle_ping_ms,loaded_ping_ms'];
  for (const r of results) {
    lines.push([
      csvCell(new Date(r.ts * 1000).toISOString()),
      csvCell(r.backend),
      csvCell(r.server),
      csvCell(r.downMbps.toFixed(2)),
      csvCell(r.upMbps.toFixed(2)),
      csvCell(r.pingMs.toFixed(1)),
      csvCell(r.loadedPingMs.toFixed(1))
    ].join(','));
  }
  return lines.join('\n') + '\n';
}

export async function loadMonitorSnapshot(): Promise<MonitorSnapshot> {
  const wanPromise = getWan().catch(() => ({ up: false, interface: 'wan', uptimeSec: 0 }));
  try {
    const [caps, st, wan] = await Promise.all([
      callChecked(MonitorCapabilities, 'flux.monitor', 'capabilities', {}, { retries: 0 }),
      callChecked(MonitorStatus, 'flux.monitor', 'status', {}, { retries: 0 }),
      wanPromise
    ]);

    if (!caps.available) throw new Error('unavailable');

    const cfgRaw = caps.config;
    const rawSrv = (cfgRaw.iperfServer || '').trim();
    const config: MonitorConfig = {
      persistFlash: Boolean(cfgRaw.persistFlash),
      probeEnabled: Boolean(cfgRaw.probeEnabled),
      probeIntervalMin: Math.max(1, Math.min(60, cfgRaw.probeIntervalMin || 5)),
      probeTarget: cfgRaw.probeTarget || PROBE_HOST,
      speedBackend: cfgRaw.speedBackend,
      iperfServer: DNS_ONLY_IPS.has(rawSrv) ? '' : rawSrv,
      speedCron: cfgRaw.speedCron,
      speedCronTime: isValidHHMM(cfgRaw.speedCronTime || '') ? (cfgRaw.speedCronTime ?? '').trim() : '04:15'
    };

    const parsedEvents = st.events
      .map(normEvent)
      .filter((x): x is WanEvent => x !== null);
    // flux.monitor emits events newest-first in write order; preserve that across clock jumps (SPD-04).
    const events = st.eventsOrdered ? parsedEvents : parsedEvents.sort((a, b) => b.ts - a.ts);
    const results = st.results
      .map(normSpeed)
      .filter((x): x is SpeedTestResult => x !== null)
      .sort((a, b) => b.ts - a.ts);
    const rawJob = st.job;
    const job: SpeedJobState = {
      running: Boolean(rawJob.running),
      phase: rawJob.phase,
      ok: rawJob.ok,
      error: rawJob.error,
      result: normSpeed(rawJob.result),
      ts: rawJob.ts
    };

    return {
      available: true,
      tools: {
        netperf: Boolean(caps.tools.netperf),
        iperf3: Boolean(caps.tools.iperf3),
        cli: Boolean(caps.tools.cli),
        http: Boolean(caps.tools.http),
        curl: caps.tools.curl == null ? undefined : Boolean(caps.tools.curl),
        ping: Boolean(caps.tools.ping)
      },
      preferredBackend: caps.preferredBackend,
      config,
      probeDown: Boolean(st.probeDown),
      probeDownSince: st.probeDownSince || 0,
      events,
      results,
      job,
      wanUp: Boolean(wan?.up),
      wanIface: String((wan as WanFields | null)?.iface || 'wan'),
      wanUptimeSec: Number((wan as WanFields | null)?.uptimeSec) || 0,
      sqmActive: Boolean(caps.sqmActive)
    };
  } catch {
    const wan = await wanPromise;
    return {
      available: false,
      tools: { netperf: false, iperf3: false, cli: false, http: false, curl: false, ping: false },
      preferredBackend: null,
      config: { ...DEFAULT_MONITOR_CONFIG },
      probeDown: false,
      probeDownSince: 0,
      events: [],
      results: [],
      job: { running: false },
      wanUp: Boolean(wan?.up),
      wanIface: String((wan as WanFields | null)?.iface || 'wan'),
      wanUptimeSec: Number((wan as WanFields | null)?.uptimeSec) || 0,
      sqmActive: false
    };
  }
}

export async function saveMonitorConfig(cfg: MonitorConfig): Promise<void> {
  const err = validateMonitorConfig(cfg);
  if (err) throw new Error(err);

  const ext = await findExternalUciChanges(['flux']);
  if (Object.keys(ext).length > 0) {
    throw new Error(tr('monitor.pendingLuciChangesExistIn', 'Pending LuCI changes exist in /etc/config/flux. Review or discard them before modifying monitoring settings.'));
  }

  const values: Record<string, string> = {
    persist_flash: cfg.persistFlash ? '1' : '0',
    probe_enabled: cfg.probeEnabled ? '1' : '0',
    probe_interval_min: String(Math.round(cfg.probeIntervalMin)),
    probe_target: cfg.probeTarget.trim(),
    speed_backend: cfg.speedBackend,
    iperf_server: cfg.iperfServer.trim(),
    speed_cron: cfg.speedCron,
    speed_cron_time: isValidHHMM(cfg.speedCronTime || '') ? cfg.speedCronTime.trim() : '04:15'
  };

  try {
    const existing = await getUciSection('flux', 'monitor').catch(() => null);
    const hasSection = Boolean(existing && Object.keys(existing).length > 0);
    if (!hasSection) {
      await uciAdd('flux', 'monitor', 'monitor', values);
    } else {
      await uciSet('flux', 'monitor', values);
    }
    await uciApply();
  } catch (e) {
    await uciRevert('flux').catch(() => {});
    throw e;
  }

  // Synchronize BusyBox cron lines without touching user or other Flux cron jobs.
  const kept: string[] = [];
  if (cfg.probeEnabled) {
    const mins = Math.max(1, Math.min(60, Math.round(cfg.probeIntervalMin)));
    const expr = mins === 60 ? '0 * * * *' : `*/${mins} * * * *`;
    kept.push(`${expr} /usr/libexec/rpcd/flux.monitor call probe_now </dev/null >/dev/null 2>&1 ${CRON_PROBE_MARK}`);
  }
  if (cfg.speedCron !== 'off') {
    const timeStr = isValidHHMM(cfg.speedCronTime || '') ? cfg.speedCronTime.trim() : '04:15';
    const [hh, mm] = timeStr.split(':');
    const h = Number(hh);
    const m = Number(mm);
    const cronExpr: Record<Exclude<SpeedCron, 'off'>, string> = {
      hourly: '15 * * * *',
      every6h: '15 */6 * * *',
      every12h: '15 */12 * * *',
      daily: `${m} ${h} * * *`,
      weekly: `${m} ${h} * * 0`
    };
    const expr = cronExpr[cfg.speedCron] || `${m} ${h} * * *`;
    kept.push(`${expr} /usr/libexec/rpcd/flux.monitor call run_speedtest </dev/null >/dev/null 2>&1 ${CRON_SPEED_MARK}`);
  }
  // Shared crontab writer (C-79): re-reads the file and swaps only the two Flux marker lines.
  await editCrontab((cur) => replaceMarkedCronLines(cur, [CRON_PROBE_MARK, CRON_SPEED_MARK], kept));
}

export async function runConnectivityProbe(): Promise<{ reachable: boolean; target: string; latencyMs: number | null; ts: number }> {
  const r = await callChecked(MonitorProbe, 'flux.monitor', 'probe_now', {}, { timeoutMs: TIMEOUT_MS.monitorProbe, retries: 0 });
  return {
    reachable: Boolean(r.reachable),
    target: r.target || '',
    latencyMs: r.latencyMs ?? null,
    ts: r.ts || Math.floor(Date.now() / 1000)
  };
}

export async function getSpeedJob(): Promise<SpeedJobState> {
  const r = await callChecked(MonitorSpeedJob, 'flux.monitor', 'speed_job', {}, { timeoutMs: TIMEOUT_MS.speedJob, retries: 0 });
  return {
    running: Boolean(r.running),
    phase: r.phase,
    ok: r.ok,
    error: r.error,
    result: normSpeed(r.result),
    ts: r.ts
  };
}

export async function runSpeedTest(
  backend: SpeedBackend = 'auto',
  server = '',
  onProgress?: (phase: string) => void
): Promise<SpeedTestResult> {
  const trimmed = server.trim();
  if (trimmed && !validateServerTarget(trimmed)) {
    throw new Error(tr('monitor.serverMustBeAValid', 'Server must be a valid hostname or IP (optionally host:port).'));
  }
  const r = await callChecked(
    MonitorAction,
    'flux.monitor',
    'run_speedtest',
    { backend, server: trimmed },
    { timeoutMs: TIMEOUT_MS.speedStart, retries: 0 }
  );
  if (!r.ok) {
    throw new Error(r.error || 'Speed test could not start.');
  }
  // Synchronous reply compatibility (e.g. direct result mocks)
  if (r.result) {
    const parsed = normSpeed(r.result);
    if (!parsed) throw new Error(tr('monitor.speedTestReturnedInvalidMeasurements', 'Speed test returned invalid measurements.'));
    return parsed;
  }
  // Asynchronous background worker polling (prevents rpcd 30s timeout on slow/unreachable servers)
  // netperf may try 4 servers at up to 20 s each on the router (HW-45).
  const deadline = Date.now() + 100_000;
  while (Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, POLL_MS.speedJob));
    const job = await getSpeedJob();
    if (job.phase) onProgress?.(job.phase);
    if (!job.running) {
      if (job.ok && job.result) return job.result;
      throw new Error(job.error || 'Speed test did not complete.');
    }
  }
  throw new Error(tr('monitor.speedTestTimedOutWaiting', 'Speed test timed out waiting for router measurements.'));
}

export async function clearMonitorHistory(target: 'downtime' | 'speed' | 'all'): Promise<void> {
  const r = await callChecked(MonitorAction, 'flux.monitor', 'clear_history', { target }, { retries: 0 });
  if (r.ok === false) {
    throw new Error(r.error || 'Could not clear history.');
  }
}
