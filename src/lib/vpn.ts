// VPN: WireGuard (server wizard, peer QR/keys, live telemetry, client), OpenVPN, and PBR policy routing.
import { defaultUbusClient, firewallApply, type UbusClient } from './ubus';
import { applyWithVerifiedConfirm } from './confirm';
import { stageWanZone } from './firewall';
import { generateWgKeypair } from './wgKeys';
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
    const r = await client.call<any>('file', 'exec', { command: '/usr/bin/wg', params: ['show', 'all', 'dump'] }, { retries: 0 }).catch(() =>
      client.call<any>('file', 'exec', { command: 'wg', params: ['show', 'all', 'dump'] }, { retries: 0 })
    );
    const out = String(r?.stdout ?? '');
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
  const [net, dump] = await Promise.all([
    client.call<any>('uci', 'get', { config: 'network' }),
    readWgDump(client)
  ]);
  const values = net?.values ?? net ?? {};
  const wg: WgIface[] = [];
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] === 'interface' && s.proto === 'wireguard') {
      wg.push({
        id, name: id, role: 'server', disabled: truthy(s.disabled),
        addresses: toArr(s.addresses), listenPort: String(s.listen_port ?? ''),
        publicKey: dump.get(id)?.ifacePub, peers: []
      });
    }
  }
  for (const [id, s] of Object.entries<any>(values)) {
    const t = String(s?.['.type'] ?? '');
    if (!t.startsWith('wireguard_')) continue;
    const parent = wg.find((w) => w.name === t.slice('wireguard_'.length));
    if (parent) {
      const endpoint = s.endpoint_host ? `${s.endpoint_host}:${s.endpoint_port ?? '51820'}` : '';
      const live = dump.get(parent.name)?.peers.get(String(s.public_key ?? ''));
      parent.peers.push({
        id, description: s.description ?? '', publicKey: s.public_key ?? '',
        endpoint, allowedIps: toArr(s.allowed_ips),
        lastHandshake: live?.hs, rxBytes: live?.rx, txBytes: live?.tx
      });
    }
  }
  for (const w of wg) if (w.peers.some((p) => p.endpoint)) w.role = 'client';

  let ovpn: OvpnInstance[] = [];
  try {
    const o = await client.call<any>('uci', 'get', { config: 'openvpn' });
    const ov = o?.values ?? {};
    for (const [id, s] of Object.entries<any>(ov)) {
      if (s?.['.type'] !== 'openvpn') continue;
      const role: Role = truthy(s.client) || s.config ? 'client' : s.server || s.server_bridge ? 'server' : 'unknown';
      ovpn.push({ id, name: s.name || id, role, enabled: s.enabled !== '0' });
    }
  } catch { /* openvpn not installed */ }

  let pbrInstalled = false;
  const pbrPolicies: PbrPolicy[] = [];
  try {
    const p = await client.uciGet('pbr');
    pbrInstalled = true;
    const pv = (p as any)?.values ?? {};
    for (const [id, s] of Object.entries<any>(pv)) {
      if (s?.['.type'] !== 'policy') continue;
      pbrPolicies.push({
        id, name: String(s.name || id), srcAddr: String(s.src_addr || ''),
        iface: String(s.interface || 'wan'), enabled: s.enabled !== '0'
      });
    }
  } catch { /* pbr not installed */ }

  return { wg, ovpn, pbrInstalled, pbrPolicies };
}

