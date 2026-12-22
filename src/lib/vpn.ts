// VPN: WireGuard (server wizard, peer QR/keys, live telemetry, client), OpenVPN, and PBR policy routing.
import { tr } from './i18n';
import { DEFAULT_CLIENT_DNS, WG_DEFAULT_SUBNET } from './defaults';
import { defaultUbusClient, firewallApply, type UbusClient } from './ubus';
import { getUciConfig, getUciSection, noUci, optStr, type UciSection } from './schemas';
import { execFile } from './exec';
import { applyWithVerifiedConfirm } from './confirm';
import { stageWanZone, resolveWanZoneName } from './firewall';
import { generateWgKeypair } from './wgKeys';
import { stageKillSwitchOffFor } from './wgKillSwitch';
import { ip4ToInt, isCidr4, isIfname } from './validate';

const truthy = (v: unknown) => v === '1' || v === 1 || v === true;
function toArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}
function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'vpn';
}

export type Role = 'server' | 'client' | 'unknown';

export interface WgPeer {
  id: string;
  description: string;
  publicKey: string;
  endpoint: string;
  allowedIps: string[];
  lastHandshake?: number | undefined;
  rxBytes?: number | undefined;
  txBytes?: number | undefined;
}
export interface WgIface {
  id: string;
  name: string;
  role: Role;
  disabled: boolean;
  addresses: string[];
  listenPort: string;
  publicKey?: string | undefined;
  peers: WgPeer[];
}
export interface OvpnInstance { id: string; name: string; role: Role; enabled: boolean; }
export interface PbrPolicy { id: string; name: string; srcAddr: string; iface: string; enabled: boolean; }

export interface VpnState {
  wg: WgIface[];
  ovpn: OvpnInstance[];
  pbrInstalled: boolean;
  pbrPolicies: PbrPolicy[];
}

type WgDumpIface = { ifacePub?: string; peers: Map<string, { hs: number; rx: number; tx: number }> };

async function readWgDump(client: UbusClient = defaultUbusClient): Promise<Map<string, WgDumpIface>> {
  const map = new Map<string, WgDumpIface>();
  try {
    // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","file","exec",{"command":"/usr/bin/wg","params":["show","all","dump"]}]}'
    const dump = ['show', 'all', 'dump'];
    const r = await execFile('/usr/bin/wg', dump, { retries: 0 }, client).catch(() => execFile('wg', dump, { retries: 0 }, client));
    const out = r.stdout;
    for (const line of out.split('\n')) {
      const cols = line.split('\t');
      if (cols.length === 5) {
        // cols.length is checked (5 or >=8) in each branch below, so the indexes used are in range.
        // interface line: iface, priv, pub, port, fwmark
        const cur: WgDumpIface = map.get(cols[0]!) ?? { peers: new Map() };
        cur.ifacePub = cols[2]!;
        map.set(cols[0]!, cur);
      } else if (cols.length >= 8) {
        // peer line: iface, pub, psk, endpoint, allowed, latest_hs, rx, tx
        const cur: WgDumpIface = map.get(cols[0]!) ?? { peers: new Map() };
        cur.peers.set(cols[1]!, { hs: Number(cols[5]!) || 0, rx: Number(cols[6]!) || 0, tx: Number(cols[7]!) || 0 });
        map.set(cols[0]!, cur);
      }
    }
  } catch { /* wg dump optional */ }
  return map;
}

