// VPN: WireGuard (server wizard, peer QR/keys, live telemetry, client), OpenVPN, and PBR policy routing.
import { tr } from './i18n';
import { DEFAULT_CLIENT_DNS, TIMEOUT_MS, WG_DEFAULT_SUBNET } from './defaults';
import { pollUntil } from './poll';
import { defaultUbusClient, firewallApply, type UbusClient } from './ubus';
import { FileStat, InterfaceDump, ServiceList, callChecked, getUciConfig, getUciSection, noUci, optStr, type UciSection } from './schemas';
import { parseAddressing } from './controlPlacement';
import { execFile, type ExecResult } from './exec';
import { statExists } from './capabilities';
import { applyWithVerifiedConfirm } from './confirm';
import { stageDmzLast, stageWanZone, resolveWanZoneName } from './firewall';
import { portSpan } from './dmzRules';
import { generateWgKeypair } from './wgKeys';
import { refusedOvpnOptions } from './ovpnImport';
import { stageKillSwitchOffFor } from './wgKillSwitch';
import { tunnelRangeProblem, vpnServerProblem } from './addressRules';
import { ip4ToInt, isCidr4, isCidr6, isHostnameOrIp, isIfname, isIntIn, isIpv4, isIpv6 } from './validate';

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
  /** Live state from netifd (HW-33): up, or why not (e.g. NO_DEVICE without WireGuard support). */
  up?: boolean;
  errorCode?: string;
}
export interface OvpnInstance { id: string; name: string; role: Role; enabled: boolean; }
export interface PbrPolicy { id: string; name: string; srcAddr: string; iface: string; enabled: boolean; }

export interface VpnState {
  wg: WgIface[];
  ovpn: OvpnInstance[];
  pbrInstalled: boolean;
  pbrPolicies: PbrPolicy[];
  /** HW-47: pbr's own switch (`pbr.<pbr section>.enabled`); stock pbr ships '0', so rules do nothing. */
  pbrEnabled?: boolean;
  /** HW-47: pbr's `uplink_interface` ('wan' when unset, pbr's own default). */
  pbrUplink?: string;
  /** HW-47: network interfaces holding an IPv4 default route right now (the live uplink(s)). */
  uplinks?: string[];
  /** netifd can run WireGuard interfaces now (wgSupport === 'ready', HW-33). */
  wgSupported: boolean;
  /** HW-34: installed but netifd has not loaded it yet ('needs-restart'), or not installed. */
  wgSupport: WgSupport;
}

/**
 * HW-34 (VERIFIED 25.12.7): netifd loads protocol handlers only when it starts, so after installing
 * wireguard-tools `network get_proto_handlers` has no `wireguard` and every new tunnel stays at
 * proto none / NO_DEVICE until `network restart`.
 */
export type WgSupport = 'missing' | 'needs-restart' | 'ready';

/**
 * netifd's WireGuard protocol handler, shipped by wireguard-tools (with /usr/bin/wg; it pulls in
 * kmod-wireguard). VERIFIED on 25.12.7 (`apk info -L wireguard-tools`). Without it a `proto
 * wireguard` interface never comes up (netifd: proto none, NO_DEVICE).
 */
export const WG_PROTO_HANDLER = '/lib/netifd/proto/wireguard.sh';
export const WG_PACKAGE = 'wireguard-tools';

async function wgSupport(client: UbusClient): Promise<WgSupport> {
  try {
    const r = await callChecked(FileStat, 'file', 'stat', { path: WG_PROTO_HANDLER }, { retries: 0 }, client);
    if (!(r.type || r.size != null || r.inode != null)) return 'missing';
  } catch {
    return 'missing';
  }
  try {
    const h = await client.call<Record<string, unknown>>('network', 'get_proto_handlers', {}, { retries: 0 });
    return h && typeof h === 'object' && !('wireguard' in h) ? 'needs-restart' : 'ready';
  } catch {
    return 'ready'; // cannot tell: the handler file is there
  }
}

