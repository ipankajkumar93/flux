// Overview live WAN graph maths (U-R5y): rate from two counter readings, error back-off, aria text.

export interface CounterSample {
  rx: number;
  tx: number;
  ts: number;
}

/**
 * Mbps between two readings `ts` ms apart; null on a counter reset (reboot/reconnect) or a gap
 * under 0.35 s, which only re-baselines.
 */
export function ratesBetween(
  prev: CounterSample,
  cur: { rxBytes: number; txBytes: number },
  ts: number
): { down: number; up: number } | null {
  const dt = (ts - prev.ts) / 1000;
  if (dt < 0.35 || cur.rxBytes < prev.rx || cur.txBytes < prev.tx) return null;
  return {
    down: ((cur.rxBytes - prev.rx) * 8) / dt / 1e6,
    up: ((cur.txBytes - prev.tx) * 8) / dt / 1e6
  };
}

/** Next poll delay: the interval, doubling per consecutive failure up to `maxMs`. */
export const backoffMs = (failures: number, intervalMs: number, maxMs: number): number =>
  failures ? Math.min(maxMs, intervalMs * 2 ** failures) : intervalMs;

export function wanGraphAria(down: number | null, up: number | null, peak: number): string {
  return down != null
    ? `WAN throughput, last 60 seconds: download ${down.toFixed(1)} Mbps, upload ${(up ?? 0).toFixed(1)} Mbps, peak download ${peak.toFixed(1)} Mbps`
    : 'WAN throughput graph, collecting data';
}
