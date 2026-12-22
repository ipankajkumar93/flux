// Wi-Fi schedules across the mesh (U-SCHED-AP, approved 2026-12-22).
// - Adopted APs mirror the Gateway's Wi-Fi, so they also follow its schedules: every Gateway schedule
//   with `mirror` on is copied to each signed-in Adopted AP that has the same SSID, as a read-only
//   `flux.wifisched` section with `origin 'gateway'`. The AP's own helper (wifi-sched.uc, part of core
//   flux on every AP) runs it by the AP's clock. Leaving the mesh removes the copies.
// - Monitored APs keep their own settings: the Wi-Fi Schedule tab edits their schedules directly
//   through their signed-in session (same lib, other client).
// Every write goes through the AP's own authenticated ubus session (getBeaconClient), never a shell.
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getBeaconClient } from './beaconSession';
import { meshTargets as scheduleTargets, type MeshTarget } from './meshTargets';

export { scheduleTargets, type MeshTarget };
import { getUciConfig, noUciIfMissing, type UciSection } from './schemas';
import { loadWireless } from './wireless';
import { errorText } from './errors';
import {
  ensureWifiSchedCron,
  loadWifiSchedules,
  scheduleNetworks,
  sectionValues,
  type WifiSchedule
} from './wifiSchedule';

export const MIRROR_PREFIX = 'wsgw_';
const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v.join(' ') : v));

/** Section id of the copy of Gateway section `gwId` on an AP (UCI names: [A-Za-z0-9_]). */
export function mirrorId(gwId: string): string {
  return MIRROR_PREFIX + gwId.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 48);
}

export interface MirrorPlan {
  set: { id: string; exists: boolean; values: Record<string, string | string[]> }[];
  del: string[];
}

const sameValues = (cur: UciSection | undefined, want: Record<string, string | string[]>): boolean =>
  !!cur && Object.entries(want).every(([k, v]) => text(cur[k]) === text(v));

/**
 * What the AP must change so its Gateway copies equal `gateway` (pure). Only sections marked
 * `origin 'gateway'` are ever touched; the AP's own schedules stay as they are. A schedule is copied
 * only when the AP has that SSID as an access point.
 */
export function planApMirror(
  gateway: WifiSchedule[],
  apFlux: Record<string, UciSection>,
  apSsids: readonly string[]
): MirrorPlan {
  const plan: MirrorPlan = { set: [], del: [] };
  const wanted = new Set<string>();
  for (const g of gateway) {
    if (!g.mirror || g.origin === 'gateway' || !apSsids.includes(g.ssid)) continue;
    const id = mirrorId(g.id);
    wanted.add(id);
    const values = { ...sectionValues(g.ssid, g), origin: 'gateway', mirror: '0' };
    const cur = apFlux[id];
    if (cur && cur['.type'] !== 'wifisched') continue; // never overwrite a foreign section
    if (!sameValues(cur, values)) plan.set.push({ id, exists: !!cur, values });
  }
  for (const [id, s] of Object.entries(apFlux)) {
    if (s['.type'] === 'wifisched' && text(s.origin) === 'gateway' && !wanted.has(id)) plan.del.push(id);
  }
  return plan;
}

/**
 * Brings one AP's Gateway copies in line with `gateway` and returns how many sections changed.
 * With `dryRun` nothing is written: the count says how far behind the AP is.
 */
export async function mirrorSchedulesToAp(gateway: WifiSchedule[], ap: UbusClient, dryRun = false): Promise<number> {
  const [apFlux, radios] = await Promise.all([getUciConfig('flux', ap).catch(noUciIfMissing), loadWireless(ap)]);
  const apSsids = scheduleNetworks(radios.flatMap((r) => r.ssids)).map((n) => n.ssid);
  const plan = planApMirror(gateway, apFlux, apSsids);
  const changed = plan.set.length + plan.del.length;
  if (dryRun) return changed;
  for (const s of plan.set) {
    if (s.exists) await ap.uciSet('flux', s.id, s.values);
    else await ap.uciAdd('flux', 'wifisched', s.id, s.values);
  }
  // Removing a copy is enough: the AP's helper turns back on what it turned off, then drops its cron line.
  for (const id of plan.del) await ap.uciDelete('flux', id);
  if (changed) await ap.uciApply();
  await ensureWifiSchedCron(await loadWifiSchedules(ap), ap);
  return changed;
}