/** Throws the plain reason when this router cannot run a WireGuard interface yet (HW-33/HW-34). */
async function requireWg(client: UbusClient): Promise<void> {
  const st = await wgSupport(client);
  if (st === 'missing') throw new Error(tr('vpn.wgNotInstalled', 'WireGuard is not installed on this router. Install {pkg} from Software first.', { pkg: WG_PACKAGE }));
  if (st === 'needs-restart') throw new Error(tr('vpn.wgNeedsRestart', 'WireGuard is installed, but the router\'s network service has to restart once before it can use it.'));
}

/** The connection types netifd has loaded; null = cannot tell. */
const loadedProtocols = (client: UbusClient): Promise<string[] | null> =>
  client
    .call<Record<string, unknown>>('network', 'get_proto_handlers', {}, { retries: 0 })
    .then((h) => (h && typeof h === 'object' ? Object.keys(h) : null))
    .catch(() => null);

/**
 * HW-34: restarts netifd so it loads newly installed protocol handlers. Every link drops (Wi-Fi, the uplink, this
 * page) and comes back by itself; resolves once the router answers again with the handler loaded.
 * HW-143 (seen once on 25.12.7): netifd can come back without a handler it had before. Without `dhcp` the uplink then
 * says "up" and has no address. So the handlers are compared, and one more restart loads them.
 */
export async function restartNetworkService(
  client: UbusClient = defaultUbusClient,
  opts: { budgetMs?: number; stepMs?: number } = {}
): Promise<boolean> {
  const before = (await loadedProtocols(client)) ?? [];
  let lost: string[] = [];
  for (let round = 0; round < 2; round++) {
    await client.call('network', 'restart', {}, { retries: 0, timeoutMs: TIMEOUT_MS.networkRestartCall }).catch(() => {});
    let short = 0; // netifd may still be loading: only the same gap three times in a row counts
    const ready = await pollUntil(
      async () => {
        if ((await wgSupport(client)) !== 'ready') return false;
        const now = await loadedProtocols(client);
        if (!now) return false;
        lost = before.filter((p) => !now.includes(p));
        return !lost.length || ++short >= 3;
      },
      opts.budgetMs ?? TIMEOUT_MS.networkRestartBack,
      opts.stepMs ?? 3_000
    );
    if (!lost.length) return ready;
  }
  throw new Error(
    tr(
      'vpn.protocolsLost',
      'The network service came back without {list}, so connections of this type have no address. Restart the router to repair it.',
      { list: lost.join(', ') }
    )
  );
}

type LiveIface = { up: boolean; errorCode: string };

/** Live netifd state per interface name, plus the interfaces holding an IPv4 default route (empty when the dump cannot be read). */
async function liveIfaces(client: UbusClient): Promise<{ ifaces: Map<string, LiveIface>; uplinks: string[] }> {
  const ifaces = new Map<string, LiveIface>();
  let uplinks: string[] = [];
  try {
    const d = await callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client);
    for (const i of d.interface) {
      if (!i.interface) continue;
      const code = (i as { errors?: { code?: unknown }[] }).errors?.[0]?.code;
      ifaces.set(i.interface, { up: i.up === true, errorCode: typeof code === 'string' ? code : '' });
    }
    // HW-47: route target 0.0.0.0 mask 0 on an up interface (R1: `wwan`, not `wan`).
    uplinks = parseAddressing(d).upstream.filter(isIfname);
  } catch { /* status is optional; the config still lists the servers */ }
  return { ifaces, uplinks };
}

type WgDumpIface = { ifacePub?: string; peers: Map<string, { hs: number; rx: number; tx: number }> };

/**
 * Secret-free WireGuard telemetry (VPN-05 / HW-194): uses public-key, latest-handshakes and transfer
 * instead of `wg show all dump`, whose column 1 carries the raw private key over /ubus.
 */
