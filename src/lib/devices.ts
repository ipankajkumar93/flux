// Device management: fixed IP (static DHCP lease), block internet (fw4 rule),
// Wake-on-LAN, and Wi-Fi client kick.
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getUciConfig, noUciIfMissing } from './schemas';
import { applyWithVerifiedConfirm } from './confirm';
import { getClients, kickWifiClient, type Band, type DeviceKind } from './net';
import type { ParentalRule } from './parental';
import { applyDeviceCut, type BandwidthLimit } from './bandwidth';
import { asHostname, isMac } from './validate';
import { execOk } from './exec';
import { internetRule, loadUpstreamZone } from './controlPlacement';
import { addressHolder, deviceAddressProblem } from './addressRules';

const BLOCK_PREFIX = 'Block:';

export interface DeviceRow {
  mac: string;
  name: string;
  ip: string;
  online: boolean;
  band: Band;
  signal: number;
  signalDbm?: number | undefined;
  ifname?: string | undefined;
  /** Address of the access point whose Wi-Fi it is on (known without signing in there). */
  viaAp?: string | undefined;
  kind: DeviceKind;
  reservedIp: string | null;
  reserveId: string | null;
  /** The friendly name saved on the router (the shown name can be the one the device gives itself). */
  savedName?: string;
  draftIp: string;
  blocked: boolean;
  blockId: string | null;
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));


/** A DHCP reservation (static IP + friendly name) on one router. */
export interface Reservation { id: string; mac: string; ip: string; name: string }

export async function loadReservations(client: UbusClient = defaultUbusClient): Promise<Reservation[]> {
  const v = await getUciConfig('dhcp', client);
  const out: Reservation[] = [];
  for (const [id, s] of Object.entries(v)) {
    if (s?.['.type'] !== 'host') continue;
    // `option mac` or `list mac`: one entry per address, all pointing at the same section (C-67).
    const macs = (Array.isArray(s.mac) ? s.mac : String(s.mac ?? '').split(/\s+/)).map((m: unknown) => String(m).toUpperCase()).filter(Boolean);
    for (const mac of macs) out.push({ id, mac, ip: text(s.ip), name: text(s.name) });
  }
  return out;
}

export interface BlockRule { id: string; mac: string; enabled: boolean }

export async function loadBlockRules(client: UbusClient = defaultUbusClient): Promise<BlockRule[]> {
  const v = await getUciConfig('firewall', client);
  const out: BlockRule[] = [];
  for (const [id, s] of Object.entries(v)) {
    if (s?.['.type'] !== 'rule') continue;
    if (!text(s.name).startsWith(BLOCK_PREFIX)) continue;
    const mac = text(s.src_mac).toUpperCase();
    if (!mac) continue;
    out.push({ id, mac, enabled: s.enabled !== '0' });
  }
  return out;
}

