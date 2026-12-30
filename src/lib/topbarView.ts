// Top bar helpers (U-R5t): the bell's alert rows (audit findings + Wi-Fi drift), badge, update and
// Internet pill texts.
import type { FleetAuditReport } from './audit';
import type { MeshSyncState } from './meshSync';
import { NO_ROOT_PASSWORD } from './rootPassword';
import type { FleetRouterUpdateStatus } from './update';

export interface AlertRouter {
  ip: string;
  name: string;
  role: string;
  count: number;
  outOfSync: boolean;
  topTitle: string;
}

/**
 * One row per router with findings or out of sync; Adopted APs only known from mesh sync are added.
 * A missing router password has a row of its own in the bell, so it is not counted here.
 */
export function alertRoutersOf(
  report: FleetAuditReport | null | undefined,
  sync: Pick<MeshSyncState, 'outOfSyncIps' | 'outOfSyncNames'>
): AlertRouter[] {
  const map = new Map<string, AlertRouter>();
  for (const r of report?.routers ?? []) {
    const oos = r.outOfSync || sync.outOfSyncIps.includes(r.ip);
    const findings = r.findings.filter((f) => f.ruleId !== NO_ROOT_PASSWORD);
    if (findings.length > 0 || oos) {
      map.set(r.ip, {
        ip: r.ip,
        name: r.name,
        role: r.role,
        count: findings.length || (oos ? 1 : 0),
        outOfSync: oos,
        topTitle: findings[0]?.title || 'Wi-Fi configuration out of sync'
      });
    }
  }
  for (const ip of sync.outOfSyncIps) {
    if (!map.has(ip)) {
      map.set(ip, {
        ip,
        name: sync.outOfSyncNames[ip] || ip,
        role: 'adopt',
        count: 1,
        outOfSync: true,
        topTitle: 'Adopted AP is out of sync'
      });
    }
  }
  return [...map.values()];
}

export const badgeText = (n: number): string => (n > 99 ? '99+' : String(n));

export const alertChipText = (ar: Pick<AlertRouter, 'outOfSync' | 'count'>): string =>
  ar.outOfSync ? 'Out of sync' : `${ar.count} issue${ar.count === 1 ? '' : 's'}`;

/** "Flux 1.2.3" without the apk release suffix. */
export const updateChipVersion = (v: string): string => v.replace(/-r?\d+$/, '');

export function updateRowHint(pu: Pick<FleetRouterUpdateStatus, 'role' | 'installedVersion' | 'availableVersion'>) {
  const role = pu.role === 'gateway' ? 'Gateway' : pu.role === 'adopt' ? 'Adopted AP' : 'Monitored AP';
  return `${role} · ${pu.installedVersion ? `${pu.installedVersion} → ${pu.availableVersion}` : 'Update available'}`;
}

export const wanPillText = (up: boolean | null): string => (up === null ? 'Checking…' : up ? 'Online' : 'Offline');

export const wanPillTitle = (up: boolean | null): string =>
  (up === null ? 'Checking Internet status…' : up ? 'Internet is online' : 'Internet is offline') +
  ' · auto-refreshes every 5s';