/** Deletes every Gateway copy on an AP (it leaves the mesh, or becomes a Monitored AP). */
export async function removeMirroredSchedules(ap: UbusClient): Promise<number> {
  const apFlux = await getUciConfig('flux', ap).catch(noUciIfMissing);
  const ids = planApMirror([], apFlux, []).del;
  for (const id of ids) await ap.uciDelete('flux', id);
  if (ids.length) await ap.uciApply();
  return ids.length;
}

export interface MirrorOutcome {
  ip: string;
  name: string;
  ok: boolean;
  changed: number;
  error?: string;
  /** Not signed in: only the Beacons page can fix it, not a retry. */
  signIn?: boolean;
}

/**
 * Copies the Gateway's schedules to every Adopted AP. An AP that is not signed in or cannot be
 * reached is reported (with the reason), never skipped silently; the others still get updated.
 * `dryRun` only checks: `changed` is then how many sections each AP is behind.
 */
export async function mirrorToAdoptedAps(
  targets?: MeshTarget[],
  opts: { dryRun?: boolean; gwClient?: UbusClient; clientFor?: (ip: string) => UbusClient } = {}
): Promise<MirrorOutcome[]> {
  const gwClient = opts.gwClient ?? defaultUbusClient;
  const clientFor = opts.clientFor ?? getBeaconClient;
  const list = (targets ?? (await scheduleTargets(gwClient))).filter((t) => t.kind === 'adopt');
  if (!list.length) return [];
  const gateway = await loadWifiSchedules(gwClient);
  const out: MirrorOutcome[] = [];
  for (const t of list) {
    if (!t.signedIn) {
      out.push({
        ...pick(t),
        ok: false,
        changed: 0,
        signIn: true,
        error: tr('wifisched.apSignIn', 'Sign in to this access point on the Beacons page first.')
      });
      continue;
    }
    try {
      out.push({ ...pick(t), ok: true, changed: await mirrorSchedulesToAp(gateway, clientFor(t.ip), opts.dryRun) });
    } catch (e) {
      out.push({
        ...pick(t),
        ok: false,
        changed: 0,
        error: errorText(e, tr('wifisched.apFailed', 'Could not update this access point.'))
      });
    }
  }
  return out;
}
const pick = (t: MeshTarget) => ({ ip: t.ip, name: t.name });

/**
 * A schedule runs by the AP's own clock: warn when its time zone differs from this router's or its
 * clock is more than 2 minutes off (no NTP yet). '' when they agree or cannot be read.
 */
export async function apClockWarning(ap: UbusClient, gw: UbusClient = defaultUbusClient): Promise<string> {
  const zone = async (c: UbusClient) => {
    const sys = await getUciConfig('system', c).catch(() => ({}) as Record<string, UciSection>);
    const s = Object.values(sys).find((x) => x['.type'] === 'system');
    return text(s?.zonename) || text(s?.timezone) || 'UTC';
  };
  const clock = (c: UbusClient) =>
    c
      .call<{ result?: number }>('luci', 'getUnixtime', {}, { retries: 0 })
      .then((r) => (typeof r?.result === 'number' ? r.result : NaN))
      .catch(() => NaN);
  const [zAp, zGw, tAp, tGw] = await Promise.all([zone(ap), zone(gw), clock(ap), clock(gw)]);
  if (zAp !== zGw) {
    return tr(
      'wifisched.apZone',
      'This access point uses the time zone {ap}, this router {gw}. Its schedule follows {ap}.',
      {
        ap: zAp,
        gw: zGw
      }
    );
  }
  if (Number.isFinite(tAp) && Number.isFinite(tGw) && Math.abs(tAp - tGw) > 120) {
    return tr(
      'wifisched.apClock',
      'This access point’s clock is {min} min off, so its schedule runs at the wrong time. Check its time sync (NTP).',
      {
        min: Math.round(Math.abs(tAp - tGw) / 60)
      }
    );
  }
  return '';
}