export async function loadVpn(client: UbusClient = defaultUbusClient): Promise<VpnState> {
  const [values, dump] = await Promise.all([
    getUciConfig('network', client),
    readWgDump(client)
  ]);
  const wg: WgIface[] = [];
  for (const [id, s] of Object.entries(values)) {
    if (s['.type'] === 'interface' && s.proto === 'wireguard') {
      wg.push({
        id, name: id, role: 'server', disabled: truthy(s.disabled),
        addresses: toArr(s.addresses), listenPort: String(s.listen_port ?? ''),
        publicKey: dump.get(id)?.ifacePub, peers: []
      });
    }
  }
  for (const [id, s] of Object.entries(values)) {
    const t = String(s['.type'] ?? '');
    if (!t.startsWith('wireguard_')) continue;
    const parent = wg.find((w) => w.name === t.slice('wireguard_'.length));
    if (parent) {
      const endpoint = s.endpoint_host ? `${optStr(s.endpoint_host)}:${optStr(s.endpoint_port, '51820')}` : '';
      const live = dump.get(parent.name)?.peers.get(String(s.public_key ?? ''));
      parent.peers.push({
        id, description: optStr(s.description), publicKey: optStr(s.public_key),
        endpoint, allowedIps: toArr(s.allowed_ips),
        lastHandshake: live?.hs, rxBytes: live?.rx, txBytes: live?.tx
      });
    }
  }
  for (const w of wg) if (w.peers.some((p) => p.endpoint)) w.role = 'client';

  const ovpn: OvpnInstance[] = [];
  try {
    const ov = await getUciConfig('openvpn', client);
    for (const [id, s] of Object.entries(ov)) {
      if (s['.type'] !== 'openvpn') continue;
      const role: Role = truthy(s.client) || s.config ? 'client' : s.server || s.server_bridge ? 'server' : 'unknown';
      ovpn.push({ id, name: optStr(s.name) || id, role, enabled: s.enabled !== '0' });
    }
  } catch { /* openvpn not installed */ }

  let pbrInstalled = false;
  const pbrPolicies: PbrPolicy[] = [];
  try {
    const pv = await getUciConfig('pbr', client);
    pbrInstalled = true;
    for (const [id, s] of Object.entries(pv)) {
      if (s['.type'] !== 'policy') continue;
      pbrPolicies.push({
        id, name: optStr(s.name) || id, srcAddr: optStr(s.src_addr),
        iface: optStr(s.interface) || 'wan', enabled: s.enabled !== '0'
      });
    }
  } catch { /* pbr not installed */ }

  return { wg, ovpn, pbrInstalled, pbrPolicies };
}

/** All sections of a config ({} when it does not exist). */
async function uciValues(config: string, client: UbusClient): Promise<Record<string, UciSection>> {
  return getUciConfig(config, client).catch(noUci);
}

/** Guided WireGuard server setup: creates wg0, generates keys, joins lan zone & opens UDP port. */
export async function createWgServer(
  subnet = WG_DEFAULT_SUBNET,
  listenPort = '51820',
  client: UbusClient = defaultUbusClient
): Promise<{ publicKey: string }> {
  const existing = await uciValues('network', client);
  if ('wg0' in existing) throw new Error(tr('vpn.anInterfaceNamedWg0Already', 'An interface named wg0 already exists; remove or rename it first.'));
  const { privateKey, publicKey } = generateWgKeypair();
  await client.uciAdd('network', 'interface', 'wg0', {
    proto: 'wireguard',
    private_key: privateKey,
    listen_port: listenPort,
    addresses: [subnet]
  });
  // Add wg0 to the LAN firewall zone (the zone holding the `lan` network, not just one named "lan")
  // and open the port on the real WAN zone (C-65: both were hardcoded).
  const fw = await uciValues('firewall', client);
  const zones = Object.entries(fw).filter(([, z]) => z?.['.type'] === 'zone');
  const lanZone = zones.find(([, z]) => toArr(z.network).includes('lan')) ?? zones.find(([, z]) => z.name === 'lan');
  if (lanZone && !toArr(lanZone[1].network).includes('wg0')) {
    await client.uciSet('firewall', lanZone[0], { network: [...toArr(lanZone[1].network), 'wg0'] });
  }
  const wanZone = await resolveWanZoneName(client);
  await client.uciAdd('firewall', 'rule', undefined, {
    name: 'Allow-WireGuard-wg0',
    src: wanZone,
    proto: 'udp',
    dest_port: listenPort,
    target: 'ACCEPT'
  });
  await firewallApply(false, 120, client);
  return { publicKey };
}

export function generatePeerConfig(opts: {
  clientPrivateKey: string;
  clientIp: string;
  serverPublicKey: string;
  endpointHost: string;
  listenPort: string;
  dns?: string;
}): string {
  return [
    '[Interface]',
    `PrivateKey = ${opts.clientPrivateKey}`,
    `Address = ${opts.clientIp}`,
    `DNS = ${opts.dns || DEFAULT_CLIENT_DNS}`,
    '',
    '[Peer]',
    `PublicKey = ${opts.serverPublicKey}`,
    `Endpoint = ${opts.endpointHost}:${opts.listenPort || '51820'}`,
    'AllowedIPs = 0.0.0.0/0, ::/0',
    'PersistentKeepalive = 25'
  ].join('\n');
}

async function bounceWgInterface(ifaceName: string, client: UbusClient = defaultUbusClient): Promise<void> {
  if (!ifaceName) return;
  await client.call(`network.interface.${ifaceName}`, 'down', {}, { retries: 0 }).catch(() => {});
  await client.call(`network.interface.${ifaceName}`, 'up', {}, { retries: 0 }).catch(() => {});
}

export async function setWgEnabled(id: string, enabled: boolean, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciSet('network', id, { disabled: enabled ? '0' : '1' });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await client.call(`network.interface.${id}`, enabled ? 'up' : 'down', {}, { retries: 0 }).catch(() => {});
}
const WG_KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const intToIp4 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

