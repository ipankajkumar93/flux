// Device management: fixed IP (static DHCP lease), block internet (fw4 rule),
// Wake-on-LAN, and Wi-Fi client kick.
import { call, uciGet, uciAdd, uciSet, uciDelete, uciApply, firewallApply } from './ubus';
import { getClients, kickWifiClient, type Client, type Band, type DeviceKind } from './net';
import type { ParentalRule } from './parental';
import type { BandwidthLimit } from './bandwidth';
import { isMac } from './validate';

const BLOCK_PREFIX = 'Block:';

export interface DeviceRow {
  mac: string;
  name: string;
  ip: string;
  online: boolean;
  band: Band;
  signal: number;
  signalDbm?: number;
  ifname?: string;
  kind: DeviceKind;
  reservedIp: string | null;
  reserveId: string | null;
  draftIp: string;
  blocked: boolean;
  blockId: string | null;
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

function values(r: unknown): Record<string, any> {
  return ((r as any)?.values ?? r ?? {}) as Record<string, any>;
}

async function loadReservations(): Promise<{ id: string; mac: string; ip: string; name: string }[]> {
  const v = values(await uciGet('dhcp'));
  const out: { id: string; mac: string; ip: string; name: string }[] = [];
  for (const [id, s] of Object.entries<any>(v)) {
    if (s?.['.type'] !== 'host') continue;
    const mac = text(s.mac).toUpperCase();
    if (!mac) continue;
    out.push({ id, mac, ip: text(s.ip), name: text(s.name) });
  }
  return out;
}

async function loadBlocks(): Promise<{ id: string; mac: string; enabled: boolean }[]> {
  const v = values(await uciGet('firewall'));
  const out: { id: string; mac: string; enabled: boolean }[] = [];
  for (const [id, s] of Object.entries<any>(v)) {
    if (s?.['.type'] !== 'rule') continue;
    if (!text(s.name).startsWith(BLOCK_PREFIX)) continue;
    const mac = text(s.src_mac).toUpperCase();
    if (!mac) continue;
    out.push({ id, mac, enabled: s.enabled !== '0' });
  }
  return out;
}

export async function loadBlockedByMac(): Promise<Record<string, boolean>> {
  const blocks = await loadBlocks();
  const out: Record<string, boolean> = {};
  for (const b of blocks) {
    if (b.enabled) out[b.mac] = true;
  }
  return out;
}

export interface DeviceControlSummary {
  blocked: number;
  paused: number;
  scheduled: number;
  limited: number;
  restrictedDevices: number;
}

export function countDeviceControlFlags(opts: {
  blockedByMac: Record<string, boolean>;
  parentalByMac: Record<string, Pick<ParentalRule, 'mode' | 'paused' | 'scheduled'> | undefined>;
  bwByMac: Record<string, Pick<BandwidthLimit, 'enabled' | 'downMbps' | 'upMbps'> | undefined>;
}): DeviceControlSummary {
  let blocked = 0;
  let paused = 0;
  let scheduled = 0;
  let limited = 0;
  const restricted = new Set<string>();

  for (const [rawMac, on] of Object.entries(opts.blockedByMac ?? {})) {
    if (!on) continue;
    blocked++;
    restricted.add(rawMac.toUpperCase());
  }
  for (const [rawMac, rule] of Object.entries(opts.parentalByMac ?? {})) {
    if (!rule) continue;
    const isPaused = rule.paused ?? rule.mode === 'paused';
    const isSched = rule.scheduled ?? rule.mode === 'scheduled';
    if (isPaused) {
      paused++;
      restricted.add(rawMac.toUpperCase());
    }
    if (isSched) {
      scheduled++;
      restricted.add(rawMac.toUpperCase());
    }
  }
  for (const [rawMac, bw] of Object.entries(opts.bwByMac ?? {})) {
    if (!bw?.enabled || (!bw.downMbps && !bw.upMbps)) continue;
    limited++;
    restricted.add(rawMac.toUpperCase());
  }

  return { blocked, paused, scheduled, limited, restrictedDevices: restricted.size };
}

export async function loadDevices(): Promise<DeviceRow[]> {
  const [clients, reservations, blocks] = await Promise.all([
    getClients().catch(() => [] as Client[]),
    loadReservations().catch(() => []),
    loadBlocks().catch(() => [])
  ]);

  const byMac = new Map<string, DeviceRow>();
  for (const c of clients) {
    byMac.set(c.mac, {
      mac: c.mac, name: c.name, ip: c.ip, online: true,
      band: c.band, signal: c.signal, signalDbm: c.signalDbm, ifname: c.ifname, kind: c.kind,
      reservedIp: null, reserveId: null, draftIp: c.ip, blocked: false, blockId: null
    });
  }
  const ensure = (mac: string): DeviceRow => {
    let row = byMac.get(mac);
    if (!row) {
      row = {
        mac, name: mac, ip: '', online: false, band: '?', signal: 0, kind: 'd-generic',
        reservedIp: null, reserveId: null, draftIp: '', blocked: false, blockId: null
      };
      byMac.set(mac, row);
    }
    return row;
  };

  for (const r of reservations) {
    const row = ensure(r.mac);
    row.reservedIp = r.ip; row.reserveId = r.id;
    if (!row.ip) row.ip = r.ip;
    row.draftIp = r.ip || row.draftIp;
    if ((!row.name || row.name === row.mac) && r.name) row.name = r.name;
  }
  for (const b of blocks) {
    const row = ensure(b.mac);
    row.blocked = b.enabled; row.blockId = b.id;
  }

  const rank = (r: DeviceRow) => (r.blocked ? 0 : 1);
  return [...byMac.values()].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      Number(!!b.reservedIp) - Number(!!a.reservedIp) ||
      Number(b.online) - Number(a.online) ||
      a.name.localeCompare(b.name)
  );
}

