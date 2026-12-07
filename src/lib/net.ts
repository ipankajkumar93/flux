// Network data layer: fetch from ubus/luci-rpc and normalize into UI shapes.
// Field shapes follow OpenWrt 25.12+; adjust if your build differs.
import { call, callBatch, listObjects } from './ubus';

export type DeviceKind =
  | 'd-phone' | 'd-laptop' | 'd-desktop' | 'd-tv' | 'd-game'
  | 'd-speaker' | 'd-tablet' | 'd-printer' | 'd-router' | 'd-cloud' | 'd-generic';
export type Band = '5' | '24' | '6' | 'wired' | '?';

export interface BoardInfo { model: string; hostname: string; firmware: string; target?: string; }
export interface SysInfo {
  uptimeSec: number;
  cpuUsedPct: number | null;
  memUsedPct: number;
  load1?: number;
  storageTotalKb: number | null;
  storageUsedKb: number | null;
  storageFreeKb: number | null;
  storageUsedPct: number | null;
}
export interface WanStatus {
  up: boolean; proto: string; device: string;
  ipv4: string | null; gateway: string | null; dns: string[]; uptimeSec: number;
}
export interface Client {
  id: string; name: string; mac: string; ip: string;
  kind: DeviceKind; band: Band; signal: number;
  signalDbm?: number; ifname?: string;
}
export interface PortStatus {
  name: string;
  up: boolean;
  speedMbps: number | null;
}
export interface HardwareTelemetry {
  ports: PortStatus[];
  conntrackCount: number | null;
  conntrackMax: number | null;
  tempC: number | null;
}

const num = (x: unknown): number => (typeof x === 'number' ? x : 0);

export async function getBoard(): Promise<BoardInfo> {
  const b = await call<any>('system', 'board');
  const rel = b?.release ?? {};
  const firmware =
    rel.description ||
    [rel.distribution, rel.version].filter(Boolean).join(' ') ||
    b?.kernel || 'OpenWRT';
  return {
    model: b?.model || b?.board_name || 'Router',
    hostname: b?.hostname || 'openwrt',
    firmware,
    target: rel.target || ''
  };
}

export async function getSysInfo(): Promise<SysInfo> {
  const [s, cpuUsedPct] = await Promise.all([call<any>('system', 'info'), getCpuUsedPct()]);
  const mem = s?.memory ?? {};
  const total = num(mem.total);
  const avail = num(mem.available ?? mem.free);
  const memUsedPct = total ? Math.round(((total - avail) / total) * 100) : 0;
  const load1 = Array.isArray(s?.load) && typeof s.load[0] === 'number' ? +(s.load[0] / 65536).toFixed(2) : undefined;
  const root = s?.root ?? {};
  const storageTotalKb = typeof root.total === 'number' && root.total > 0 ? root.total : null;
  const storageFreeKb = storageTotalKb != null
    ? num(root.avail ?? root.free ?? 0)
    : null;
  const storageUsedKb = storageTotalKb != null
    ? (typeof root.used === 'number' ? root.used : Math.max(0, storageTotalKb - (storageFreeKb ?? 0)))
    : null;
  const storageUsedPct = storageTotalKb && storageUsedKb != null
    ? Math.min(100, Math.max(0, Math.round((storageUsedKb / storageTotalKb) * 100)))
    : null;

  return {
    uptimeSec: num(s?.uptime),
    cpuUsedPct,
    memUsedPct,
    load1,
    storageTotalKb,
    storageUsedKb,
    storageFreeKb,
    storageUsedPct
  };
}

type CpuSample = { busy: number; total: number };
let prevCpu: CpuSample | null = null;

async function readCpuSample(): Promise<CpuSample | null> {
  try {
    const r = await call<{ data?: string }>('file', 'read', { path: '/proc/stat' });
    const cpuLine = (r?.data ?? '').split('\n').find((line) => line.startsWith('cpu '));
    if (!cpuLine) return null;
    const times = cpuLine.trim().split(/\s+/).slice(1, 9).map(Number);
    const total = times.reduce((sum, t) => sum + t, 0);
    const idle = times[3] + (times[4] ?? 0);
    return { busy: total - idle, total };
  } catch {
    return null;
  }
}

