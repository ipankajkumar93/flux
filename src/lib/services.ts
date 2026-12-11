// Router startup services via ubus `rc` (rc.list / rc.init) + Cron tasks.
import { call, defaultUbusClient, UbusError, type UbusClient } from './ubus';

export interface RcService {
  name: string;
  desc: string;
  enabled: boolean;
  running: boolean;
  noBackgroundTask?: boolean;
  startOrder?: number;
}

const KNOWN_ONESHOT_SERVICES = new Set(['boot', 'done', 'firewall', 'sysctl', 'umount', 'urandom_seed', 'gpio_switch', 'led', 'system']);

const FRIENDLY_DESC: Record<string, string> = {
  dnsmasq: 'DHCP & local DNS server',
  firewall: 'fw4 / nftables firewall',
  dropbear: 'SSH remote terminal',
  uhttpd: 'Web interface server (LuCI & Flux)',
  odhcpd: 'IPv6 DHCP & Router Advertisements',
  network: 'Core network interfaces & bridges',
  cron: 'Scheduled tasks daemon',
  sqm: 'Smart Queue Management (QoS)',
  adblock: 'DNS ad & tracker blocker',
  banip: 'Threat & malicious IP blocker',
  ddns: 'Dynamic DNS updater',
  miniupnpd: 'UPnP / NAT-PMP automatic port opening',
  ksmbd: 'Kernel SMB file sharing',
  samba4: 'Samba file sharing',
  minidlna: 'DLNA media server',
  tailscale: 'Tailscale mesh VPN',
  openvpn: 'OpenVPN daemon',
  mwan3: 'Dual-WAN failover & load balancing',
  pbr: 'Policy-based VPN routing',
  usteer: 'Wi-Fi 802.11k/v roaming & band steering helper',
  dawn: 'Wi-Fi 802.11r/k/v roaming helper',
  umdns: 'mDNS / local service discovery'
};

export async function listServices(client: UbusClient = defaultUbusClient): Promise<{ available: boolean; services: RcService[] }> {
  try {
    // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","rc","list",{}]}'
    const [r, svcList] = await Promise.all([
      client.call<Record<string, any>>('rc', 'list', {}),
      client.call<Record<string, any>>('service', 'list', {}, { retries: 0 }).catch(() => null)
    ]);
    const out: RcService[] = [];
    for (const [name, info] of Object.entries<any>(r ?? {})) {
      if (!info || typeof info !== 'object') continue;
      const running = !!info.running;
      let noBackgroundTask = false;
      if (!running) {
        if (svcList && Object.prototype.hasOwnProperty.call(svcList, name)) {
          const instances = svcList[name]?.instances;
          noBackgroundTask = !instances || Object.keys(instances).length === 0;
        } else if (svcList && KNOWN_ONESHOT_SERVICES.has(name)) {
          noBackgroundTask = true;
        }
      }
      out.push({
        name,
        desc: FRIENDLY_DESC[name] ?? '',
        enabled: !!info.enabled,
        running,
        noBackgroundTask,
        startOrder: typeof info.start === 'number' ? info.start : undefined
      });
    }
    out.sort((a, b) => Number(!!b.desc) - Number(!!a.desc) || a.name.localeCompare(b.name));
    return { available: true, services: out };
  } catch {
    return { available: false, services: [] };
  }
}

export type RcAction = 'start' | 'stop' | 'restart' | 'enable' | 'disable';

export async function runServiceAction(name: string, action: RcAction, client: UbusClient = defaultUbusClient): Promise<void> {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new Error('Invalid service name');
  // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","rc","init",{"name":"dnsmasq","action":"restart"}]}'
  await client.call('rc', 'init', { name, action }, { retries: 0 });
}

// ---- Cron tasks (/etc/crontabs/root) ---------------------------------------
const CRON_PATH = '/etc/crontabs/root';

export interface CronTask {
  raw: string;
  schedule: string;
  command: string;
  isSystemManaged: boolean;
}

export async function loadCronTasks(client: UbusClient = defaultUbusClient): Promise<CronTask[]> {
  try {
    const r = await client.call<any>('file', 'read', { path: CRON_PATH });
    const text = String(r?.data ?? '');
    const out: CronTask[] = [];
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const m = t.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/);
      if (m) {
        out.push({
          raw: t,
          schedule: m[1],
          command: m[2],
          isSystemManaged: t.includes('# flux-')
        });
      }
    }
    return out;
  } catch (e) {
    if (e instanceof UbusError && e.code === 4) return [];
    throw e;
  }
}

export async function saveCronTasks(tasks: CronTask[]): Promise<void> {
  const content = tasks.map((t) => `${t.schedule} ${t.command}`).join('\n') + (tasks.length ? '\n' : '');
  await call('file', 'write', { path: CRON_PATH, data: content, mode: 0o600 });
  await call('file', 'exec', { command: '/etc/init.d/cron', params: ['enable'] }).catch(() => {});
  await call('file', 'exec', { command: '/etc/init.d/cron', params: ['restart'] }).catch(() => {});
}
