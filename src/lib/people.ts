// People: group devices by person, timed/indefinite pause, and bedtime schedules (U-TD10, TO_DO item 10).
// Stored in /etc/config/flux (`person`, `pause`, `bedtime` sections) and enforced by
// /usr/libexec/flux/fw-rules.uc in `table inet flux` (forward hook, priority filter - 1).
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getUciConfig, noUciIfMissing, type UciSection } from './schemas';
import { ensureFirewallIncludeAndReload } from './bandwidth';
import { isMac } from './validate';
import { editCrontab, readCrontab, replaceMarkedCronLines } from './services';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type DayKey = (typeof DAYS)[number];

/** Short weekday label for day chips (Mon…Sun), translated. */
export function dayShortLabel(d: DayKey): string {
  switch (d) {
    case 'mon':
      return tr('common.dayMon', 'Mon');
    case 'tue':
      return tr('common.dayTue', 'Tue');
    case 'wed':
      return tr('common.dayWed', 'Wed');
    case 'thu':
      return tr('common.dayThu', 'Thu');
    case 'fri':
      return tr('common.dayFri', 'Fri');
    case 'sat':
      return tr('common.daySat', 'Sat');
    default:
      return tr('common.daySun', 'Sun');
  }
}
export type PauseMode = '1h' | 'morning' | 'forever';

export interface Person {
  id: string;
  name: string;
  macs: string[];
}

export interface PauseRule {
  id: string;
  personId: string;
  /** Epoch seconds when pause expires automatically; 0 = until resumed. */
  until: number;
}

export interface BedtimeRule {
  id: string;
  personId: string;
  enabled: boolean;
  days: DayKey[];
  from: string;
  to: string;
}

export interface PeopleState {
  people: Person[];
  pauses: Record<string, PauseRule>;
  bedtimes: Record<string, BedtimeRule>;
  flowOffloadingHw: boolean;
  /** Software flow offloading: offloaded (already open) connections skip the forward hook. */
  flowOffloading: boolean;
}

const PERSON_ID = /^[a-zA-Z0-9_]{1,48}$/;
const TIME_HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

function toArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (v == null) return [];
  const s = String(v).trim();
  return s ? s.split(/[\s,]+/) : [];
}

export function personSectionId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return `p_${slug || 'person'}`;
}

export function validatePersonName(raw: string): string | null {
  const s = raw.trim();
  if (!s) return tr('people.nameRequired', 'Enter a name for this person.');
  if (s.length > 48) return tr('people.nameTooLong', 'Name must be 48 characters or fewer.');
  return null;
}

export function normalizeMacList(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const m = item.trim().toUpperCase();
    if (isMac(m) && !seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  }
  return out.sort();
}

export function validateBedtime(input: { enabled: boolean; days: DayKey[]; from: string; to: string }): string | null {
  if (!input.enabled) return null;
  if (!input.days.length) return tr('people.pickDay', 'Select at least one night for bedtime.');
  if (!TIME_HHMM.test(input.from) || !TIME_HHMM.test(input.to)) {
    return tr('people.badTime', 'Times must use 24-hour HH:MM format.');
  }
  if (input.from === input.to) {
    return tr('people.sameTime', 'Bedtime start and end cannot be the same time.');
  }
  return null;
}

/** A person's bedtime as edited in the form. */
export type BedtimeDraft = Pick<BedtimeRule, 'enabled' | 'days' | 'from' | 'to'>;

/** The bedtime form of every person: the saved one, or school nights 21:00-07:00 switched off. */
export function bedtimeDrafts(st: PeopleState): Record<string, BedtimeDraft> {
  const out: Record<string, BedtimeDraft> = {};
  for (const p of st.people) {
    const b = st.bedtimes[p.id];
    out[p.id] = {
      enabled: b?.enabled ?? false,
      days: b?.days.length ? [...b.days] : ['mon', 'tue', 'wed', 'thu', 'fri'],
      from: b?.from ?? '21:00',
      to: b?.to ?? '07:00'
    };
  }
  return out;
}

/** The days with one switched on or off, always in week order. */
export const toggledDays = (days: DayKey[], day: DayKey): DayKey[] =>
  days.includes(day) ? days.filter((x) => x !== day) : DAYS.filter((x) => x === day || days.includes(x));

