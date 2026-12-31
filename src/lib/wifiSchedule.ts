// Wi-Fi schedule per SSID (U-TD5B, TO_DO item 5, option B).
// Stored in /etc/config/flux (`config wifisched`) and run by `# flux-wifisched` cron calling
// /usr/libexec/flux/wifi-sched.uc (zero arguments from UI). Skips sta/mesh backhaul automatically.
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getUciConfig, noUciIfMissing, type UciSection } from './schemas';
import { editCrontab, replaceMarkedCronLines } from './services';
import { assessWirelessRisk } from './mgmtGuard';
import { DAYS, dayShortLabel, type DayKey } from './people';

export const WIFISCHED_CRON_PATH = '/etc/crontabs/root';
export const WIFISCHED_CRON_MARK = '# flux-wifisched';
export const WIFISCHED_CRON_LINE = `* * * * * /usr/libexec/flux/wifi-sched.uc ${WIFISCHED_CRON_MARK}`;

export interface WifiSchedule {
  id: string;
  ssid: string;
  enabled: boolean;
  days: DayKey[];
  offFrom: string;
  offTo: string;
  /** Gateway schedule: also run it on Adopted access points that have this SSID (default on). */
  mirror: boolean;
  /** On an access point: 'gateway' = a read-only copy of a Gateway schedule (U-SCHED-AP). */
  origin: 'local' | 'gateway';
}

/** Fields a save writes (the rest is derived). */
export type ScheduleTimes = Pick<WifiSchedule, 'enabled' | 'days' | 'offFrom' | 'offTo'> & { mirror?: boolean };

/** Editor result (WifiScheduleEditor): one schedule per chosen SSID (`id` only when editing one). */
export interface ScheduleDraft {
  id: string;
  ssids: string[];
  enabled: boolean;
  days: DayKey[];
  offFrom: string;
  offTo: string;
  mirror: boolean;
}

export const WEEKDAYS: readonly DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri'];
export const WEEKENDS: readonly DayKey[] = ['sat', 'sun'];

/** "Every day" / "Weekdays" / "Weekends" or the translated short day list. */
export function formatScheduleDays(list: readonly DayKey[]): string {
  if (list.length === 7) return tr('wifisched.everyDay', 'Every day');
  if (list.length === 5 && WEEKDAYS.every((d) => list.includes(d))) return tr('wifisched.weekdays', 'Weekdays');
  if (list.length === 2 && WEEKENDS.every((d) => list.includes(d))) return tr('wifisched.weekends', 'Weekends');
  return list.map(dayShortLabel).join(', ');
}

/**
 * Multi-select of SSIDs kept in step with the "Schedule all SSIDs" toggle: picking every network turns
 * the toggle on, dropping one turns it off. Order follows `all`; never returns an empty selection
 * from a toggle-off (falls back to the first network) so the form stays valid.
 */
export function toggleSsid(selected: readonly string[], ssid: string, all: readonly string[]): string[] {
  const set = new Set(selected);
  if (set.has(ssid)) set.delete(ssid);
  else set.add(ssid);
  return all.filter((x) => set.has(x));
}
export function selectAllSsids(on: boolean, all: readonly string[], previous: readonly string[]): string[] {
  if (on) return [...all];
  const kept = previous.filter((x) => all.includes(x));
  return kept.length && kept.length < all.length ? kept : all.slice(0, 1);
}
export const coversAll = (selected: readonly string[], all: readonly string[]): boolean =>
  all.length > 0 && all.every((x) => selected.includes(x));

/**
 * SSIDs the schedule can target: access points only (client/mesh links are never scheduled), one
 * entry per SSID. An SSID on several bands counts as LAN if any copy is (the worst case for the guard).
 */
export function scheduleNetworks(
  ssids: readonly { ssid: string; mode: string; network: string }[]
): { ssid: string; network: string }[] {
  const out: { ssid: string; network: string }[] = [];
  for (const s of ssids) {
    if (!s.ssid || (s.mode && s.mode !== 'ap')) continue;
    const hit = out.find((o) => o.ssid === s.ssid);
    if (!hit) out.push({ ssid: s.ssid, network: s.network });
    else if (s.network === 'lan') hit.network = 'lan';
  }
  return out;
}

