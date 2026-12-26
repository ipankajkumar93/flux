// Speed & Uptime screen logic (U-R5j): which speed engine runs, server checks before a test, the history
// chart, labels and the automated-test toggle. Pure helpers; the screen keeps the router calls.
import {
  DNS_ONLY_IPS,
  type MonitorConfig,
  type MonitorSnapshot,
  type SpeedBackend,
  type SpeedTestResult
} from './monitor';

export const NETPERF_HOSTS = [
  'netperf.bufferbloat.net',
  'netperf-east.bufferbloat.net',
  'netperf-west.bufferbloat.net',
  'netperf-eu.bufferbloat.net'
] as const;
export const IPERF_HOSTS = ['ping.online.net:5201', 'ping.online.net:5205', 'speedtest.uztelecom.uz:5202'] as const;
export const DEFAULT_CRON_TIME = '04:15';

export type SpeedCronOn = Exclude<MonitorConfig['speedCron'], 'off'>;

export function hasAnySpeedTool(snap: MonitorSnapshot | null): boolean {
  return Boolean(snap && (snap.tools.netperf || snap.tools.http || snap.tools.iperf3 || snap.tools.cli));
}

/** The engine "Auto" resolves to: HTTPS, then netperf, then iperf3, then what the router prefers. */
export function effectiveEngine(backend: SpeedBackend, snap: MonitorSnapshot | null): SpeedBackend {
  if (backend !== 'auto') return backend;
  if (snap?.tools.http) return 'http';
  if (snap?.tools.netperf) return 'netperf';
  if (snap?.tools.iperf3) return 'iperf3';
  return snap?.preferredBackend ?? 'http';
}

export const usesServer = (engine: SpeedBackend) => engine === 'netperf' || engine === 'iperf3';

/** A DNS/ping-only address typed as the netperf/iperf3 server (it runs no speed server). */
export function dnsServerWarn(engine: SpeedBackend, server: string): boolean {
  const s = server.trim();
  return usesServer(engine) && s !== '' && DNS_ONLY_IPS.has(s);
}

/** Why a speed test cannot start with this engine and server, or '' when it can. */
export function speedPreflight(backend: SpeedBackend, server: string): string {
  const srv = server.trim();
  if (backend === 'iperf3' && !srv) {
    return 'Enter an iperf3 server address below (for example ping.online.net:5201 or a local iperf3 host).';
  }
  if (usesServer(backend) && DNS_ONLY_IPS.has(srv)) {
    return `${srv} is a DNS/ping IP and does not run ${backend}. Clear Custom test server to use default servers or switch to Built-in HTTPS.`;
  }
  return '';
}

/** The last 14 runs, oldest first. */
export function chartRuns(results: SpeedTestResult[]): SpeedTestResult[] {
  return results.slice(0, 14).reverse();
}
export function chartPeak(runs: SpeedTestResult[]): number {
  return Math.max(20, ...runs.map((r) => Math.max(r.downMbps, r.upMbps)));
}
/** Bar height in percent of the peak, at least 6 so a slow run stays visible. */
export function barPct(mbps: number, peak: number): number {
  return Math.max(6, Math.round((mbps / peak) * 100));
}

export function toolsLabel(tools: MonitorSnapshot['tools']): string {
  if (tools.http) {
    if (tools.netperf) return 'Cloudflare HTTPS + netperf';
    if (tools.iperf3) return 'Cloudflare HTTPS + iperf3';
    return 'Cloudflare HTTPS ready';
  }
  if (tools.netperf) return 'netperf ready';
  if (tools.iperf3) return 'iperf3 ready';
  return 'Tool needed';
}
export function autoEngineLabel(tools: MonitorSnapshot['tools']): string {
  return tools.http ? 'Cloudflare HTTPS · Recommended' : tools.netperf ? 'speedtest-netperf' : 'iperf3';
}

export function fmtTs(sec: number): string {
  if (!sec) return '—';
  return new Date(sec * 1000).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}
export function fmtDay(sec: number): string {
  return new Date(sec * 1000).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' });
}
export function speedText(r: { downMbps: number; upMbps: number }): string {
  return `Speed test: ↓ ${r.downMbps.toFixed(1)} Mbps · ↑ ${r.upMbps.toFixed(1)} Mbps`;
}

export function probeMessage(r: { reachable: boolean; target: string; latencyMs?: number | null | undefined }): string {
  return r.reachable
    ? `Reachable (${r.target}${r.latencyMs != null ? ` · ${r.latencyMs.toFixed(1)} ms` : ''})`
    : `Unreachable (${r.target})`;
}

/** Turning the automated test on restores the last schedule; off remembers it. */
export function speedCronToggle(
  current: MonitorConfig['speedCron'],
  enabled: boolean,
  last: SpeedCronOn
): { speedCron: MonitorConfig['speedCron']; last: SpeedCronOn } {
  if (enabled) return { speedCron: last || 'daily', last };
  return { speedCron: 'off', last: current !== 'off' ? current : last };
}

/** The "Where to verify in LuCI" table. */
export const SPEED_LUCI_ROWS = [
  {
    what: 'WAN ifup / ifdown downtime events',
    luci: 'Status → System Log (netifd hotplug)',
    config: '/etc/hotplug.d/iface/99-flux-wan'
  },
  {
    what: 'Probe & speed-test preferences',
    luci: 'System → Startup / Scheduled Tasks',
    config: '/etc/config/flux · /etc/crontabs/root'
  }
];