async function getCpuUsedPct(): Promise<number | null> {
  let prev = prevCpu;
  let cur = await readCpuSample();
  if (!cur) return null;
  if (!prev) {
    prev = cur;
    await new Promise((r) => setTimeout(r, 350));
    cur = await readCpuSample();
  }
  prevCpu = cur;
  if (!cur || !prev || cur.total <= prev.total) return null;
  const pct = ((cur.busy - prev.busy) / (cur.total - prev.total)) * 100;
  return Math.round(Math.min(100, Math.max(0, pct)));
}

/** RFC1918 or CGNAT (100.64/10) address → the router sits behind another NAT. */
export function isPrivateIp(ip: string | null | undefined): boolean {
  if (!ip) return false;
  const m = ip.match(/^(\d+)\.(\d+)\./);
  if (!m) return false;
  const a = +m[1], b = +m[2];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

let publicIpCache: { ip: string | null; at: number } | null = null;
export async function getPublicIp(): Promise<string | null> {
  if (publicIpCache && Date.now() - publicIpCache.at < 600_000) return publicIpCache.ip;
  let ip: string | null = null;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch('https://api.ipify.org?format=json', { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(t);
    const j = await r.json();
    if (typeof j?.ip === 'string' && /^[0-9a-f.:]+$/i.test(j.ip)) ip = j.ip;
  } catch { /* offline, blocked, or no CORS */ }
  publicIpCache = { ip, at: Date.now() };
  return ip;
}

export async function getWan(): Promise<WanStatus> {
  const dump = await call<any>('network.interface', 'dump');
  const list: any[] = dump?.interface ?? [];
  const w =
    list.find((i) => i.interface === 'wan') ||
    list.find((i) => Array.isArray(i.route) && i.route.some((r: any) => r.target === '0.0.0.0' || r.target === '::')) ||
    list.find((i) => i.interface !== 'loopback' && i.up);
  if (!w) return { up: false, proto: '?', device: '', ipv4: null, gateway: null, dns: [], uptimeSec: 0 };
  return {
    up: !!w.up,
    proto: w.proto || '?',
    device: w.l3_device || w.device || '',
    ipv4: w['ipv4-address']?.[0]?.address ?? null,
    gateway: (w.route ?? []).find((r: any) => r.target === '0.0.0.0')?.nexthop ?? null,
    dns: w['dns-server'] ?? [],
    uptimeSec: num(w.uptime)
  };
}

const NAME_RULES: [RegExp, DeviceKind][] = [
  [/iphone|galaxy|pixel|phone|oneplus|xiaomi|redmi/i, 'd-phone'],
  [/ipad|tablet|\btab\b/i, 'd-tablet'],
  [/macbook|laptop|thinkpad|notebook/i, 'd-laptop'],
  [/imac|desktop|workstation|\bpc\b/i, 'd-desktop'],
  [/\btv\b|roku|firetv|chromecast|appletv|bravia|shield/i, 'd-tv'],
  [/playstation|\bps[45]\b|xbox|nintendo|switch/i, 'd-game'],
  [/echo|alexa|homepod|sonos|speaker/i, 'd-speaker'],
  [/printer|epson|canon|brother/i, 'd-printer']
];
function guessKind(name: string): DeviceKind {
  for (const [re, k] of NAME_RULES) if (re.test(name)) return k;
  return 'd-generic';
}

function radioBand(radio: any): Band {
  const cfg = radio?.config ?? {};
  const b = String(cfg.band ?? '').toLowerCase();
  if (b.includes('6')) return '6';
  if (b.includes('5')) return '5';
  if (b.includes('2')) return '24';
  const hw = String(cfg.hwmode ?? '').toLowerCase();
  if (hw.includes('a')) return '5';
  if (hw.includes('g') || hw.includes('b')) return '24';
  const ch = num(cfg.channel);
  if (ch >= 36) return '5';
  if (ch > 0) return '24';
  return '?';
}
function dbmToBars(dbm: number): number {
  if (dbm >= -55) return 4;
  if (dbm >= -66) return 3;
  if (dbm >= -77) return 2;
  return dbm ? 1 : 0;
}

export let wifiDiag = '';
export let wifiAbsent = false;

export async function wirelessStatus(): Promise<Record<string, any>> {
  try {
    return (await call<any>('network.wireless', 'status')) ?? {};
  } catch (e) {
    try {
      return (await call<any>('luci-rpc', 'getWirelessDevices')) ?? {};
    } catch {
      throw e;
    }
  }
}

function bandFromFreq(mhz: number): Band {
  if (mhz >= 5925) return '6';
  if (mhz >= 4900) return '5';
  if (mhz >= 2400) return '24';
  return '?';
}

async function getWirelessAssoc(): Promise<{
  map: Record<string, { band: Band; signal: number; signalDbm?: number; ifname: string }>;
  ok: boolean;
}> {
  const map: Record<string, { band: Band; signal: number; signalDbm?: number; ifname: string }> = {};
  const ifaces: { ifname: string; band: Band }[] = [];
  const problems: string[] = [];

  try {
    const status = await wirelessStatus();
    wifiAbsent = !Object.keys(status ?? {}).length;
    let aps = 0;
    for (const radio of Object.values<any>(status ?? {})) {
      const band = radioBand(radio);
      for (const iface of radio?.interfaces ?? []) {
        if ((iface?.config?.mode ?? 'ap') !== 'ap') continue;
        aps++;
        const ifname = iface?.ifname || iface?.config?.ifname || iface?.iface;
        if (ifname) ifaces.push({ ifname: String(ifname), band });
      }
    }
    if (!wifiAbsent && aps === 0) { wifiDiag = ''; return { map, ok: true }; }
    if (!ifaces.length) problems.push('network.wireless reported no radio interfaces');
  } catch (e) {
    problems.push(`network.wireless status: ${(e as Error).message}`);
  }
  if (!ifaces.length) {
    try {
      for (const name of Object.keys(await listObjects('hostapd.*'))) {
        ifaces.push({ ifname: name.slice('hostapd.'.length), band: '?' });
      }
    } catch (e) {
      problems.push(`ubus list hostapd.*: ${(e as Error).message}`);
    }
  }

  let answered = 0;
  await Promise.all(ifaces.map(async ({ ifname, band }) => {
    try {
      const r = await call<any>('hostapd.' + ifname, 'get_clients');
      if (!r || typeof r.clients !== 'object') throw new Error('no clients field');
      const b: Band = band !== '?' ? band : bandFromFreq(num(r?.freq));
      for (const [mac, c] of Object.entries<any>(r?.clients ?? {})) {
        if (c?.assoc === false) continue;
        const dbm = c?.signal != null ? num(c.signal) : undefined;
        map[mac.toUpperCase()] = { band: b, signal: dbm != null ? dbmToBars(dbm) : 3, signalDbm: dbm, ifname };
      }
      answered++;
      return;
    } catch (e) {
      problems.push(`hostapd.${ifname}: ${(e as Error).message}`);
    }
    try {
      const al = await call<any>('iwinfo', 'assoclist', { device: ifname });
      for (const r of al?.results ?? []) {
        if (r?.mac) {
          const dbm = num(r.signal);
          map[String(r.mac).toUpperCase()] = { band, signal: dbmToBars(dbm), signalDbm: dbm || undefined, ifname };
        }
      }
      answered++;
    } catch (e) {
      problems.push(`iwinfo assoclist ${ifname}: ${(e as Error).message}`);
    }
  }));

  const ok = answered > 0;
  wifiDiag = ok ? '' : (problems[0] ?? 'no wireless interfaces found');
  return { map, ok };
}

/** Kick/disconnect a Wi-Fi client via hostapd.<ifname> del_client. */
export async function kickWifiClient(ifname: string, mac: string): Promise<void> {
  const m = mac.trim().toUpperCase();
  if (!MAC_RE.test(m)) throw new Error('Invalid MAC address');
  // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","hostapd.phy0-ap0","del_client",{"addr":"AA:BB:CC:DD:EE:FF","reason":5,"deauth":true,"ban_time":5000}]}'
  await call(`hostapd.${ifname}`, 'del_client', { addr: m, reason: 5, deauth: true, ban_time: 5000 });
}

const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

/** Parse /proc/net/arp so static-IP devices without DHCP leases are still discovered. */
async function readArpTable(): Promise<{ ip: string; mac: string }[]> {
  try {
    const r = await call<{ data?: string }>('file', 'read', { path: '/proc/net/arp' });
    const text = String(r?.data ?? '');
    const out: { ip: string; mac: string }[] = [];
    for (const line of text.split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 4) continue;
      const [ip, , flags, mac] = cols;
      // flags 0x0 = incomplete ARP entry
      if (flags === '0x0' || !MAC_RE.test(mac) || mac === '00:00:00:00:00:00') continue;
      out.push({ ip, mac: mac.toUpperCase() });
    }
    return out;
  } catch {
    return [];
  }
}

export async function getClients(): Promise<Client[]> {
  const [batch, wifi, arp] = await Promise.all([
    callBatch([
      { object: 'luci-rpc', method: 'getHostHints' },
      { object: 'luci-rpc', method: 'getDHCPLeases' }
    ]).catch(() => [
      { ok: false as const, error: new Error('fail') },
      { ok: false as const, error: new Error('fail') }
    ]),
    getWirelessAssoc().catch(
      () => ({ map: {} as Record<string, { band: Band; signal: number; signalDbm?: number; ifname: string }>, ok: false })
    ),
    readArpTable()
  ]);

  const hints = batch[0]?.ok ? (batch[0].data as any) : {};
  const leases = batch[1]?.ok ? (batch[1].data as any) : { dhcp_leases: [] };
  const assoc = wifi.map;
  const wifiOk = wifi.ok;

  const byMac = new Map<string, Client>();
  const put = (mac: string, patch: Partial<Client>) => {
    if (!MAC_RE.test(mac)) return;
    const m = mac.toUpperCase();
    const cur =
      byMac.get(m) ??
      ({ id: m.replace(/:/g, ''), name: '', mac: m, ip: '', kind: 'd-generic', band: '?', signal: 0 } as Client);
    byMac.set(m, {
      ...cur,
      ...patch,
      name: patch.name || cur.name,
      ip: patch.ip || cur.ip
    });
  };

  for (const [mac, h] of Object.entries<any>(hints ?? {})) {
    put(mac, { name: h?.name || h?.host || '', ip: h?.ipv4 || h?.ipaddrs?.[0] || '' });
  }
  for (const l of leases?.dhcp_leases ?? []) {
    if (l?.macaddr) put(l.macaddr, { name: l.hostname && l.hostname !== '*' ? l.hostname : '', ip: l.ipaddr || '' });
  }
  for (const a of arp) {
    put(a.mac, { ip: a.ip });
  }

  const out: Client[] = [];
  for (const c of byMac.values()) {
    const a = assoc[c.mac];
    const name = c.name || c.ip || c.mac;
    const band: Band = a ? a.band : wifiOk ? 'wired' : '?';
    const signal = a ? a.signal : band === 'wired' ? 4 : 0;
    out.push({
      ...c,
      name,
      kind: guessKind(name),
      band,
      signal,
      signalDbm: a?.signalDbm,
      ifname: a?.ifname
    });
  }
  return out.filter((c) => c.ip).sort((a, b) => a.name.localeCompare(b.name));
}

export async function getHardwareTelemetry(): Promise<HardwareTelemetry> {
  const ports: PortStatus[] = [];
  let conntrackCount: number | null = null;
  let conntrackMax: number | null = null;
  let tempC: number | null = null;

  const [devRes, ctRes, ctMaxRes, tempRes] = await Promise.all([
    call<any>('network.device', 'status').catch(() => ({})),
    call<any>('file', 'read', { path: '/proc/sys/net/netfilter/nf_conntrack_count' }).catch(() => null),
    call<any>('file', 'read', { path: '/proc/sys/net/netfilter/nf_conntrack_max' }).catch(() => null),
    call<any>('file', 'read', { path: '/sys/class/thermal/thermal_zone0/temp' }).catch(() => null)
  ]);

  // Internal DSA CPU conduits (e.g. `eth0` when `lan1..4` / `wan` declare `"conduit": "eth0"`) are not physical ports.
  const conduits = new Set<string>();
  for (const d of Object.values<any>(devRes ?? {})) {
    if (d?.devtype === 'dsa' && typeof d?.conduit === 'string' && d.conduit) conduits.add(d.conduit);
  }

  for (const [name, d] of Object.entries<any>(devRes ?? {})) {
    if (!/^(eth|lan|wan|sfp)/i.test(name) || name.includes('.') || conduits.has(name)) continue;
    const spdStr = String(d?.speed ?? '');
    const m = spdStr.match(/(\d+)/);
    const up = typeof d?.carrier === 'boolean' ? d.carrier : !!d?.up;
    const speedMbps = up && m ? Number(m[1]) : null;
    ports.push({ name, up, speedMbps });
  }
  ports.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  if (ctRes?.data != null) {
    const n = parseInt(String(ctRes.data).trim(), 10);
    if (!Number.isNaN(n)) conntrackCount = n;
  }
  if (ctMaxRes?.data != null) {
    const n = parseInt(String(ctMaxRes.data).trim(), 10);
    if (!Number.isNaN(n)) conntrackMax = n;
  }
  if (tempRes?.data != null) {
    const t = parseInt(String(tempRes.data).trim(), 10);
    if (!Number.isNaN(t) && t > 0) tempC = t > 1000 ? Math.round(t / 1000) : Math.round(t);
  }

  return { ports, conntrackCount, conntrackMax, tempC };
}

export function formatUptime(sec: number): string {
  if (!sec) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m`;
}

/** Format an Ethernet link speed (Mbps number or driver string like "1000F") as 1GbE, 2.5GbE, 100M, etc. */
export function formatPortSpeed(speed: number | string | null | undefined): string {
  if (speed == null) return '';
  let mbps: number;
  if (typeof speed === 'number') {
    mbps = speed;
  } else {
    const raw = String(speed).trim();
    if (!raw) return '';
    const gMatch = raw.match(/^(\d+(?:\.\d+)?)\s*g(?:be|bps)?$/i);
    if (gMatch) {
      const gbps = Number(gMatch[1]);
      return Number.isFinite(gbps) && gbps > 0 ? `${Number(gbps.toFixed(2))}GbE` : '';
    }
    const mMatch = raw.match(/(\d+)/);
    if (!mMatch) return '';
    mbps = Number(mMatch[1]);
  }
  if (!Number.isFinite(mbps) || mbps <= 0) return '';
  if (mbps >= 1000) return `${Number((mbps / 1000).toFixed(2))}GbE`;
  return `${Math.round(mbps)}M`;
}

export const bandName: Record<Band, string> = { '5': '5 GHz', '24': '2.4 GHz', '6': '6 GHz', wired: 'Wired', '?': 'Unknown' };
export const bandStroke: Record<Band, string> = { '5': '#2563eb', '24': '#f59e0b', '6': '#7c3aed', wired: '#16a34a', '?': '#718096' };
export const bandClass: Record<Band, string> = { '5': 'b5', '24': 'b24', '6': 'b6', wired: 'bwired', '?': 'bunk' };

// ---- Traffic (per-device byte counters from network.device status) ---------
export interface DevStat {
  name: string; up: boolean;
  rxBytes: number; txBytes: number;
}
export async function getDevices(): Promise<DevStat[]> {
  const st = await call<any>('network.device', 'status');
  const out: DevStat[] = [];
  for (const [name, d] of Object.entries<any>(st ?? {})) {
    const s = d?.statistics ?? {};
    out.push({ name, up: !!d?.up, rxBytes: num(s.rx_bytes), txBytes: num(s.tx_bytes) });
  }
  return out;
}

export function formatBytes(b: number): string {
  if (b >= 1e12) return (b / 1e12).toFixed(2) + ' TB';
  if (b >= 1e9) return (b / 1e9).toFixed(2) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + ' KB';
  return b + ' B';
}

// ---- System log (logd ubus) ------------------------------------------------
export interface LogEntry { time: number; priority: number; source: number; msg: string; }

export const LOG_LEVELS = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];

export async function getLog(lines = 200): Promise<LogEntry[]> {
  const r = await call<any>('log', 'read', { lines, stream: false, oneshot: true });
  const arr = Array.isArray(r?.log) ? r.log : [];
  return arr.map((e: any) => ({
    time: num(e.time),
    priority: num(e.priority) & 7,
    source: num(e.source),
    msg: String(e.msg ?? '')
  }));
}

export function logLevelClass(p: number): string {
  return p <= 3 ? 'lv-err' : p === 4 ? 'lv-warn' : 'lv-info';
}

export function logTimeMs(t: number): number {
  if (t > 1e14) return Math.floor(t / 1000);
  if (t > 1e11) return t;
  return t * 1000;
}
export function formatClock(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
