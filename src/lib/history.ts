// Usage history. Two independent, optional sources, each degrading on its own:
//   - vnstat   -> internet (per-interface) totals over days/months
//   - nlbwmon  -> per-device (per-host) usage for the current period
// Both are read via file.exec (JSON output) and parsed here. Missing tool =>
// installed:false and the screen shows an "install X" card.
import { tr } from './i18n';
import { call, findExternalUciChanges, uciAdd, uciApply, uciDelete, uciRevert, uciSet } from './ubus';
import { getWan, getClients, type Client } from './net';
import { isIfname } from './validate';
import { execFile } from './exec';
import { InterfaceDump, RcList, callChecked, getUciConfig, type UciSection } from './schemas';
import { statExists } from './capabilities';

/** vnstat2's CLI. apk keeps a changed /etc/config/vnstat after `apk del`, so the config alone does not mean installed (HW-44). */
export const VNSTAT_BIN = '/usr/bin/vnstat';

export interface UsagePoint { label: string; rx: number; tx: number; }

export interface VnstatData {
  installed: boolean;
  dbEmpty?: boolean;
  iface: string;
  trackedInterfaces: string[];
  availableInterfaces: string[];
  today: { rx: number; tx: number };
  month: { rx: number; tx: number };
  days: UsagePoint[];   // most recent last
  weeks: UsagePoint[];  // Monday-based weeks built from the daily totals
  months: UsagePoint[];
  years: UsagePoint[];
}

/** vnstat state before anything is known (also the fallback when reading it fails). */
export const EMPTY_VNSTAT: VnstatData = {
  installed: false, dbEmpty: false, iface: '', trackedInterfaces: [], availableInterfaces: [],
  today: { rx: 0, tx: 0 }, month: { rx: 0, tx: 0 }, days: [], weeks: [], months: [], years: []
};

export interface DeviceUsage { name: string; ip: string; mac: string; rx: number; tx: number; }
export interface PerDeviceData { installed: boolean; rows: DeviceUsage[]; }

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
};

async function execRaw(command: string, params: string[]): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string }> {
  try {
    return await execFile(command, params); // shared rule: only exit code 0 is success
  } catch {
    return { ok: false, code: null, stdout: '', stderr: '' };
  }
}

async function exec(command: string, params: string[]): Promise<string | null> {
  const r = await execRaw(command, params);
  if (!r.ok) return null;
  return r.stdout.trim() ? r.stdout : null;
}

/** vnStat JSON (untrusted: fields unchecked beyond what the code tests). */
interface VnDate {
  year?: number;
  month?: number;
  day?: number;
}
type VnEntry = VnDate & { date?: VnDate | null; rx?: unknown; tx?: unknown };
interface VnIface {
  name?: string;
  traffic?: Record<string, unknown> | null;
}

function dayLabel(d: VnEntry | null | undefined): string {
  const dt = d?.date ?? d;
  if (dt && dt.month && dt.day) return `${String(dt.day).padStart(2, '0')}/${String(dt.month).padStart(2, '0')}`;
  return '';
}
function monthLabel(m: VnEntry | null | undefined): string {
  const dt = m?.date ?? m;
  const names = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (dt && dt.month) return names[dt.month] || String(dt.month);
  return '';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Weekly totals from vnstat's daily entries: each day is added to the week starting on its Monday
 * (labelled "Dec 8"). Pure; entries without a date are skipped. Most recent week last.
 */
export function weeklyUsage(dayEntries: VnEntry[]): UsagePoint[] {
  const weeks = new Map<number, UsagePoint>();
  for (const d of dayEntries) {
    const dt = d?.date;
    if (!dt?.year || !dt?.month || !dt?.day) continue;
    const day = new Date(Date.UTC(dt.year, dt.month - 1, dt.day));
    const monday = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000);
    const key = monday.getTime();
    const w = weeks.get(key) ?? { label: `${MONTHS[monday.getUTCMonth()]} ${monday.getUTCDate()}`, rx: 0, tx: 0 };
    w.rx += num(d.rx);
    w.tx += num(d.tx);
    weeks.set(key, w);
  }
  return [...weeks.entries()].sort((a, b) => a[0] - b[0]).map(([, w]) => w);
}

/** Yearly totals as vnstat reports them (`traffic.year`), most recent last. */
export function yearlyUsage(yearEntries: VnEntry[]): UsagePoint[] {
  return yearEntries
    .filter((y): y is VnEntry & { date: VnDate } => Boolean(y?.date?.year))
    .map((y) => ({ label: String(y.date.year), rx: num(y.rx), tx: num(y.tx) }));
}

