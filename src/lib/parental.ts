// Parental controls: per-device internet access, supporting overnight schedules (e.g. 22:00 -> 07:00).
import { call, uciSet, uciAdd, uciDelete, firewallApply } from './ubus';

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function toArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

export type ParentalMode = 'off' | 'paused' | 'scheduled';
export interface ParentalRule {
  id: string;
  ids: string[];       // primary + optional overnight split rule id
  mac: string;
  mode: ParentalMode;
  days: string[];
  from: string;
  to: string;
}

export async function loadParental(): Promise<Record<string, ParentalRule>> {
  const r = await call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  const map: Record<string, ParentalRule> = {};
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] !== 'rule') continue;
    const name = String(s.name ?? '');
    if (!name.startsWith('Parental')) continue;
    const mac = String(s.src_mac ?? '').toUpperCase();
    if (!mac) continue;
    const scheduled = !!(s.start_time || s.stop_time || s.weekdays);
    const existing = map[mac];
    if (existing) {
      existing.ids.push(id);
      if (name.endsWith('(part 2)') && s.stop_time) existing.to = String(s.stop_time);
      continue;
    }
    map[mac] = {
      id,
      ids: [id],
      mac,
      mode: s.enabled === '0' ? 'off' : scheduled ? 'scheduled' : 'paused',
      days: toArr(s.weekdays),
      from: String(s.start_time ?? '20:00'),
      to: String(s.stop_time ?? '22:00')
    };
  }
  return map;
}

async function clearRuleIds(ids: string[]) {
  for (const id of ids) await uciDelete('firewall', id).catch(() => {});
}

export async function pauseDevice(mac: string, name: string, existingIds: string[] = []): Promise<void> {
  await clearRuleIds(existingIds);
  await uciAdd('firewall', 'rule', undefined, {
    name: `Parental: ${name}`, src: 'lan', dest: 'wan', src_mac: mac, proto: 'all', target: 'REJECT', enabled: '1'
  });
  await firewallApply();
}

export async function scheduleDevice(
  mac: string, name: string, days: string[], from: string, to: string, existingIds: string[] = []
): Promise<void> {
  await clearRuleIds(existingIds);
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
  await clearRuleIds(arr);
  await firewallApply();
}