async function readWgDump(client: UbusClient = defaultUbusClient): Promise<Map<string, WgDumpIface>> {
  const map = new Map<string, WgDumpIface>();
  const runWg = (args: string[]) =>
    execFile('/usr/bin/wg', args, { retries: 0 }, client)
      .catch(() => execFile('wg', args, { retries: 0 }, client))
      .then((r) => (r.ok ? r.stdout : ''), () => '');
  const ensure = (iface: string): WgDumpIface => {
    const cur = map.get(iface) ?? { peers: new Map() };
    map.set(iface, cur);
    return cur;
  };
  try {
    const [pubs, shakes, xfers] = await Promise.all([
      runWg(['show', 'all', 'public-key']),
      runWg(['show', 'all', 'latest-handshakes']),
      runWg(['show', 'all', 'transfer'])
    ]);
    for (const line of pubs.split('\n')) {
      const [iface, pub] = line.trim().split(/\s+/);
      if (iface && pub) ensure(iface).ifacePub = pub;
    }
    for (const line of shakes.split('\n')) {
      const [iface, peerPub, hs] = line.trim().split(/\s+/);
      if (!iface || !peerPub) continue;
      const peers = ensure(iface).peers;
      const cur = peers.get(peerPub) ?? { hs: 0, rx: 0, tx: 0 };
      cur.hs = Number(hs) || 0;
      peers.set(peerPub, cur);
    }
    for (const line of xfers.split('\n')) {
      const [iface, peerPub, rx, tx] = line.trim().split(/\s+/);
      if (!iface || !peerPub) continue;
      const peers = ensure(iface).peers;
      const cur = peers.get(peerPub) ?? { hs: 0, rx: 0, tx: 0 };
      cur.rx = Number(rx) || 0;
      cur.tx = Number(tx) || 0;
      peers.set(peerPub, cur);
    }
  } catch { /* wg telemetry optional */ }
  return map;
}

/** pbr ships no binary of its own; its init script is the installed marker (UNVERIFIED on 25.12 HIL). */
export const PBR_INIT = '/etc/init.d/pbr';

