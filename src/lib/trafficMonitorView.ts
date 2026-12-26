// Live Monitor helpers (U-R5s): per-interface rates from byte counters, the 60-sample history, the top
// rows, chart scale and hover text.

/** Samples kept per interface (one per second). */
export const TRAFFIC_SAMPLES = 60;

export interface TrafficHistory {
  down: number[];
  up: number[];
  peak: number;
}
export interface TrafficRow {
  name: string;
  down: number;
  up: number;
  total: number;
}
export type Counters = Map<string, { rx: number; tx: number }>;

export const zeros = (): number[] => Array<number>(TRAFFIC_SAMPLES).fill(0);

export function fmtRate(mbps: number): { val: string; unit: string } {
  if (mbps >= 1000) return { val: (mbps / 1000).toFixed(2), unit: 'Gbps' };
  if (mbps < 1 && mbps > 0) return { val: Math.round(mbps * 1000).toString(), unit: 'Kbps' };
  return { val: mbps.toFixed(1), unit: 'Mbps' };
}

/**
 * One poll: Mbps per interface since the previous counters (`dt` seconds ago; 0 on the first poll),
 * and each interface's history shifted by one sample (only once it has a previous reading).
 * `history` is updated in place.
 */
export function sampleRates(
  devs: { name: string; rxBytes: number; txBytes: number }[],
  prev: Counters,
  dt: number,
  history: Map<string, TrafficHistory>
): { next: Counters; table: TrafficRow[] } {
  const next: Counters = new Map();
  const table: TrafficRow[] = [];
  for (const d of devs) {
    next.set(d.name, { rx: d.rxBytes, tx: d.txBytes });
    const p = prev.get(d.name);
    let dMbps = 0;
    let uMbps = 0;
    if (p && dt > 0) {
      dMbps = Math.max(0, ((d.rxBytes - p.rx) * 8) / dt / 1e6);
      uMbps = Math.max(0, ((d.txBytes - p.tx) * 8) / dt / 1e6);
    }
    table.push({ name: d.name, down: dMbps, up: uMbps, total: d.rxBytes + d.txBytes });
    const h = history.get(d.name) ?? { down: zeros(), up: zeros(), peak: 0 };
    if (p) {
      h.down = [...h.down.slice(1), dMbps];
      h.up = [...h.up.slice(1), uMbps];
      h.peak = Math.max(h.peak, dMbps);
    }
    history.set(d.name, h);
  }
  return { next, table };
}

/** A theme colour (`#rrggbb`) at this opacity, for the chart's fill. */
export const fade = (hex: string, opacity: number): string =>
  /^#[0-9a-f]{6}$/i.test(hex) ? hex + Math.round(opacity * 255).toString(16).padStart(2, '0') : hex;

/** The ten busiest interfaces that moved any bytes. */
export const topRows = (table: TrafficRow[]): TrafficRow[] =>
  table
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, 10);

/** Y-axis top: whole Mbps under 5, else the next multiple of 5. */
export function chartMax(down: number[], up: number[]): number {
  const rawMax = Math.max(...down, ...up, 0.5);
  return rawMax < 5 ? Math.max(1, Math.ceil(rawMax)) : Math.ceil(rawMax / 5) * 5;
}

/** Sample index under the pointer, clamped to the chart. */
export function hoverIndexAt(clientX: number, left: number, width: number, padL: number, padR: number): number {
  const rel = (clientX - left - padL) / Math.max(1, width - padL - padR);
  return Math.max(0, Math.min(TRAFFIC_SAMPLES - 1, Math.round(rel * (TRAFFIC_SAMPLES - 1))));
}

export function hoverText(idx: number, down: number[], up: number[]): string {
  const d = fmtRate(down[idx] ?? 0);
  const u = fmtRate(up[idx] ?? 0);
  return `-${TRAFFIC_SAMPLES - 1 - idx}s  ↓ ${d.val} ${d.unit}  ↑ ${u.val} ${u.unit}`;
}