export async function loadBlockedByMac(client: UbusClient = defaultUbusClient): Promise<Record<string, boolean>> {
  const blocks = await loadBlockRules(client);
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

export async function loadDevices(client: UbusClient = defaultUbusClient): Promise<DeviceRow[]> {
  const [clients, reservations, blocks] = await Promise.all([
    // Devices lists every Wi-Fi station on this router, with or without an address (HW-58).
    getClients(client, { includeUnaddressedWifi: true }),
    loadReservations(client).catch(() => []),
    loadBlockRules(client).catch(() => [])
  ]);

  const byMac = new Map<string, DeviceRow>();
  for (const c of clients) {
    byMac.set(c.mac, {
      mac: c.mac, name: c.name, ip: c.ip, online: true,
      band: c.band, signal: c.signal, signalDbm: c.signalDbm, ifname: c.ifname, viaAp: c.viaAp, kind: c.kind,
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
    row.reservedIp = r.ip; row.reserveId = r.id; row.savedName = r.name;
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

/** Why a typed device name cannot be saved. dnsmasq does not start with a name over 63 characters (HW-88). */
export function deviceNameProblem(raw: string): string {
  const name = asHostname(raw);
  if (raw.trim() && !name) return tr('deviceName.lettersNeeded', 'Use letters A to Z or digits: the router cannot save this name.');
  return name.length > 63 ? tr('deviceName.tooLong', 'The name can be at most 63 characters.') : '';
}

/** Refuses an address that is taken or no device address at home, before anything is written (HW-65, HW-66). */
export async function reserveIp(
  mac: string,
  ip: string,
  name: string,
  existingId: string | null,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const macUpper = mac.trim().toUpperCase();
  const rawName = name.trim();
  const v: Record<string, unknown> = { mac: macUpper, ip: ip.trim() };
  const nameLooksLikeMac = isMac(macUpper) && hexOnly(rawName) === hexOnly(macUpper);
  // Often the name the device gives itself: shortened instead of refused (over 63 characters stops dnsmasq, HW-88).
  const hn = nameLooksLikeMac ? '' : asHostname(asHostname(rawName).slice(0, 63));
  if (hn) v.name = hn;

  let targetId = existingId;
  if (!targetId) {
    const existing = await loadReservations(client).catch((e: unknown): Reservation[] => {
      noUciIfMissing(e); // no dhcp config yet; any other failure refuses the write
      return [];
    });
    targetId = existing.find((r) => r.mac.toUpperCase() === macUpper)?.id ?? null;
  }
  const bad = await deviceAddressProblem(ip.trim(), macUpper, client);
  if (bad) throw new Error(bad);
  const holder = await addressHolder(ip.trim(), macUpper, targetId, client);
  if (holder) throw new Error(tr('address.taken', '{ip} already belongs to "{name}"', { ip: ip.trim(), name: holder }));
  if (targetId) {
    // Updating an existing host: leave `mac` alone, it may be a list of several addresses (C-67).
    delete v.mac;
    await client.uciSet('dhcp', targetId, v);
  } else await client.uciAdd('dhcp', 'host', undefined, v);
  await applyWithVerifiedConfirm({ client, configs: ['dhcp'] });
}

/** "Add static device": a device that already has a static IP is named, not silently moved to the new address (HW-66). */
export async function addStaticDevice(
  mac: string,
  ip: string,
  name: string,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const problem = deviceNameProblem(name);
  if (problem) throw new Error(problem);
  const known = (await loadReservations(client)).find((r) => r.mac === mac.trim().toUpperCase() && r.ip);
  if (known) {
    throw new Error(
      tr('address.deviceHasStatic', '"{name}" already has the static IP {ip}. Change it in the Devices list.', {
        name: known.name || known.mac,
        ip: known.ip
      })
    );
  }
  await reserveIp(mac, ip, name, null, client);
}

/** Host options that belong to the reserved address and go with it (`dns` only works with an `ip`). */
const ADDRESS_OPTS = ['ip', 'dns'] as const;

/**
 * Delete static IP (HW-20): removes only the reserved address. The host entry is deleted only when it
 * holds nothing else but its MAC; a name (or any other setting) keeps it.
 */
export async function removeReservation(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const s = (await getUciConfig('dhcp', client))[id];
  const others = s
    ? Object.keys(s).filter((k) => !k.startsWith('.') && k !== 'mac' && !(ADDRESS_OPTS as readonly string[]).includes(k))
    : [];
  if (s && others.length) {
    for (const k of ADDRESS_OPTS) if (s[k] !== undefined) await client.uciDelete('dhcp', id, k);
  } else {
    await client.uciDelete('dhcp', id);
  }
  await applyWithVerifiedConfirm({ client, configs: ['dhcp'] });
}

/** Saves a device name. Returns what the person should know: a name saved differently than typed, or used twice. */
export async function renameDevice(
  mac: string,
  name: string,
  existingId: string | null,
  client: UbusClient = defaultUbusClient
): Promise<string> {
  const problem = deviceNameProblem(name);
  if (problem) throw new Error(problem);
  const hn = asHostname(name);
  // Nothing to change: the router answers an apply without changes with an error (HW-73).
  if (existingId ? text((await getUciConfig('dhcp', client))[existingId]?.name) === hn : !hn) return '';
  if (existingId && hn) await client.uciSet('dhcp', existingId, { name: hn });
  else if (existingId) {
    // Name cleared (HW-20 rule): drop the option; drop the entry once it holds nothing but its MAC.
    const s = (await getUciConfig('dhcp', client))[existingId];
    const others = s ? Object.keys(s).filter((k) => !k.startsWith('.') && k !== 'mac' && k !== 'name') : [];
    if (s && others.length) {
      if (s.name !== undefined) await client.uciDelete('dhcp', existingId, 'name');
    } else if (s) await client.uciDelete('dhcp', existingId);
  } else if (hn) await client.uciAdd('dhcp', 'host', undefined, { mac: mac.toUpperCase(), name: hn });
  await applyWithVerifiedConfirm({ client, configs: ['dhcp'] });
  if (!hn) return '';
  const twin = (await loadReservations(client).catch(() => [])).find(
    (r) => r.name?.toLowerCase() === hn.toLowerCase() && r.mac !== mac.trim().toUpperCase()
  );
  return [
    hn === name.trim() ? '' : tr('deviceName.savedAs', 'Saved as "{name}".', { name: hn }),
    twin ? tr('deviceName.usedTwice', '"{name}" is also the name of {mac}.', { name: hn, mac: twin.mac }) : ''
  ]
    .filter(Boolean)
    .join(' ');
}

export async function setBlocked(
  mac: string,
  name: string,
  blocked: boolean,
  existingId: string | null,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  if (blocked) {
    const v = internetRule(`${BLOCK_PREFIX} ${name}`, mac, await loadUpstreamZone(client));
    // Re-check the router: a stale or failed device list must not add a second Block rule (C-67).
    const current = existingId ?? (await loadBlockRules(client)).find((r) => r.mac === mac.toUpperCase())?.id ?? null;
    if (current) await client.uciSet('firewall', current, v);
    else await client.uciAdd('firewall', 'rule', undefined, v);
  } else if (existingId) {
    await client.uciDelete('firewall', existingId);
  }
  await applyDeviceCut(client);
}

async function execOnce(command: string, params: string[], client: UbusClient = defaultUbusClient): Promise<void> {
  await execOk(command, params, {}, client);
}

/** Bridge device of the LAN interface (`br-lan` unless the user renamed/moved it). */
export async function lanDevice(client: UbusClient): Promise<string> {
  try {
    const st = await client.call<{ l3_device?: string; device?: string }>('network.interface.lan', 'status', {}, { retries: 0 });
    const dev = text(st?.l3_device || st?.device);
    if (/^[A-Za-z0-9_.:-]{1,15}$/.test(dev)) return dev;
  } catch { /* fall back */ }
  return 'br-lan';
}

export async function wake(mac: string, iface = '', client: UbusClient = defaultUbusClient): Promise<void> {
  const m = mac.trim().toUpperCase();
  if (!isMac(m)) throw new Error(tr('devices.invalidMacAddress', 'Invalid MAC address'));
  const dev = iface || (await lanDevice(client));
  // Runs through the router's helper (runHelper.ts), which accepts exactly this form.
  try {
    await execOnce('/usr/bin/etherwake', ['-i', dev, m], client);
  } catch {
    await execOnce('/usr/bin/ether-wake', ['-i', dev, m], client);
  }
}

export async function kickClient(ifname: string, mac: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await kickWifiClient(ifname, mac, client);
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
