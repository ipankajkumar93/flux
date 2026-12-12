/** Time left until the next refresh (never negative). */
export function remainingMs(lastAt: number, intervalMs: number, now = Date.now()): number {
  if (!(intervalMs > 0) || !(lastAt > 0)) return 0;
  return Math.max(0, lastAt + intervalMs - now);
}

/** Compact countdown text: "60s" … "0s" up to a minute, then "4m 05s", "11h 58m". Rounds up. */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s <= 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}