const hexOnly = (s: string): string => s.replace(/[^A-Fa-f0-9]/g, '').toUpperCase();

export async function reserveIp(mac: string, ip: string, name: string, existingId: string | null): Promise<void> {
  const macUpper = mac.trim().toUpperCase();
  const rawName = name.trim();
  const v: Record<string, unknown> = { mac: macUpper, ip: ip.trim() };
  const nameLooksLikeMac = isMac(macUpper) && hexOnly(rawName) === hexOnly(macUpper);
  const hn = nameLooksLikeMac ? '' : rawName.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (hn) v.name = hn;

  let targetId = existingId;
  if (!targetId) {
    const existing = await loadReservations().catch(() => []);
    targetId = existing.find((r) => r.mac.toUpperCase() === macUpper)?.id ?? null;
  }
  if (targetId) await uciSet('dhcp', targetId, v);
  else await uciAdd('dhcp', 'host', undefined, v);
  await uciApply();
}

export async function removeReservation(id: string): Promise<void> {
  await uciDelete('dhcp', id);
  await uciApply();
}

export async function renameDevice(mac: string, name: string, existingId: string | null): Promise<void> {
  const hn = name.trim().replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (existingId) await uciSet('dhcp', existingId, { name: hn });
  else if (hn) await uciAdd('dhcp', 'host', undefined, { mac: mac.toUpperCase(), name: hn });
  await uciApply();
}

export async function setBlocked(mac: string, name: string, blocked: boolean, existingId: string | null): Promise<void> {
  if (blocked) {
    const v = {
      name: `${BLOCK_PREFIX} ${name}`, src: 'lan', dest: 'wan',
      src_mac: mac.toUpperCase(), proto: 'all', target: 'REJECT', enabled: '1'
    };
    if (existingId) await uciSet('firewall', existingId, v);
    else await uciAdd('firewall', 'rule', undefined, v);
  } else if (existingId) {
    await uciDelete('firewall', existingId);
  }
  await firewallApply();
}

async function execOnce(command: string, params: string[]): Promise<void> {
  const r = await call<any>('file', 'exec', { command, params });
  if (r && typeof r.code === 'number' && r.code !== 0) {
    throw new Error(text(r.stderr) || `exit ${r.code}`);
  }
}

export async function wake(mac: string, iface = 'br-lan'): Promise<void> {
  const m = mac.trim().toUpperCase();
  if (!isMac(m)) throw new Error('Invalid MAC address');
  try {
    await execOnce('etherwake', ['-i', iface, m]);
  } catch {
    await execOnce('ether-wake', ['-i', iface, m]);
  }
}

export async function kickClient(ifname: string, mac: string): Promise<void> {
  await kickWifiClient(ifname, mac);
}

export interface DeviceStatusBadge {
  text: string;
  cls: 'st-paused' | 'st-sched' | 'st-ok';
  title: string;
}

export function getDeviceStatusBadges(opts: {
  blocked?: boolean;
  parental?: (Pick<ParentalRule, 'mode' | 'from' | 'to'> & Partial<Pick<ParentalRule, 'paused' | 'scheduled'>>) | null;
  bandwidth?: Pick<BandwidthLimit, 'enabled' | 'downMbps' | 'upMbps'> | null;
}): DeviceStatusBadge[] {
  const out: DeviceStatusBadge[] = [];
  if (opts.blocked) {
    out.push({ text: 'Blocked', cls: 'st-paused', title: 'Internet blocked by firewall rule' });
  }
  const isPaused = opts.parental?.paused ?? opts.parental?.mode === 'paused';
  const isSched = opts.parental?.scheduled ?? opts.parental?.mode === 'scheduled';
  if (isPaused) {
    out.push({ text: 'Internet paused', cls: 'st-paused', title: 'Internet paused via Parental Controls' });
  }
  if (isSched && opts.parental) {
    out.push({
      text: `Parental · ${opts.parental.from}–${opts.parental.to}`,
      cls: 'st-sched',
      title: `Parental schedule active (${opts.parental.from}–${opts.parental.to})`
    });
  }
  const bw = opts.bandwidth;
  if (bw?.enabled && (bw.downMbps || bw.upMbps)) {
    const d = bw.downMbps ? `↓${bw.downMbps}` : '↓∞';
    const u = bw.upMbps ? `↑${bw.upMbps}` : '↑∞';
    out.push({
      text: `Limit · ${d}/${u} Mbps`,
      cls: 'st-sched',
      title: `Bandwidth limit active (${d} / ${u} Mbps)`
    });
  }
  return out;
}