const TIME_HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const PREV_DAY: Record<DayKey, DayKey> = {
  mon: 'sun',
  tue: 'mon',
  wed: 'tue',
  thu: 'wed',
  fri: 'thu',
  sat: 'fri',
  sun: 'sat'
};
const JS_WDAY: readonly DayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

function toArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (v == null) return [];
  const s = String(v).trim();
  return s ? s.split(/[\s,]+/) : [];
}

function toMins(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function scheduleSectionId(ssid: string): string {
  const slug = ssid
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return `wifisched_${slug || 'ssid'}`;
}

/**
 * Section for a new schedule of `ssid`: a name that no other section uses ("Home 5G" and "Home-5G" share a slug, so the
 * second gets a numeric suffix). A network can have several schedules (an hour at noon and the night), so one that
 * exists is only reused for the very same days and hours (HW-98).
 */
export function sectionIdFor(
  ssid: string,
  fluxVals: Record<string, UciSection>,
  t: Pick<ScheduleTimes, 'days' | 'offFrom' | 'offTo'>
): { id: string; exists: boolean } {
  const want = ssid.trim();
  // A copy of a Gateway schedule is never reused for a local one (the next sync would replace it).
  const hit = Object.entries(fluxVals).find(
    ([, v]) =>
      v?.['.type'] === 'wifisched' &&
      text(v.origin) !== 'gateway' &&
      text(v.ssid).trim() === want &&
      text(v.off_from).trim() === t.offFrom &&
      text(v.off_to).trim() === t.offTo &&
      DAYS.every((d) => toArray(v.days).includes(d) === t.days.includes(d))
  );
  if (hit) return { id: hit[0], exists: true };
  const base = scheduleSectionId(want);
  let id = base;
  for (let n = 2; fluxVals[id]; n++) id = `${base}_${n}`;
  return { id, exists: false };
}

/** UTF-8 byte length (SSIDs are limited to 32 bytes, not characters). */
const utf8Len = (s: string): number => new TextEncoder().encode(s).length;

/**
 * Management-path guard (TO_DO 5): turning a LAN SSID off on a schedule can cut off an admin who
 * manages the router over that Wi-Fi. The browser can't tell whether it is on Wi-Fi, so every
 * scheduled LAN SSID is a warning the user must confirm (the same rule as disabling it by hand).
 */
export function scheduleRisk(scheduled: string[], networks: { ssid: string; network: string }[]): string[] {
  const wanted = new Set(scheduled.map((x) => x.trim()));
  const report = assessWirelessRisk({
    bandLabel: '',
    radioDisabled: false,
    prevRadioDisabled: false,
    ssids: networks
      .filter((n) => wanted.has(n.ssid))
      .map((n) => ({ ssid: n.ssid, network: n.network, disabled: true, prevDisabled: false }))
  });
  return [...new Set(report.warnings)];
}

export function validateWifiSchedule(s: {
  ssid: string;
  enabled: boolean;
  days: DayKey[];
  offFrom: string;
  offTo: string;
}): string | null {
  if (!s.ssid.trim()) return tr('wifisched.ssidRequired', 'Choose a Wi-Fi network (SSID).');
  if (utf8Len(s.ssid.trim()) > 32) return tr('wifisched.ssidTooLong', 'SSID must be 32 characters or fewer.');
  if (!s.enabled) return null;
  if (!s.days.length || s.days.some((d) => !DAYS.includes(d))) return tr('wifisched.pickDay', 'Select at least one day.');
  if (!TIME_HHMM.test(s.offFrom) || !TIME_HHMM.test(s.offTo)) {
    return tr('wifisched.badTime', 'Times must use 24-hour HH:MM format.');
  }
  if (s.offFrom === s.offTo) {
    return tr('wifisched.sameTime', 'Turn-off and turn-on times cannot be identical.');
  }
  return null;
}

/**
 * The router's wall clock as a Date whose UTC fields are the router's local time (from
 * people.readRouterClock: true epoch + the router's UTC offset). The runner on the router compares the
 * schedule with ITS local time, so "Off now" must too, not the browser's (HIL W6: IST laptop, UTC router).
 */
export function routerWallClock(clock: { nowSec: number; offsetSec: number }, elapsedMs = 0): Date {
  return new Date((clock.nowSec + clock.offsetSec) * 1000 + elapsedMs);
}

/**
 * True when the router wall clock `wall` (see routerWallClock: read through its UTC fields) falls inside
 * the quiet (Wi-Fi off) window; handles overnight windows cleanly.
 */
export function isInQuietWindow(
  sched: Pick<WifiSchedule, 'enabled' | 'days' | 'offFrom' | 'offTo'>,
  wall: Date
): boolean {
  if (!sched.enabled || !sched.days.length) return false;
  if (!TIME_HHMM.test(sched.offFrom) || !TIME_HHMM.test(sched.offTo)) return false;
  const fromM = toMins(sched.offFrom);
  const toM = toMins(sched.offTo);
  if (fromM === toM) return false;
  const day = JS_WDAY[wall.getUTCDay()]!;
  const curM = wall.getUTCHours() * 60 + wall.getUTCMinutes();
  if (fromM < toM) return sched.days.includes(day) && curM >= fromM && curM < toM;
  return (sched.days.includes(day) && curM >= fromM) || (sched.days.includes(PREV_DAY[day]) && curM < toM);
}

/** Pure cron delta: adds or removes exactly the `# flux-wifisched` line, preserving all other lines. */
export function updateWifiSchedCron(existing: string, active: boolean): string {
  return replaceMarkedCronLines(existing, [WIFISCHED_CRON_MARK], active ? [WIFISCHED_CRON_LINE] : []);
}

export function parseWifiSchedules(fluxVals: Record<string, UciSection>): WifiSchedule[] {
  const out: WifiSchedule[] = [];
  for (const [id, s] of Object.entries(fluxVals)) {
    if (s?.['.type'] !== 'wifisched') continue;
    const ssid = text(s.ssid).trim();
    if (!ssid) continue;
    const rawDays = toArray(s.days)
      .map((d) => d.trim().toLowerCase())
      .filter((d): d is DayKey => (DAYS as readonly string[]).includes(d));
    out.push({
      id,
      ssid,
      enabled: text(s.enabled) !== '0',
      days: DAYS.filter((d) => rawDays.includes(d)),
      offFrom: text(s.off_from).trim() || '23:00',
      offTo: text(s.off_to).trim() || '06:30',
      mirror: text(s.mirror) !== '0',
      origin: text(s.origin) === 'gateway' ? 'gateway' : 'local'
    });
  }
  return out.sort((a, b) => a.ssid.localeCompare(b.ssid));
}

export async function loadWifiSchedules(client: UbusClient = defaultUbusClient): Promise<WifiSchedule[]> {
  return parseWifiSchedules(await getUciConfig('flux', client).catch(noUciIfMissing));
}

/**
 * Make sure the helper runs every minute while any schedule is enabled. The line is only ever added
 * here: the helper removes it itself once nothing is enabled and every SSID it turned off is back on,
 * so deleting or pausing a schedule in the middle of a quiet window still brings the Wi-Fi back.
 * Goes through `editCrontab` (C-72): a failed crontab read aborts instead of wiping other jobs.
 */
export async function ensureWifiSchedCron(schedules: WifiSchedule[], client: UbusClient): Promise<void> {
  if (!schedules.some((x) => x.enabled)) return;
  await editCrontab((c) => (c.includes(WIFISCHED_CRON_MARK) ? c : updateWifiSchedCron(c, true)), client);
}

export function sectionValues(ssid: string, t: ScheduleTimes): Record<string, string | string[]> {
  return {
    ssid,
    enabled: t.enabled ? '1' : '0',
    days: DAYS.filter((d) => t.days.includes(d)),
    off_from: t.offFrom,
    off_to: t.offTo,
    mirror: t.mirror === false ? '0' : '1'
  };
}

export async function saveWifiSchedule(
  sched: ScheduleTimes & { ssid: string; id?: string },
  client: UbusClient = defaultUbusClient
): Promise<string> {
  const err = validateWifiSchedule(sched);
  if (err) throw new Error(err);
  const ssid = sched.ssid.trim();
  const fluxVals = await getUciConfig('flux', client).catch(noUciIfMissing);
  const cur = sched.id ? fluxVals[sched.id] : undefined;
  if (cur && text(cur.origin) === 'gateway') {
    throw new Error(tr('wifisched.fromGateway', 'This schedule comes from the Gateway. Change it there.'));
  }
  const own = sched.id && cur?.['.type'] === 'wifisched' ? { id: sched.id, exists: true } : null;
  const { id, exists } = own ?? sectionIdFor(ssid, fluxVals, sched);
  const values = sectionValues(ssid, sched);
  if (exists) await client.uciSet('flux', id, values);
  else await client.uciAdd('flux', 'wifisched', id, values);
  await client.uciApply();
  await ensureWifiSchedCron(await loadWifiSchedules(client), client);
  return id;
}

export async function saveWifiSchedulesForAll(
  ssids: string[],
  template: ScheduleTimes,
  client: UbusClient = defaultUbusClient
): Promise<string[]> {
  const unique = [...new Set(ssids.map((s) => s.trim()).filter(Boolean))];
  if (!unique.length) throw new Error(tr('wifisched.ssidRequired', 'Choose a Wi-Fi network (SSID).'));
  for (const ssid of unique) {
    const err = validateWifiSchedule({ ...template, ssid });
    if (err) throw new Error(err);
  }
  const fluxVals = { ...(await getUciConfig('flux', client).catch(noUciIfMissing)) };
  const ids: string[] = [];
  for (const ssid of unique) {
    const { id, exists } = sectionIdFor(ssid, fluxVals, template);
    const values = sectionValues(ssid, template);
    if (exists) await client.uciSet('flux', id, values);
    else await client.uciAdd('flux', 'wifisched', id, values);
    fluxVals[id] = { '.type': 'wifisched', '.name': id, ...values } as unknown as UciSection;
    ids.push(id);
  }
  await client.uciApply();
  await ensureWifiSchedCron(await loadWifiSchedules(client), client);
  return ids;
}

type NamedNetwork = { ifaceId: string; ssid: string };

/** Networks that got another name: old name → new name. A name that another network still has did not move. */
export function renamedNetworks(before: readonly NamedNetwork[], after: readonly NamedNetwork[]): Map<string, string> {
  const left = new Set(after.map((s) => s.ssid));
  const moved = new Map<string, string>();
  for (const s of before) {
    const now = after.find((x) => x.ifaceId === s.ifaceId)?.ssid;
    if (s.ssid && now && now !== s.ssid && !left.has(s.ssid) && !moved.has(s.ssid)) moved.set(s.ssid, now);
  }
  return moved;
}

/** A schedule belongs to the network, not to its name: after a rename it goes on (HW-99). Returns how many moved. */
export async function moveSchedules(
  renamed: ReadonlyMap<string, string>,
  client: UbusClient = defaultUbusClient
): Promise<number> {
  if (!renamed.size) return 0;
  const hits = (await loadWifiSchedules(client)).filter((s) => s.origin === 'local' && renamed.has(s.ssid));
  for (const s of hits) await client.uciSet('flux', s.id, { ssid: renamed.get(s.ssid)! });
  if (hits.length) await client.uciApply();
  return hits.length;
}

export async function deleteWifiSchedule(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const fluxVals = await getUciConfig('flux', client).catch(noUciIfMissing);
  if (fluxVals[id]?.['.type'] !== 'wifisched') return;
  if (text(fluxVals[id]?.origin) === 'gateway') {
    throw new Error(tr('wifisched.fromGateway', 'This schedule comes from the Gateway. Change it there.'));
  }
  await client.uciDelete('flux', id);
  await client.uciApply();
  // Cron line stays until the helper has brought any SSID it turned off back on (see ensureCron).
}
