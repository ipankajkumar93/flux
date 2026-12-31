// Parental controls: independent immediate Pause/Resume and timed Schedule rules
// (supporting overnight schedules, e.g. 21:00 -> 07:00) in /etc/config/firewall of the router that
// forwards the device's traffic (see lib/controlPlacement.ts for which router that is).
import { applyDeviceCut, updateScheduleWatch } from './bandwidth';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getUciConfig } from './schemas';
import { tr } from './i18n';
import { isClockTime } from './validate';
import { internetRule, loadUpstreamZone } from './controlPlacement';

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function toArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

export type ParentalMode = 'off' | 'paused' | 'scheduled';
export interface ParentalRule {
  id: string;
  ids: string[];         // all firewall rule IDs (pause + schedule)
  pauseIds: string[];    // immediate pause firewall rule IDs
  scheduleIds: string[]; // scheduled firewall rule IDs (primary + optional overnight part 2)
  mac: string;
  paused: boolean;
  scheduled: boolean;
  /** Compatibility summary mode (`paused` takes precedence when both are active). */
  mode: ParentalMode;
  days: string[];
  from: string;
  to: string;
}

export async function loadParental(client: UbusClient = defaultUbusClient): Promise<Record<string, ParentalRule>> {
  const values = await getUciConfig('firewall', client);
  const map: Record<string, ParentalRule> = {};
  const sawPart2 = new Set<string>();

  for (const [id, s] of Object.entries(values)) {
    if (s?.['.type'] !== 'rule') continue;
    const name = String(s.name ?? '');
    if (!name.startsWith('Parental')) continue;
    const mac = String(s.src_mac ?? '').toUpperCase();
    if (!mac) continue;

    const isScheduledRule = !!(s.start_time || s.stop_time || s.weekdays);
    const enabled = s.enabled !== '0';

    const entry = (map[mac] ??= {
      id,
      ids: [],
      pauseIds: [],
      scheduleIds: [],
      mac,
      paused: false,
      scheduled: false,
      mode: 'off',
      days: [],
      from: '21:00',
      to: '07:00'
    });

    entry.ids.push(id);
    if (isScheduledRule) {
      entry.scheduleIds.push(id);
      if (enabled) entry.scheduled = true;
      if (name.endsWith('(part 2)')) {
        sawPart2.add(mac);
        if (s.stop_time) entry.to = String(s.stop_time);
      } else {
        entry.days = toArr(s.weekdays);
        if (s.start_time) entry.from = String(s.start_time);
        if (s.stop_time && !sawPart2.has(mac)) entry.to = String(s.stop_time);
      }
    } else {
      entry.pauseIds.push(id);
      if (enabled) entry.paused = true;
    }

    entry.mode = entry.paused ? 'paused' : entry.scheduled ? 'scheduled' : 'off';
  }
  return map;
}

async function clearRuleIds(ids: string[], client: UbusClient) {
  // Delete only rules that still exist (someone may have removed one already) and let any real
  // failure stop the change: swallowing it used to add the new rules next to the old ones (C-67).
  const present = await getUciConfig('firewall', client);
  for (const id of ids) if (id in present) await client.uciDelete('firewall', id);
}

export async function pauseDevice(
  mac: string, name: string, existingPauseIds: string[] = [], client: UbusClient = defaultUbusClient
): Promise<void> {
  const dest = await loadUpstreamZone(client);
  await clearRuleIds(existingPauseIds, client);
  await client.uciAdd('firewall', 'rule', undefined, internetRule(`Parental Pause: ${name}`, mac, dest));
  await applyDeviceCut(client);
}

/**
 * Why these blocked hours cannot be saved, or ''. fw4 skips a rule with a time or day it cannot read, so the device would
 * have internet all the time; without a time the rule blocks around the clock (both tried on 25.12.7).
 */
export function scheduleProblem(days: string[], from: string, to: string): string {
  if (!days.length || days.some((d) => !WEEKDAYS.includes(d))) return tr('parentalSchedule.selectAtLeastOneDay', 'Select at least one day.');
  if (!isClockTime(from) || !isClockTime(to) || from === to) return tr('deviceDrawer.startAndEndMustDiffer', 'The start and end times must be set and different.');
  return '';
}

export async function scheduleDevice(
  mac: string, name: string, days: string[], from: string, to: string,
  existingScheduleIds: string[] = [], client: UbusClient = defaultUbusClient
): Promise<void> {
  const bad = scheduleProblem(days, from, to); // before the old rules are taken away
  if (bad) throw new Error(bad);
  const dest = await loadUpstreamZone(client);
  await clearRuleIds(existingScheduleIds, client);
  const limited = days.length > 0 && days.length < 7;
  const nextDay = (d: string) => WEEKDAYS[(WEEKDAYS.indexOf(d) + 1) % WEEKDAYS.length] ?? d;
  const wkOf = (list: string[]) => (limited ? { weekdays: list.join(' ') } : {});
  // An overnight window (e.g. 22:00 -> 07:00) is two rules: 22:00-23:59:59 on the chosen days and
  // 00:00-07:00 on the FOLLOWING days (C-61: Mon-Fri evenings end on Tue-Sat mornings).
  const windows = from > to
    ? [
        { label: `Parental: ${name}`, start: from, stop: '23:59:59', wk: wkOf(days) },
        { label: `Parental: ${name} (part 2)`, start: '00:00:00', stop: to, wk: wkOf(days.map(nextDay)) }
      ]
    : [{ label: `Parental: ${name}`, start: from, stop: to, wk: wkOf(days) }];
  for (const w of windows) {
    await client.uciAdd('firewall', 'rule', undefined, {
      ...internetRule(w.label, mac, dest), start_time: w.start, stop_time: w.stop, ...w.wk
    });
  }
  await applyDeviceCut(client);
  await updateScheduleWatch(client);
}

export async function clearDevice(ids: string[] | string, client: UbusClient = defaultUbusClient): Promise<void> {
  const arr = Array.isArray(ids) ? ids : [ids];
  if (!arr.length) return;
  await clearRuleIds(arr, client);
  await applyDeviceCut(client);
  await updateScheduleWatch(client);
}