/** Earliest believable router clock (2024-01-01): below it the router has not synced time yet. */
export const CLOCK_SANE_SEC = 1704067200;

const browserOffsetSec = (nowSec: number) => -new Date(nowSec * 1000).getTimezoneOffset() * 60;

/**
 * Next 07:00 in the router's time zone for "until morning", +3600 s for "1h", 0 for "until resumed".
 * `offsetSec` is the router's UTC offset (the browser's when unknown).
 */
export function computePauseUntil(
  mode: PauseMode,
  nowSec = Math.floor(Date.now() / 1000),
  offsetSec = browserOffsetSec(nowSec)
): number {
  if (mode === 'forever') return 0;
  if (mode === '1h') return nowSec + 3600;
  const local = nowSec + offsetSec;
  let target = Math.floor(local / 86400) * 86400 + 7 * 3600;
  if (target <= local) target += 86400;
  return target - offsetSec;
}

/**
 * The router's clock and UTC offset: luci getUnixtime (true epoch) and procd's system info
 * `localtime` (epoch + offset, rounded to 15 min to absorb the gap between the two calls).
 * Falls back to the browser when the router has not synced its clock or LuCI's rpc is missing.
 */
export async function readRouterClock(
  client: UbusClient = defaultUbusClient
): Promise<{ nowSec: number; offsetSec: number; fromRouter: boolean }> {
  const browserNow = Math.floor(Date.now() / 1000);
  const [u, info] = await Promise.all([
    client.call<{ result?: number }>('luci', 'getUnixtime', {}, { retries: 0 }).catch(() => null),
    client.call<{ localtime?: number }>('system', 'info', {}, { retries: 0 }).catch(() => null)
  ]);
  const now = typeof u?.result === 'number' ? u.result : NaN;
  if (!Number.isFinite(now) || now < CLOCK_SANE_SEC) {
    return { nowSec: browserNow, offsetSec: browserOffsetSec(browserNow), fromRouter: false };
  }
  const local = info?.localtime;
  const offsetSec = typeof local === 'number' ? Math.round((local - now) / 900) * 900 : browserOffsetSec(now);
  return { nowSec: now, offsetSec, fromRouter: true };
}

/** Pause sections whose end has passed (judged only with a believable clock). */
function expiredPauses(fluxVals: Record<string, UciSection>, nowSec: number): string[] {
  if (nowSec < CLOCK_SANE_SEC) return [];
  return Object.entries(fluxVals)
    .filter(([, s]) => {
      if (s['.type'] !== 'pause') return false;
      const u = Number(text(s.until));
      return Number.isFinite(u) && u > 0 && u <= nowSec;
    })
    .map(([id]) => id);
}

export function isPauseActive(rule: PauseRule | undefined, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!rule) return false;
  return rule.until === 0 || rule.until > nowSec;
}

export function parsePeopleState(
  fluxVals: Record<string, UciSection>,
  fwVals: Record<string, UciSection>
): PeopleState {
  const people: Person[] = [];
  const pauses: Record<string, PauseRule> = {};
  const bedtimes: Record<string, BedtimeRule> = {};

  for (const [id, s] of Object.entries(fluxVals)) {
    if (s?.['.type'] === 'person' && PERSON_ID.test(id)) {
      const macs = normalizeMacList(toArray(s.mac));
      people.push({ id, name: text(s.name).trim() || id, macs });
    }
  }
  people.sort((a, b) => a.name.localeCompare(b.name));
  const known = new Set(people.map((p) => p.id));

  for (const [id, s] of Object.entries(fluxVals)) {
    if (s?.['.type'] === 'pause') {
      const pid = text(s.person).trim();
      if (!known.has(pid)) continue;
      const raw = text(s.until).trim();
      const until = /^\d{1,12}$/.test(raw) ? Number(raw) : 0;
      pauses[pid] = { id, personId: pid, until };
    } else if (s?.['.type'] === 'bedtime') {
      const pid = text(s.person).trim();
      if (!known.has(pid)) continue;
      const days = toArray(s.days)
        .map((d) => d.trim().toLowerCase())
        .filter((d): d is DayKey => (DAYS as readonly string[]).includes(d));
      bedtimes[pid] = {
        id,
        personId: pid,
        enabled: text(s.enabled) !== '0',
        days: DAYS.filter((d) => days.includes(d)),
        from: text(s.from).trim() || '21:00',
        to: text(s.to).trim() || '07:00'
      };
    }
  }

  let flowOffloadingHw = false;
  let flowOffloading = false;
  for (const s of Object.values(fwVals)) {
    if (s?.['.type'] !== 'defaults') continue;
    if (text(s.flow_offloading_hw) === '1') flowOffloadingHw = true;
    if (text(s.flow_offloading) === '1') flowOffloading = true;
  }

  return { people, pauses, bedtimes, flowOffloadingHw, flowOffloading };
}

