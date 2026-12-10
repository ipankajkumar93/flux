// Internet activity history for the dashboard graph.
// - Live (last hour): WAN byte-counter rates sampled while the dashboard is open.
// - 24 h / 7 d: vnstat 2.x 5-minute and hourly series (the same `vnstat --json`
//   call Usage History already makes; no new router permissions).
// - Health: outage intervals derived from the flux.monitor WAN event log.
import { call } from './ubus';
import type { WanEvent } from './monitor';

export interface RatePoint { ts: number; rxMbps: number; txMbps: number; }
export interface Interval { start: number; end: number; }
export interface WanHistory { available: boolean; iface: string; fiveMin: RatePoint[]; hourly: RatePoint[]; }

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
};

/** Seconds since epoch for a vnstat 2.x entry: prefers `timestamp`, else builds it from date/time (local time). */
export function vnstatEntryTs(e: any): number {
  if (e && Number.isFinite(e.timestamp) && e.timestamp > 0) return Math.floor(e.timestamp);
  const d = e?.date ?? {};
  const t = e?.time ?? {};
  if (!d.year || !d.month) return 0;
  return Math.floor(new Date(d.year, d.month - 1, d.day || 1, t.hour || 0, t.minute || 0).getTime() / 1000);
}

/** Converts vnstat byte buckets to average Mbps over each bucket, oldest first. */
export function bucketsToRates(entries: any[], bucketSec: number): RatePoint[] {
  if (!Array.isArray(entries) || bucketSec <= 0) return [];
  return entries
    .map((e) => ({
      ts: vnstatEntryTs(e),
      rxMbps: (num(e?.rx) * 8) / bucketSec / 1e6,
      txMbps: (num(e?.tx) * 8) / bucketSec / 1e6,
    }))
    .filter((p) => p.ts > 0)
    .sort((a, b) => a.ts - b.ts);
}

/** Picks the WAN interface from vnstat JSON and returns its 5-minute and hourly series. */
export function parseVnstatHistory(json: any, wanDev: string): WanHistory {
  const ifaces: any[] = Array.isArray(json?.interfaces) ? json.interfaces : [];
  const pick = ifaces.find((i) => i?.name === wanDev) || ifaces.find((i) => i?.name && i.name !== 'lo') || null;
  if (!pick) return { available: false, iface: '', fiveMin: [], hourly: [] };
  const t = pick.traffic ?? {};
  return {
    available: true,
    iface: String(pick.name || ''),
    fiveMin: bucketsToRates(t.fiveminute ?? [], 300),
    hourly: bucketsToRates(t.hour ?? [], 3600),
  };
}

export async function loadWanHistory(wanDev: string): Promise<WanHistory> {
  try {
    const r = await call<any>('file', 'exec', { command: 'vnstat', params: ['--json'] }, { retries: 0 });
    if (typeof r?.code === 'number' && r.code !== 0) return { available: false, iface: '', fiveMin: [], hourly: [] };
    return parseVnstatHistory(JSON.parse(String(r?.stdout ?? '')), wanDev);
  } catch {
    return { available: false, iface: '', fiveMin: [], hourly: [] };
  }
}

/** Outage intervals from WAN events (newest-first or any order). An unmatched `down` runs until `nowSec`. */
export function outageIntervals(events: WanEvent[], nowSec = Math.floor(Date.now() / 1000)): Interval[] {
  const sorted = [...(events ?? [])].filter((e) => e && Number.isFinite(e.ts)).sort((a, b) => a.ts - b.ts);
  const out: Interval[] = [];
  let openDown: number | null = null;
  for (const e of sorted) {
    if (e.action === 'down') {
      if (openDown === null) openDown = e.ts;
    } else if (e.action === 'up') {
      const dur = Math.max(0, Number(e.durationSec) || 0);
      const start = openDown ?? (dur > 0 ? e.ts - dur : null);
      if (start !== null && e.ts > start) out.push({ start, end: e.ts });
      openDown = null;
    }
  }
  if (openDown !== null && nowSec > openDown) out.push({ start: openDown, end: nowSec });
  return out;
}

/** Clips intervals to [from, to] and returns them as 0..1 fractions of that range. */
export function intervalsInRange(intervals: Interval[], from: number, to: number): { left: number; width: number }[] {
  const span = to - from;
  if (span <= 0) return [];
  return intervals
    .filter((i) => i.end > from && i.start < to)
    .map((i) => {
      const s = Math.max(i.start, from);
      const e = Math.min(i.end, to);
      return { left: (s - from) / span, width: (e - s) / span };
    });
}

/** A round axis maximum (1, 2, 5 × 10^n) at or above `v`, never below 1. */
export function niceMax(v: number): number {
  if (!Number.isFinite(v) || v <= 1) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Axis with four equal steps of a round size (1, 2, 2.5 or 5 × 10^n) that covers `v`. */
export function niceAxis(v: number, steps = 4): { max: number; step: number } {
  const raw = Number.isFinite(v) && v > 0 ? v / steps : 0.25;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw - 1e-12) ?? 10 * p;
  return { max: step * steps, step };
}

/** Axis label: whole numbers stay whole, otherwise up to two decimals without trailing zeros. */
export function fmtAxis(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)));
}

/** Mbps with sensible precision: 0.42 · 3.5 · 18 · 264. */
export function fmtMbps(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '0';
  if (v < 1) return v.toFixed(2);
  if (v < 10) return v.toFixed(1);
  return Math.round(v).toString();
}

// ---- Live samples: kept in memory for this browser tab (survive page switches, not reloads) ----
const LIVE_MAX = 720; // 1 h at 5 s
const live: RatePoint[] = [];
export function pushLiveSample(rxMbps: number | null, txMbps: number | null, tsSec = Math.floor(Date.now() / 1000)): void {
  if (rxMbps == null || txMbps == null || !Number.isFinite(rxMbps) || !Number.isFinite(txMbps)) return;
  const last = live[live.length - 1];
  if (last && tsSec - last.ts < 2) return; // ignore duplicate updates within the same poll
  live.push({ ts: tsSec, rxMbps: Math.max(0, rxMbps), txMbps: Math.max(0, txMbps) });
  const cutoff = tsSec - 3600;
  while (live.length && (live[0].ts < cutoff || live.length > LIVE_MAX)) live.shift();
}
export function liveSamples(): RatePoint[] { return live.slice(); }
export function clearLiveSamples(): void { live.length = 0; }
