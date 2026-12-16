// Pure helpers for drawing a router's physical ports (Overview "Physical Ports" card).
import type { PortStatus } from './net';

export function isWanPort(portName: string, wanDevice = ''): boolean {
  return Boolean(wanDevice && portName === wanDevice) || /^wan/i.test(portName);
}

/** "lan1" -> "LAN 1", the WAN jack -> "WAN". */
export function formatPortTitle(portName: string, wanDevice = ''): string {
  if (isWanPort(portName, wanDevice)) return 'WAN';
  return portName.replace(/^([a-zA-Z]+)(\d+)$/, (_, a, n) => `${a} ${n}`).toUpperCase();
}

export function portSpeedLabel(up: boolean, speedMbps: number | null): string {
  if (!up || !speedMbps || speedMbps <= 0) return '';
  if (speedMbps >= 1000) return `${Number((speedMbps / 1000).toFixed(1))} G`;
  return `${Math.round(speedMbps)}M`;
}

/** Colour tier + signal bars (0–4, same scale as client signal, see signalBars) for a link speed. */
export function portTier(up: boolean, speedMbps: number | null): { cls: string; bars: number } {
  if (!up) return { cls: 't-down', bars: 0 };
  if (speedMbps != null && speedMbps >= 10000) return { cls: 't-10g', bars: 4 };
  if (speedMbps != null && speedMbps >= 2500) return { cls: 't-25g', bars: 4 };
  if (speedMbps != null && speedMbps >= 1000) return { cls: 't-1g', bars: 4 };
  if (speedMbps != null && speedMbps >= 100) return { cls: 't-100m', bars: 2 };
  if (speedMbps != null && speedMbps > 0) return { cls: 't-10m', bars: 1 };
  // Link up but the speed is unknown: neutral, never painted as 1G.
  return { cls: 't-unknown', bars: 0 };
}

/** WAN first, then LAN ports in natural order (lan2 before lan10). */
export function sortPorts(ports: PortStatus[], wanDevice = ''): PortStatus[] {
  return [...ports].sort((a, b) => {
    const aw = isWanPort(a.name, wanDevice) ? 0 : 1;
    const bw = isWanPort(b.name, wanDevice) ? 0 : 1;
    return aw !== bw ? aw - bw : a.name.localeCompare(b.name, undefined, { numeric: true });
  });
}

/**
 * Which ports moved traffic since the previous sample (drives the green activity LED).
 * Returns the new per-port byte totals to pass back in on the next call.
 */
export function portActivity(
  ports: PortStatus[],
  prevTotals: Record<string, number>
): { active: Record<string, boolean>; totals: Record<string, number> } {
  const active: Record<string, boolean> = {};
  const totals: Record<string, number> = {};
  for (const p of ports) {
    const total = (p.rxBytes ?? 0) + (p.txBytes ?? 0);
    totals[p.name] = total;
    const prev = prevTotals[p.name];
    active[p.name] = p.up && prev != null && total > prev;
  }
  return { active, totals };
}