function parseVnstatConfig(values: Record<string, UciSection> | null): { section: string | null; tracked: string[] } {
  if (!values) return { section: null, tracked: [] };
  const entries = Object.entries(values);
  const match = entries.find(([, s]) => s['.type'] === 'vnstat') ?? entries[0];
  if (!match) return { section: null, tracked: [] };
  const [section, secObj] = match;
  const raw = secObj.interface;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.trim().split(/\s+/) : [];
  const tracked = [...new Set(list.map((x) => String(x || '').trim()).filter((x) => isIfname(x) && x !== 'lo'))];
  return { section, tracked };
}

function collectAvailableInterfaces(dump: InterfaceDump | null, wanDev: string): string[] {
  const out: string[] = [];
  const pushIfValid = (name: unknown) => {
    const v = String(name || '').trim();
    if (v && v !== 'lo' && isIfname(v) && !out.includes(v)) out.push(v);
  };
  pushIfValid(wanDev);
  for (const iface of dump?.interface ?? []) {
    pushIfValid(iface.l3_device);
    pushIfValid(iface.device);
  }
  return out;
}

export async function loadVnstat(): Promise<VnstatData> {
  const empty: VnstatData = {
    installed: false,
    dbEmpty: false,
    iface: '',
    trackedInterfaces: [],
    availableInterfaces: [],
    today: { rx: 0, tx: 0 },
    month: { rx: 0, tx: 0 },
    days: [],
    weeks: [],
    months: [],
    years: []
  };

  const [hasBin, vnRes, rcRes, vnUci, netDump, wan] = await Promise.all([
    statExists([VNSTAT_BIN]).catch(() => false),
    execRaw('vnstat', ['--json']),
    callChecked(RcList, 'rc', 'list', { name: 'vnstat' }).catch(() => null),
    getUciConfig('vnstat').catch(() => null),
    callChecked(InterfaceDump, 'network.interface', 'dump').catch(() => null),
    getWan().catch(() => ({ device: '' }))
  ]);

  if (!hasBin) return empty;
  const wanDev = wan.device || '';
  const { tracked: trackedInterfaces } = parseVnstatConfig(vnUci);
  const availableInterfaces = collectAvailableInterfaces(netDump, wanDev);
  for (const t of trackedInterfaces) {
    if (!availableInterfaces.includes(t)) availableInterfaces.push(t);
  }

  const errText = `${vnRes.stderr}\n${vnRes.stdout}`;
  const hasEmptyDbMsg = vnRes.code !== null && /database is empty|no interfaces/i.test(errText);
  const hasRcService = Boolean(rcRes && 'vnstat' in rcRes);
  const hasUciConfig = Boolean(vnUci && Object.keys(vnUci).length > 0);

  if (!vnRes.ok || !vnRes.stdout.trim()) {
    if (hasEmptyDbMsg || hasRcService || hasUciConfig) {
      return { ...empty, installed: true, dbEmpty: true, trackedInterfaces, availableInterfaces };
    }
    return empty;
  }

  let json: { interfaces?: unknown } | null;
  try {
    json = JSON.parse(vnRes.stdout) as { interfaces?: unknown } | null;
  } catch {
    if (hasEmptyDbMsg || hasRcService || hasUciConfig) {
      return { ...empty, installed: true, dbEmpty: true, trackedInterfaces, availableInterfaces };
    }
    return empty;
  }

  const ifaces: (VnIface | null)[] = Array.isArray(json?.interfaces) ? json.interfaces : [];
  if (!ifaces.length) {
    return { ...empty, installed: true, dbEmpty: true, trackedInterfaces, availableInterfaces };
  }

  // Prefer the WAN device; fall back to tracked or first non-loopback interface.
  const pick =
    ifaces.find((i) => i?.name === wanDev) ||
    ifaces.find((i) => trackedInterfaces.includes(String(i?.name || ''))) ||
    ifaces.find((i) => i?.name && i.name !== 'lo') ||
    ifaces[0];
  const t = pick?.traffic ?? {};
  // A null entry (seen in vnStat's arrays) is skipped; entries before 2020 come from an unsynced 1970 clock (USE-02).
  const saneYear = (e: VnEntry | null | undefined): e is VnEntry => {
    if (!e) return false;
    const y = (e.date ?? e)?.year;
    return !y || y >= 2020;
  };
  const dayArr: VnEntry[] = (Array.isArray(t.day) ? t.day : (Array.isArray(t.days) ? t.days : [])).filter(saneYear);
  const monthArr: VnEntry[] = (Array.isArray(t.month) ? t.month : (Array.isArray(t.months) ? t.months : [])).filter(saneYear);
  const yearArr: VnEntry[] = (Array.isArray(t.year) ? t.year : (Array.isArray(t.years) ? t.years : [])).filter(saneYear);

  const days: UsagePoint[] = dayArr.map((d) => ({ label: dayLabel(d), rx: num(d.rx), tx: num(d.tx) })).slice(-30);
  const months: UsagePoint[] = monthArr.map((m) => ({ label: monthLabel(m), rx: num(m.rx), tx: num(m.tx) })).slice(-12);
  const weeks = weeklyUsage(dayArr).slice(-12);
  const years = yearlyUsage(yearArr);
  const lastDay = dayArr[dayArr.length - 1] ?? {};
  const lastMonth = monthArr[monthArr.length - 1] ?? {};

  return {
    installed: true,
    dbEmpty: days.length === 0 && months.length === 0,
    iface: pick?.name ?? '',
    trackedInterfaces,
    availableInterfaces,
    today: { rx: num(lastDay.rx), tx: num(lastDay.tx) },
    month: { rx: num(lastMonth.rx), tx: num(lastMonth.tx) },
    days,
    weeks,
    months,
    years
  };
}

