// Parental controls: independent immediate Pause/Resume and timed Schedule rules
// (supporting overnight schedules, e.g. 21:00 -> 07:00) in /etc/config/firewall.
import { call, uciAdd, uciDelete, firewallApply } from './ubus';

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

export async function loadParental(): Promise<Record<string, ParentalRule>> {
  const r = await call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  const map: Record<string, ParentalRule> = {};
  const sawPart2 = new Set<string>();

  for (const [id, s] of Object.entries<any>(values)) {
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

async function clearRuleIds(ids: string[]) {
  for (const id of ids) await uciDelete('firewall', id).catch(() => {});
}

export async function pauseDevice(mac: string, name: string, existingPauseIds: string[] = []): Promise<void> {
  await clearRuleIds(existingPauseIds);
  await uciAdd('firewall', 'rule', undefined, {
    name: `Parental Pause: ${name}`, src: 'lan', dest: 'wan', src_mac: mac, proto: 'all', target: 'REJECT', enabled: '1'
  });
  await firewallApply();
}

export async function scheduleDevice(
  mac: string, name: string, days: string[], from: string, to: string, existingScheduleIds: string[] = []
): Promise<void> {
  await clearRuleIds(existingScheduleIds);
  const overnight = from > to;
  const wk = days.length && days.length < 7 ? days.join(' ') : undefined;

  if (!overnight) {
    const values: Record<string, unknown> = {
      name: `Parental: ${name}`, src: 'lan', dest: 'wan', src_mac: mac, proto: 'all', target: 'REJECT', enabled: '1',
      start_time: from, stop_time: to
    };
    if (wk) values.weekdays = wk;
    await uciAdd('firewall', 'rule', undefined, values);
  } else {
    // Overnight window (e.g. 22:00 -> 07:00) splits cleanly into 22:00-23:59 and 00:00-07:00.
    const r1: Record<string, unknown> = {
      name: `Parental: ${name}`, src: 'lan', dest: 'wan', src_mac: mac, proto: 'all', target: 'REJECT', enabled: '1',
      start_time: from, stop_time: '23:59:59'
    };
    const r2: Record<string, unknown> = {
      name: `Parental: ${name} (part 2)`, src: 'lan', dest: 'wan', src_mac: mac, proto: 'all', target: 'REJECT', enabled: '1',
      start_time: '00:00:00', stop_time: to
    };
    if (wk) { r1.weekdays = wk; r2.weekdays = wk; }
    await uciAdd('firewall', 'rule', undefined, r1);
    await uciAdd('firewall', 'rule', undefined, r2);
  }
  await firewallApply();
}

export async function clearDevice(ids: string[] | string): Promise<void> {
  const arr = Array.isArray(ids) ? ids : [ids];
  if (!arr.length) return;
  await clearRuleIds(arr);
  await firewallApply();
}