export async function loadVpn(client: UbusClient = defaultUbusClient): Promise<VpnState> {
  const [values, dump, support, { ifaces: live, uplinks }] = await Promise.all([
    getUciConfig('network', client),
    readWgDump(client),
    wgSupport(client),
    liveIfaces(client)
  ]);
  const wg: WgIface[] = [];
  for (const [id, s] of Object.entries(values)) {
    if (s['.type'] === 'interface' && s.proto === 'wireguard') {
      wg.push({
        id, name: id, role: 'server', disabled: truthy(s.disabled),
        addresses: toArr(s.addresses), listenPort: String(s.listen_port ?? ''),
        publicKey: dump.get(id)?.ifacePub, peers: [],
        ...(live.has(id) ? { up: live.get(id)!.up, errorCode: live.get(id)!.errorCode } : {})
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
  let pbrEnabled = false;
  let pbrUplink = 'wan';
  const pbrPolicies: PbrPolicy[] = [];
  try {
    const pv = await getUciConfig('pbr', client);
    // apk keeps a changed /etc/config/pbr after `apk del pbr`: installed also needs pbr's init script.
    pbrInstalled = await statExists([PBR_INIT], client);
    const main = pbrMainSection(pv);
    if (main) {
      pbrEnabled = pv[main]!.enabled === '1';
      pbrUplink = optStr(pv[main]!.uplink_interface) || 'wan';
    }
    for (const [id, s] of Object.entries(pv)) {
      if (s['.type'] !== 'policy') continue;
      pbrPolicies.push({
        id, name: optStr(s.name) || id, srcAddr: optStr(s.src_addr),
        iface: optStr(s.interface) || 'wan', enabled: s.enabled !== '0'
      });
    }
  } catch { /* pbr not installed */ }

  return { wg, ovpn, pbrInstalled, pbrEnabled, pbrUplink, uplinks, pbrPolicies, wgSupported: support === 'ready', wgSupport: support };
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
  await requireWg(client);
  const existing = await uciValues('network', client);
  if ('wg0' in existing) throw new Error(tr('vpn.anInterfaceNamedWg0Already', 'An interface named wg0 already exists; remove or rename it first.'));
  const bad = await vpnServerProblem(subnet.trim(), client);
  if (bad) throw new Error(bad);
  // Add wg0 to the LAN firewall zone (the zone holding the `lan` network, not just one named "lan")
  // and open the port on the real WAN zone (C-65: both were hardcoded).
  // Check port clashes BEFORE staging wg0 so a refused setup leaves nothing staged.
  const fw = await uciValues('firewall', client);
  const wanZone = await resolveWanZoneName(client);
  const wantPort = Number(listenPort);
  const clash = Object.entries(fw).find(([, s]) => {
    if (s?.['.type'] !== 'redirect' || s.enabled === '0' || s.src !== wanZone || !s.src_dport) return false;
    const protos = toArr(s.proto).map((p) => p.toLowerCase());
    const usesUdp = !protos.length || protos.some((p) => p === 'udp' || p === 'all' || p === 'any' || p === 'tcpudp');
    if (!usesUdp) return false;
    const [from, to] = portSpan(String(s.src_dport));
    return wantPort >= from && wantPort <= to;
  });
  if (clash) {
    const label = optStr(clash[1].name) || clash[0];
    throw new Error(
      tr('vpn.portUsedByForward', 'UDP port {port} is already used by port forward "{name}". Choose another port or remove that forward first.', {
        port: listenPort,
        name: label
      })
    );
  }
  const { privateKey, publicKey } = generateWgKeypair();
  await client.uciAdd('network', 'interface', 'wg0', {
    proto: 'wireguard',
    private_key: privateKey,
    listen_port: listenPort,
    addresses: [subnet.trim()]
  });
  const zones = Object.entries(fw).filter(([, z]) => z?.['.type'] === 'zone');
  const lanZone = zones.find(([, z]) => toArr(z.network).includes('lan')) ?? zones.find(([, z]) => z.name === 'lan');
  if (lanZone && !toArr(lanZone[1].network).includes('wg0')) {
    await client.uciSet('firewall', lanZone[0], { network: [...toArr(lanZone[1].network), 'wg0'] });
  }
  await client.uciAdd('firewall', 'rule', undefined, {
    name: 'Allow-WireGuard-wg0',
    src: wanZone,
    proto: 'udp',
    dest_port: listenPort,
    target: 'ACCEPT'
  });
  await stageDmzLast(client);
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

async function readWgPublicKey(ifaceName: string, client: UbusClient = defaultUbusClient): Promise<string> {
  if (!isIfname(ifaceName)) return '';
  const map = await readWgDump(client);
  return map.get(ifaceName)?.ifacePub ?? '';
}

export async function waitForWgPublicKey(ifaceName: string, client: UbusClient = defaultUbusClient, budgetMs = 8_000): Promise<string> {
  let pub = '';
  await pollUntil(async () => {
    pub = await readWgPublicKey(ifaceName, client);
    return Boolean(pub);
  }, budgetMs, 500);
  return pub;
}

export { readWgPublicKey };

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
  const bad = await tunnelRangeProblem([allowedIp.trim()], (n) => n === ifaceName, client);
  if (bad) throw new Error(bad);
  await client.uciAdd('network', `wireguard_${ifaceName}`, undefined, {
    description, public_key: publicKey, allowed_ips: [allowedIp.trim()], route_allowed_ips: '1'
  });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await bounceWgInterface(ifaceName, client);
  await waitForWgPublicKey(ifaceName, client).catch(() => '');
}
export async function deletePeer(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const vals = await getUciSection('network', id, client).catch(() => null);
  const secType = vals?.['.type'] ?? '';
  const ifaceName = secType.startsWith('wireguard_') ? secType.slice('wireguard_'.length) : '';
  await client.uciDelete('network', id);
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await bounceWgInterface(ifaceName, client);
  await waitForWgPublicKey(ifaceName, client).catch(() => '');
}

/**
 * Removes a WireGuard server (HW-33): its devices, the interface, its entry in any firewall zone and
 * the `Allow-WireGuard-<name>` rule createWgServer opened. Applied with rollback (verified confirm).
 */
export async function deleteWgServer(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  if (!isIfname(id)) throw new Error(tr('vpn.invalidWireguardInterfaceName', 'Invalid WireGuard interface name.'));
  const net = await getUciConfig('network', client);
  if (net[id]?.['.type'] !== 'interface' || net[id]?.proto !== 'wireguard') {
    throw new Error(tr('vpn.notAWireguardServer', '{v} is not a WireGuard interface.', { v: id }));
  }
  for (const [sid, sec] of Object.entries(net)) if (sec['.type'] === `wireguard_${id}`) await client.uciDelete('network', sid);
  await client.uciDelete('network', id);
  const fw = await uciValues('firewall', client);
  for (const [sid, sec] of Object.entries(fw)) {
    if (sec['.type'] === 'zone' && toArr(sec.network).includes(id)) {
      const rest = toArr(sec.network).filter((n) => n !== id);
      if (rest.length) await client.uciSet('firewall', sid, { network: rest });
      else await client.uciDelete('firewall', sid, 'network');
    } else if (sec['.type'] === 'rule' && sec.name === `Allow-WireGuard-${id}`) {
      await client.uciDelete('firewall', sid);
    }
  }
  await stageDmzLast(client);
  await firewallApply(false, 120, client);
}

async function reloadOpenVpn(client: UbusClient): Promise<void> {
  // UNVERIFIED on live 25.12.7: confirm procd reloads/stops openvpn instances via rc.init.
  await client.call('rc', 'init', { name: 'openvpn', action: 'enable' }, { retries: 0 }).catch(() => {});
  await client.call('rc', 'init', { name: 'openvpn', action: 'restart' }, { retries: 0 }).catch(() => {});
}

export async function setOvpnEnabled(id: string, enabled: boolean, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciSet('openvpn', id, { enabled: enabled ? '1' : '0' });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await reloadOpenVpn(client);
}
export async function deleteOvpn(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciDelete('openvpn', id);
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await reloadOpenVpn(client);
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
  const refused = refusedOvpnOptions(ovpnText);
  if (refused.length) {
    throw new Error(
      tr('vpn.ovpnRefused', 'This .ovpn file was not added: it can run commands or write files on the router ({options}). Remove those lines, or ask your VPN provider for a file without them.', {
        options: refused.join(', ')
      })
    );
  }
  const ov = await uciValues('openvpn', client);
  const takenIds = new Set<string>(Object.keys(ov));
  const takenFiles = new Set<string>(Object.values(ov).map((s) => String(s?.config ?? '')));
  let id = uniqueSlug(slug(name), takenIds);
  while (takenFiles.has(`/etc/openvpn/${id}.ovpn`)) id = uniqueSlug(id, new Set([id]));
  const file = `/etc/openvpn/${id}.ovpn`;
  await client.call('file', 'write', { path: file, data: ovpnText, mode: 384 });
  await client.uciAdd('openvpn', 'openvpn', id, { enabled: '1', config: file });
  await applyWithVerifiedConfirm({ client, configs: ['network', 'firewall', 'openvpn', 'pbr'] });
  await reloadOpenVpn(client);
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

/** Pre-stage validation for imported wg-quick configs (VPN-08). Returns plain error naming the field, or ''. */
export function wgClientConfigProblem(cfg: WgQuick): string {
  if (!cfg.privateKey) return tr('vpn.wgClientMissingPrivKey', 'Missing WireGuard private key in [Interface].');
  if (!WG_KEY_RE.test(cfg.privateKey)) {
    return tr('vpn.wgClientBadPrivKey', 'Invalid WireGuard private key (expected 44-character base64 key).');
  }
  if (!cfg.peers.length) return tr('vpn.wgClientMissingPeer', 'Missing [Peer] section with a public key.');
  for (const addr of cfg.addresses) {
    if (!isCidr4(addr) && !isCidr6(addr) && !isIpv4(addr) && !isIpv6(addr)) {
      return tr('vpn.wgClientBadAddress', 'Invalid interface Address "{v}" (use IPv4/IPv6 CIDR, e.g. 10.0.0.2/32).', { v: addr });
    }
  }
  for (const [i, p] of cfg.peers.entries()) {
    const label = cfg.peers.length > 1 ? `Peer ${i + 1}` : 'Peer';
    if (!p.publicKey || !WG_KEY_RE.test(p.publicKey)) {
      return tr('vpn.wgClientBadPubKey', '{label} has an invalid WireGuard public key (expected 44-character base64 key).', { label });
    }
    if (p.presharedKey && !WG_KEY_RE.test(p.presharedKey)) {
      return tr('vpn.wgClientBadPsk', '{label} has an invalid WireGuard preshared key (expected 44-character base64 key).', { label });
    }
    const allowed = (p.allowed || '0.0.0.0/0').split(',').map((x) => x.trim()).filter(Boolean);
    for (const a of allowed) {
      if (!isCidr4(a) && !isCidr6(a) && !isIpv4(a) && !isIpv6(a)) {
        return tr('vpn.wgClientBadAllowed', '{label} has an invalid AllowedIPs entry "{v}".', { label, v: a });
      }
    }
    if (p.endpoint) {
      const cut = p.endpoint.lastIndexOf(':');
      if (cut <= 0) {
        return tr('vpn.wgClientBadEndpoint', '{label} Endpoint "{v}" must include host:port.', { label, v: p.endpoint });
      }
      const host = p.endpoint.slice(0, cut).replace(/^\[|\]$/g, '');
      const port = p.endpoint.slice(cut + 1);
      if (!host || !isHostnameOrIp(host) || !isIntIn(port, 1, 65535)) {
        return tr('vpn.wgClientBadEndpointPort', '{label} Endpoint "{v}" has an invalid host or port (1–65535).', { label, v: p.endpoint });
      }
    }
  }
  return '';
}

export async function addWgClient(name: string, wgQuick: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await requireWg(client);
  const cfg = parseWgQuick(wgQuick);
  const cfgErr = wgClientConfigProblem(cfg);
  if (cfgErr) throw new Error(cfgErr);
  const peers = cfg.peers.filter((p) => p.publicKey);
  const allowedOf = (p: WgQuickPeer) => (p.allowed || '0.0.0.0/0').split(',').map((x) => x.trim()).filter(Boolean);
  // Other clients may share a range: many providers give every customer the same address.
  const bad = await tunnelRangeProblem([...cfg.addresses, ...peers.flatMap(allowedOf)], (n) => n.startsWith('vpnc_'), client);
  if (bad) throw new Error(bad);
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
      allowed_ips: allowedOf(p),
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

/**
 * The policies are saved either way; a failed restart is reported so the UI does not claim they are active (C-69).
 * Restarted through file.exec (exact ACL grant `/etc/init.d/pbr restart`), not `rc init`, which answers
 * success whatever the init script's exit code is (as HW-43 found for banIP). UNVERIFIED on HIL: pbr's exit codes.
 */
async function restartPbr(client: UbusClient): Promise<void> {
  const fail = (detail: string, cause: unknown): Error =>
    Object.assign(new Error(tr('vpn.policyRoutingWasSavedBut', 'Policy routing was saved but the pbr service did not restart: {e}', { e: detail })), { cause });
  let r: ExecResult;
  try {
    r = await execFile(PBR_INIT, ['restart'], {}, client);
  } catch (e) {
    throw fail(e instanceof Error ? e.message : String(e), e);
  }
  if (!r.ok) throw fail(r.stderr.trim() || `exit ${r.code ?? '?'}`, r);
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

/** pbr's main section: stock `config pbr 'config'`; found by type first (VERIFIED 25.12.7 pbr: `pbr.config.enabled`). */
function pbrMainSection(pv: Record<string, UciSection>): string | null {
  return Object.keys(pv).find((id) => pv[id]!['.type'] === 'pbr') ?? (pv.config ? 'config' : null);
}

/**
 * HW-47: what "Turn on policy routing" also changes. pbr's stock `uplink_interface` is 'wan'; when that is
 * not a live uplink and exactly one is, pbr is pointed at it. With several or none it is left alone.
 */
export type PbrUplinkPlan =
  | { kind: 'keep' }
  | { kind: 'switch'; to: string }
  | { kind: 'several'; live: string[] }
  | { kind: 'none' };

export function pbrUplinkPlan(current: string, uplinks: string[]): PbrUplinkPlan {
  if (current && uplinks.includes(current)) return { kind: 'keep' };
  if (uplinks.length === 1) return { kind: 'switch', to: uplinks[0]! };
  return uplinks.length > 1 ? { kind: 'several', live: [...uplinks] } : { kind: 'none' };
}

const PBR_ACTIVE_WAIT = { budgetMs: 6_000, stepMs: 1_000 };
/** Test hook: shrink the wait for pbr's service entry. */
export function setPbrActiveTiming(t: Partial<typeof PBR_ACTIVE_WAIT>): void {
  Object.assign(PBR_ACTIVE_WAIT, t);
}

/**
 * Whether procd holds a pbr service instance. pbr only opens one when `config.enabled=1` (its start_service
 * returns early otherwise); the instance runs a one-shot command, so `running` is not used.
 * UNVERIFIED on HIL: pbr's instance shape on 25.12.7 (rc list `running` would read false for it).
 */
/**
 * VERIFIED on R1 (25.12.7, pbr 1.2.4): pbr keeps no procd instance; while it runs, procd holds its status
 * data (`data.gateways`, one marked default), and `service list pbr` is empty when pbr is off.
 */
export async function pbrActive(client: UbusClient = defaultUbusClient): Promise<boolean> {
  const r = await callChecked(ServiceList, 'service', 'list', { name: 'pbr' }, { retries: 0 }, client);
  const data = (r.pbr as { data?: { gateways?: unknown } } | undefined)?.data;
  return Array.isArray(data?.gateways) && data.gateways.length > 0;
}

/**
 * HW-47: turns pbr on (stock pbr ships `config.enabled=0`, so saved rules do nothing). Re-reads the config
 * and the live uplinks first, stages `enabled=1` (+ the uplink fix from pbrUplinkPlan), applies with rollback
 * + verified confirm, restarts pbr, then succeeds only when the config reads back on and procd holds pbr.
 */
export async function turnOnPbr(client: UbusClient = defaultUbusClient): Promise<{ uplinkSetTo: string | null }> {
  const pv = await getUciConfig('pbr', client);
  const main = pbrMainSection(pv);
  if (!main) throw new Error(tr('vpn.pbrNoMainSection', 'The pbr settings have no main section, so policy routing cannot be turned on here.'));
  const { uplinks } = await liveIfaces(client);
  const plan = pbrUplinkPlan(optStr(pv[main]!.uplink_interface) || 'wan', uplinks);
  const uplinkSetTo = plan.kind === 'switch' && isIfname(plan.to) ? plan.to : null;
  await client.uciSet('pbr', main, { enabled: '1', ...(uplinkSetTo ? { uplink_interface: uplinkSetTo } : {}) });
  await applyWithVerifiedConfirm({ client, configs: ['pbr'] });
  await restartPbr(client);
  const after = await getUciSection('pbr', main, client);
  if (after.enabled !== '1') throw new Error(tr('vpn.pbrDidNotStayOn', 'Policy routing did not stay on: the router still has pbr turned off.'));
  const active = await pollUntil(() => pbrActive(client), PBR_ACTIVE_WAIT.budgetMs, PBR_ACTIVE_WAIT.stepMs);
  if (!active) throw new Error(tr('vpn.pbrNotRunning', 'Policy routing is turned on, but the pbr service is not running, so rules have no effect yet. Check System → Logs for pbr.'));
  return { uplinkSetTo };
}