/**
 * Lowest host address in the server's subnet that neither the server nor any peer uses, as a /32
 * (C-65: `peers.length + 2` reused a live peer's address after a deletion). '' when the subnet is full.
 */
export function nextFreePeerIp(serverCidr: string, peers: Pick<WgPeer, 'allowedIps'>[]): string {
  if (!isCidr4(serverCidr)) return '';
  const [addr = '', bits = '32'] = serverCidr.split('/');
  const prefix = Number(bits);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const net = (ip4ToInt(addr) & mask) >>> 0;
  const broadcast = (net | (~mask >>> 0)) >>> 0;
  const used = new Set<number>([ip4ToInt(addr)]);
  for (const p of peers) for (const a of p.allowedIps) {
    const [ip = '', b = '32'] = a.split('/');
    if (b === '32' && isCidr4(`${ip}/32`)) used.add(ip4ToInt(ip));
  }
  for (let n = net + 1; n < broadcast; n++) if (!used.has(n)) return `${intToIp4(n)}/32`;
  return '';
}

export async function addPeer(
  ifaceName: string,
  description: string,
  publicKey: string,
  allowedIp: string,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  // Validated here, not only in the screen (C-65).
  if (!isIfname(ifaceName)) throw new Error(tr('vpn.invalidWireguardInterfaceName', 'Invalid WireGuard interface name.'));
  if (!WG_KEY_RE.test(publicKey.trim())) throw new Error(tr('vpn.thatIsNotAValid', 'That is not a valid WireGuard public key (44 characters, base64).'));
  if (!isCidr4(allowedIp.trim())) throw new Error(tr('vpn.enterTheDeviceAddressAs', 'Enter the device address as IPv4 with a prefix, e.g. 10.66.66.2/32.'));
  const net = await getUciConfig('network', client);
  const taken = Object.values(net).some(
    (s) => s['.type'] === `wireguard_${ifaceName}` && (Array.isArray(s.allowed_ips) ? s.allowed_ips : [s.allowed_ips]).map(String).includes(allowedIp.trim())
  );
  if (taken) throw new Error(tr('vpn.isAlreadyUsedByAnother', '{v} is already used by another device on this VPN.', { v: allowedIp.trim() }));
  await client.uciAdd('network', `wireguard_${ifaceName}`, undefined, {
    description, public_key: publicKey, allowed_ips: [allowedIp], route_allowed_ips: '1'
  });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await bounceWgInterface(ifaceName, client);
}
export async function deletePeer(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const vals = await getUciSection('network', id, client).catch(() => null);
  const secType = vals?.['.type'] ?? '';
  const ifaceName = secType.startsWith('wireguard_') ? secType.slice('wireguard_'.length) : '';
  await client.uciDelete('network', id);
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await bounceWgInterface(ifaceName, client);
}

export async function setOvpnEnabled(id: string, enabled: boolean, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciSet('openvpn', id, { enabled: enabled ? '1' : '0' });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
}
export async function deleteOvpn(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciDelete('openvpn', id);
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
}

/** `base`, or `base_2`, `base_3`... (kept within `max` characters) so a new import never overwrites an existing one. */
export function uniqueSlug(base: string, taken: Set<string>, max = 64): string {
  let n = 1;
  let cand = base.slice(0, max);
  while (taken.has(cand)) {
    n += 1;
    const suffix = `_${n}`;
    cand = base.slice(0, max - suffix.length) + suffix;
  }
  return cand;
}

export async function addOvpnClient(name: string, ovpnText: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const ov = await uciValues('openvpn', client);
  const takenIds = new Set<string>(Object.keys(ov));
  const takenFiles = new Set<string>(Object.values(ov).map((s) => String(s?.config ?? '')));
  let id = uniqueSlug(slug(name), takenIds);
  while (takenFiles.has(`/etc/openvpn/${id}.ovpn`)) id = uniqueSlug(id, new Set([id]));
  const file = `/etc/openvpn/${id}.ovpn`;
  await client.call('file', 'write', { path: file, data: ovpnText, mode: 384 });
  await client.uciAdd('openvpn', 'openvpn', id, { enabled: '1', config: file });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
}

export interface WgQuickPeer { publicKey: string; presharedKey: string; endpoint: string; allowed: string; keepalive: string; }
export interface WgQuick { privateKey: string; addresses: string[]; dns: string[]; peers: WgQuickPeer[]; }