export async function loadPeopleState(client: UbusClient = defaultUbusClient): Promise<PeopleState> {
  const [fluxVals, fwVals] = await Promise.all([
    getUciConfig('flux', client).catch(noUciIfMissing),
    getUciConfig('firewall', client).catch(noUciIfMissing)
  ]);
  return parsePeopleState(fluxVals, fwVals);
}

export async function savePerson(
  opts: { id?: string; name: string; macs: string[] },
  client: UbusClient = defaultUbusClient
): Promise<string> {
  const nameErr = validatePersonName(opts.name);
  if (nameErr) throw new Error(nameErr);
  const macs = normalizeMacList(opts.macs);
  if (!macs.length) throw new Error(tr('people.needDevice', 'Select at least one device for this person.'));

  const [fluxVals, fwVals] = await Promise.all([
    getUciConfig('flux', client).catch(noUciIfMissing),
    getUciConfig('firewall', client).catch(noUciIfMissing)
  ]);
  if (opts.id && (!PERSON_ID.test(opts.id) || fluxVals[opts.id]?.['.type'] !== 'person')) {
    throw new Error(tr('people.badId', 'Unknown person.'));
  }
  const wanted = opts.name.trim().toLowerCase();
  const clash = Object.entries(fluxVals).some(
    ([sid, s]) => s['.type'] === 'person' && sid !== opts.id && text(s.name).trim().toLowerCase() === wanted
  );
  if (clash) throw new Error(tr('people.nameTaken', 'Another person already has this name.'));
  let id = opts.id ?? '';
  if (!id) {
    const base = personSectionId(opts.name);
    id = base;
    let n = 2;
    while (fluxVals[id]) id = `${base}_${n++}`;
  }
  const values = { name: opts.name.trim(), mac: macs };
  if (fluxVals[id]) await client.uciSet('flux', id, values);
  else await client.uciAdd('flux', 'person', id, values);
  await ensureFirewallIncludeAndReload(fwVals, client);
  return id;
}

// ---- DST / timezone watcher ----------------------------------------------------------------------
export const TZWATCH_CRON_MARK = '# flux-tzwatch';
/** Every 5 min: a no-op unless the router's UTC offset changed since the bedtime rules were built. */
export const TZWATCH_CRON_LINE = `*/5 * * * * /usr/libexec/flux/tz-watch ${TZWATCH_CRON_MARK}`;

/** True when an enabled bedtime remains (ignoring `skipPerson`, whose sections are being removed). */
export function hasActiveBedtime(fluxVals: Record<string, UciSection>, skipPerson = '', extra = false): boolean {
  if (extra) return true;
  return Object.values(fluxVals).some(
    (s) => s['.type'] === 'bedtime' && text(s.enabled) !== '0' && text(s.person) !== skipPerson
  );
}

/**
 * Bedtime hours are compiled to UTC when the rules load, so the watcher runs only while a bedtime
 * exists. The crontab is rewritten (and cron restarted) only when the line has to appear or go.
 */
async function syncTzWatchCron(active: boolean, client: UbusClient): Promise<void> {
  const has = (await readCrontab(client)).includes(TZWATCH_CRON_MARK);
  if (has === active) return;
  try {
    await editCrontab((c) => replaceMarkedCronLines(c, [TZWATCH_CRON_MARK], active ? [TZWATCH_CRON_LINE] : []), client);
  } catch (e) {
    throw Object.assign(
      new Error(
        tr('people.tzWatchFailed', 'Bedtime saved, but the daylight-saving check could not be scheduled: {error}', {
          error: e instanceof Error ? e.message : String(e)
        })
      ),
      { cause: e }
    );
  }
}