export async function configureVnstatInterfaces(interfaces: string[]): Promise<void> {
  const clean = [...new Set(interfaces.map((i) => i.trim()).filter(Boolean))];
  if (!clean.length) {
    throw new Error(tr('history.selectAtLeastOneNetwork', 'Select at least one network interface to monitor.'));
  }
  for (const iface of clean) {
    if (!isIfname(iface) || iface === 'lo') {
      throw new Error(tr('history.invalidInterfaceName', 'Invalid interface name "{iface}".', { iface }));
    }
  }

  const ext = await findExternalUciChanges(['vnstat']);
  if (Object.keys(ext).length > 0) {
    throw new Error(tr('history.pendingLuciChangesExistIn', 'Pending LuCI changes exist in /etc/config/vnstat. Review or discard them before updating monitoring.'));
  }

  try {
    const existing = await getUciConfig('vnstat').catch(() => null);
    const { section } = parseVnstatConfig(existing);
    if (!section) {
      await uciAdd('vnstat', 'vnstat', undefined, { interface: clean, enabled: '1' });
    } else {
      await uciDelete('vnstat', section, 'interface');
      await uciSet('vnstat', section, { interface: clean, enabled: '1' });
    }
    await uciApply();
  } catch (e) {
    await uciRevert('vnstat').catch(() => {});
    throw e;
  }

  await call('rc', 'init', { name: 'vnstat', action: 'enable' }).catch(() => {});
  await call('rc', 'init', { name: 'vnstat', action: 'restart' });
}

export async function loadPerDevice(): Promise<PerDeviceData> {
  const out = await exec('nlbw', ['-c', 'json', '-g', 'ip,mac', '-o', 'rx_bytes']);
  if (!out) return { installed: false, rows: [] };

  let json: { columns?: unknown; data?: unknown } | null;
  try { json = JSON.parse(out) as { columns?: unknown; data?: unknown } | null; } catch { return { installed: true, rows: [] }; }
  const cols: string[] = Array.isArray(json?.columns) ? json.columns : [];
  const data: unknown[][] = Array.isArray(json?.data) ? json.data : [];
  const ix = (name: string) => cols.indexOf(name);
  const iIp = ix('ip'), iMac = ix('mac'), iRx = ix('rx_bytes'), iTx = ix('tx_bytes');

  const clients = await getClients().catch(() => [] as Client[]);
  const nameByMac = new Map(clients.map((c) => [c.mac.toUpperCase(), c.name]));
  const nameByIp = new Map(clients.map((c) => [c.ip, c.name]));

  const rows: DeviceUsage[] = data.map((r) => {
    const ip = iIp >= 0 ? String(r[iIp] ?? '') : '';
    const mac = (iMac >= 0 ? String(r[iMac] ?? '') : '').toUpperCase();
    const name = nameByMac.get(mac) || nameByIp.get(ip) || ip || mac || 'unknown';
    return { name, ip, mac, rx: iRx >= 0 ? num(r[iRx]) : 0, tx: iTx >= 0 ? num(r[iTx]) : 0 };
  }).filter((r) => r.rx || r.tx);

  rows.sort((a, b) => (b.rx + b.tx) - (a.rx + a.tx));
  return { installed: true, rows: rows.slice(0, 50) };
}