/** Guided WireGuard server setup: creates wg0, generates keys, joins lan zone & opens UDP port. */
export async function createWgServer(
  subnet = '10.66.66.1/24',
  listenPort = '51820',
  client: UbusClient = defaultUbusClient
): Promise<{ publicKey: string }> {
  const { privateKey, publicKey } = generateWgKeypair();
  await client.uciAdd('network', 'interface', 'wg0', {
    proto: 'wireguard',
    private_key: privateKey,
    listen_port: listenPort,
    addresses: [subnet]
  });
  // Add wg0 to lan firewall zone so VPN clients reach home devices & internet.
  const fw = ((await client.uciGet('firewall')) as any)?.values ?? {};
  for (const [id, s] of Object.entries<any>(fw)) {
    if (s?.['.type'] === 'zone' && s.name === 'lan') {
      const cur = toArr(s.network);
      if (!cur.includes('wg0')) await client.uciSet('firewall', id, { network: [...cur, 'wg0'] });
      break;
    }
  }
  await client.uciAdd('firewall', 'rule', undefined, {
    name: 'Allow-WireGuard-wg0',
    src: 'wan',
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
    `DNS = ${opts.dns || '1.1.1.1'}`,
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
  if (!isIfname(ifaceName)) throw new Error('Invalid WireGuard interface name.');
  if (!WG_KEY_RE.test(publicKey.trim())) throw new Error('That is not a valid WireGuard public key (44 characters, base64).');
  if (!isCidr4(allowedIp.trim())) throw new Error('Enter the device address as IPv4 with a prefix, e.g. 10.66.66.2/32.');
  const net = await client.call<{ values?: Record<string, { '.type'?: string; allowed_ips?: unknown }> }>('uci', 'get', { config: 'network' });
  const taken = Object.values(net?.values ?? {}).some(
    (s) => s?.['.type'] === `wireguard_${ifaceName}` && (Array.isArray(s.allowed_ips) ? s.allowed_ips : [s.allowed_ips]).map(String).includes(allowedIp.trim())
  );
  if (taken) throw new Error(`${allowedIp.trim()} is already used by another device on this VPN.`);
  await client.uciAdd('network', `wireguard_${ifaceName}`, undefined, {
    description, public_key: publicKey, allowed_ips: [allowedIp], route_allowed_ips: '1'
  });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await bounceWgInterface(ifaceName, client);
}
export async function deletePeer(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const cur = await client.uciGet('network', id).catch(() => null);
  const vals = (cur as any)?.values ?? cur ?? {};
  const secType = typeof vals?.['.type'] === 'string' ? vals['.type'] : '';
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

export async function addOvpnClient(name: string, ovpnText: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const file = `/etc/openvpn/${slug(name)}.ovpn`;
  await client.call('file', 'write', { path: file, data: ovpnText, mode: 384 });
  await client.uciAdd('openvpn', 'openvpn', slug(name), { enabled: '1', config: file });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
}

export async function addWgClient(name: string, wgQuick: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const get = (re: RegExp) => (wgQuick.match(re)?.[1] ?? '').trim();
  const privateKey = get(/PrivateKey\s*=\s*(.+)/i);
  const address = get(/Address\s*=\s*(.+)/i);
  const publicKey = get(/PublicKey\s*=\s*(.+)/i);
  const endpoint = get(/Endpoint\s*=\s*(.+)/i);
  const allowed = get(/AllowedIPs\s*=\s*(.+)/i) || '0.0.0.0/0';
  if (!privateKey || !publicKey) throw new Error('Not a valid WireGuard config');
  const ifn = `vpnc_${slug(name)}`.slice(0, 15);
  const cut = endpoint.lastIndexOf(':');
  const host = (cut > 0 ? endpoint.slice(0, cut) : endpoint).replace(/^\[|\]$/g, '');
  const port = cut > 0 ? endpoint.slice(cut + 1) : '';
  await client.uciAdd('network', 'interface', ifn, {
    proto: 'wireguard',
    private_key: privateKey,
    addresses: address.split(',').map((s) => s.trim()).filter(Boolean)
  });
  await client.uciAdd('network', `wireguard_${ifn}`, undefined, {
    description: name,
    public_key: publicKey,
    endpoint_host: host || '',
    endpoint_port: port || '51820',
    allowed_ips: allowed.split(',').map((s) => s.trim()).filter(Boolean),
    route_allowed_ips: '1',
    persistent_keepalive: '25'
  });
  await stageWanZone(ifn, true, client);
  await firewallApply(false, 120, client);
  await client.call(`network.interface.${ifn}`, 'up', {}, { retries: 0 }).catch(() => {});
}

export async function deleteWgClient(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const net = await client.call<any>('uci', 'get', { config: 'network' });
  const values = net?.values ?? net ?? {};
  for (const [sid, s] of Object.entries<any>(values)) {
    if (s?.['.type'] === `wireguard_${id}`) await client.uciDelete('network', sid);
  }
  await client.uciDelete('network', id);
  await stageWanZone(id, false, client);
  await firewallApply(false, 120, client);
}

export async function addPbrPolicy(
  name: string,
  srcAddr: string,
  iface: string,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  await client.uciAdd('pbr', 'policy', undefined, { name, src_addr: srcAddr, interface: iface, enabled: '1' });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await client.call('rc', 'init', { name: 'pbr', action: 'restart' }).catch(() => {});
}

export async function deletePbrPolicy(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciDelete('pbr', id);
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await client.call('rc', 'init', { name: 'pbr', action: 'restart' }).catch(() => {});
}