export async function deletePerson(personId: string, client: UbusClient = defaultUbusClient): Promise<void> {
  if (!PERSON_ID.test(personId)) throw new Error(tr('people.badId', 'Unknown person.'));
  const [fluxVals, fwVals] = await Promise.all([
    getUciConfig('flux', client).catch(noUciIfMissing),
    getUciConfig('firewall', client).catch(noUciIfMissing)
  ]);
  if (fluxVals[personId]?.['.type'] !== 'person') throw new Error(tr('people.badId', 'Unknown person.'));
  for (const [id, s] of Object.entries(fluxVals)) {
    if ((s?.['.type'] === 'pause' || s?.['.type'] === 'bedtime') && text(s.person) === personId) {
      await client.uciDelete('flux', id);
    }
  }
  if (fluxVals[personId]) await client.uciDelete('flux', personId);
  await ensureFirewallIncludeAndReload(fwVals, client);
  await syncTzWatchCron(hasActiveBedtime(fluxVals, personId), client);
}

export async function pausePerson(
  personId: string,
  mode: PauseMode,
  client: UbusClient = defaultUbusClient,
  clock?: { nowSec: number; offsetSec: number }
): Promise<number> {
  if (!PERSON_ID.test(personId)) throw new Error(tr('people.badId', 'Unknown person.'));
  const { nowSec, offsetSec } = clock ?? (await readRouterClock(client));
  const [fluxVals, fwVals] = await Promise.all([
    getUciConfig('flux', client).catch(noUciIfMissing),
    getUciConfig('firewall', client).catch(noUciIfMissing)
  ]);
  if (fluxVals[personId]?.['.type'] !== 'person') throw new Error(tr('people.badId', 'Unknown person.'));
  const until = computePauseUntil(mode, nowSec, offsetSec);
  const pauseId = `pause_${personId}`;
  const values = { person: personId, until: String(until) };
  for (const id of expiredPauses(fluxVals, nowSec)) if (id !== pauseId) await client.uciDelete('flux', id);
  if (fluxVals[pauseId]) await client.uciSet('flux', pauseId, values);
  else await client.uciAdd('flux', 'pause', pauseId, values);
  await ensureFirewallIncludeAndReload(fwVals, client);
  return until;
}

export async function resumePerson(personId: string, client: UbusClient = defaultUbusClient): Promise<void> {
  if (!PERSON_ID.test(personId)) throw new Error(tr('people.badId', 'Unknown person.'));
  const [fluxVals, fwVals] = await Promise.all([
    getUciConfig('flux', client).catch(noUciIfMissing),
    getUciConfig('firewall', client).catch(noUciIfMissing)
  ]);
  if (fluxVals[personId]?.['.type'] !== 'person') throw new Error(tr('people.badId', 'Unknown person.'));
  const { nowSec } = await readRouterClock(client);
  const stale = new Set(expiredPauses(fluxVals, nowSec));
  for (const [id, s] of Object.entries(fluxVals)) {
    if (s['.type'] === 'pause' && text(s.person) === personId) stale.add(id);
  }
  for (const id of stale) await client.uciDelete('flux', id);
  if (stale.size) await ensureFirewallIncludeAndReload(fwVals, client);
}

export async function saveBedtime(
  personId: string,
  input: { enabled: boolean; days: DayKey[]; from: string; to: string },
  client: UbusClient = defaultUbusClient
): Promise<void> {
  if (!PERSON_ID.test(personId)) throw new Error(tr('people.badId', 'Unknown person.'));
  const err = validateBedtime(input);
  if (err) throw new Error(err);
  const [fluxVals, fwVals] = await Promise.all([
    getUciConfig('flux', client).catch(noUciIfMissing),
    getUciConfig('firewall', client).catch(noUciIfMissing)
  ]);
  if (fluxVals[personId]?.['.type'] !== 'person') throw new Error(tr('people.badId', 'Unknown person.'));
  const bedId = `bed_${personId}`;
  if (!input.enabled && !fluxVals[bedId]) return;
  const values = {
    person: personId,
    enabled: input.enabled ? '1' : '0',
    days: DAYS.filter((d) => input.days.includes(d)),
    from: input.from,
    to: input.to
  };
  if (fluxVals[bedId]) await client.uciSet('flux', bedId, values);
  else await client.uciAdd('flux', 'bedtime', bedId, values);
  await ensureFirewallIncludeAndReload(fwVals, client);
  await syncTzWatchCron(hasActiveBedtime(fluxVals, personId, input.enabled), client);
}