/** Parse a wg-quick file: every [Peer] block (not just the first), PresharedKey and DNS included (C-65). */
export function parseWgQuick(text: string): WgQuick {
  const out: WgQuick = { privateKey: '', addresses: [], dns: [], peers: [] };
  let section = '';
  let peer: WgQuickPeer | null = null;
  const list = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const sec = line.match(/^\[(\w+)\]$/);
    if (sec) {
      section = sec[1]!.toLowerCase();
      if (section === 'peer') { peer = { publicKey: '', presharedKey: '', endpoint: '', allowed: '', keepalive: '' }; out.peers.push(peer); }
      continue;
    }
    const kv = line.match(/^(\w+)\s*=\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const val = kv[2]!.trim();
    if (section === 'interface') {
      if (key === 'privatekey') out.privateKey = val;
      else if (key === 'address') out.addresses.push(...list(val));
      else if (key === 'dns') out.dns.push(...list(val));
    } else if (section === 'peer' && peer) {
      if (key === 'publickey') peer.publicKey = val;
      else if (key === 'presharedkey') peer.presharedKey = val;
      else if (key === 'endpoint') peer.endpoint = val;
      else if (key === 'allowedips') peer.allowed = peer.allowed ? `${peer.allowed},${val}` : val;
      else if (key === 'persistentkeepalive') peer.keepalive = val;
    }
  }
  return out;
}

export async function addWgClient(name: string, wgQuick: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const cfg = parseWgQuick(wgQuick);
  const peers = cfg.peers.filter((p) => p.publicKey);
  if (!cfg.privateKey || !peers.length) throw new Error(tr('vpn.notAValidWireguardConfig', 'Not a valid WireGuard config'));
  const net = await uciValues('network', client);
  const base = `vpnc_${slug(name)}`;
  let ifn = uniqueSlug(base, new Set(Object.keys(net)), 15);
  if (ifn.length > 15) ifn = ifn.slice(0, 15);
  const ifaceVals: Record<string, unknown> = { proto: 'wireguard', private_key: cfg.privateKey, addresses: cfg.addresses };
  if (cfg.dns.length) ifaceVals.dns = cfg.dns;
  await client.uciAdd('network', 'interface', ifn, ifaceVals);
  for (const [i, p] of peers.entries()) {
    const cut = p.endpoint.lastIndexOf(':');
    const host = (cut > 0 ? p.endpoint.slice(0, cut) : p.endpoint).replace(/^\[|\]$/g, '');
    const port = cut > 0 ? p.endpoint.slice(cut + 1) : '';
    const vals: Record<string, unknown> = {
      description: peers.length > 1 ? `${name} ${i + 1}` : name,
      public_key: p.publicKey,
      endpoint_host: host || '',
      endpoint_port: port || '51820',
      allowed_ips: (p.allowed || '0.0.0.0/0').split(',').map((x) => x.trim()).filter(Boolean),
      route_allowed_ips: '1',
      persistent_keepalive: p.keepalive || '25'
    };
    if (p.presharedKey) vals.preshared_key = p.presharedKey;
    await client.uciAdd('network', `wireguard_${ifn}`, undefined, vals);
  }
  await stageWanZone(ifn, true, client);
  await firewallApply(false, 120, client);
  await client.call(`network.interface.${ifn}`, 'up', {}, { retries: 0 }).catch(() => {});
}

export async function deleteWgClient(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const values = await getUciConfig('network', client);
  // U-TD12: a kill switch guarding this tunnel goes with it (its rules would otherwise block the LAN for good).
  const ksConfigs = await stageKillSwitchOffFor(id, client);
  for (const [sid, s] of Object.entries(values)) {
    if (s['.type'] === `wireguard_${id}`) await client.uciDelete('network', sid);
  }
  await client.uciDelete('network', id);
  await stageWanZone(id, false, client);
  await firewallApply(false, 120, client, ksConfigs);
}

/** The policies are saved either way; a failed restart is reported so the UI does not claim they are active (C-69). */
async function restartPbr(client: UbusClient): Promise<void> {
  try {
    await client.call('rc', 'init', { name: 'pbr', action: 'restart' });
  } catch (e) {
    throw Object.assign(new Error(tr('vpn.policyRoutingWasSavedBut', 'Policy routing was saved but the pbr service did not restart: {e}', { e: e instanceof Error ? e.message : String(e) })), { cause: e });
  }
}

export async function addPbrPolicy(
  name: string,
  srcAddr: string,
  iface: string,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  await client.uciAdd('pbr', 'policy', undefined, { name, src_addr: srcAddr, interface: iface, enabled: '1' });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await restartPbr(client);
}

export async function deletePbrPolicy(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciDelete('pbr', id);
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await restartPbr(client);
}
