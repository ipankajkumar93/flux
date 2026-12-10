// Router startup services via ubus `rc` (rc.list / rc.init) + Cron tasks.
import { call, UbusError } from './ubus';

export interface RcService {
  name: string;
  desc: string;
  enabled: boolean;
  running: boolean;
  /** false when the script leaves no background process behind (e.g. firewall:
   *  fw4 loads nftables rules and exits; boot/done run once at startup). For those
   *  "not running" is normal and must not read as "Stopped". */
  daemon: boolean;
  startOrder?: number;
}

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

export async function listServices(): Promise<{ available: boolean; services: RcService[] }> {
  try {
    // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","rc","list",{}]}'
    const r = await call<Record<string, any>>('rc', 'list', {});
    // procd's view tells a stopped daemon from a script with no daemon at all:
    // rc.list reports `running: false` for both, but service.list shows the former
    // with an `instances` table and the latter (e.g. firewall) without one.
    // VERIFY: ubus call service list '{"name":"firewall"}'  -> { "firewall": {} } (25.12.6)
    const procd = await call<Record<string, any>>('service', 'list', {}, { retries: 0 }).catch(() => null);
    const out: RcService[] = [];
    for (const [name, info] of Object.entries<any>(r ?? {})) {
      if (!info || typeof info !== 'object') continue;
      out.push({
        name,
        desc: FRIENDLY_DESC[name] ?? '',
        enabled: !!info.enabled,
        running: !!info.running,
        daemon: isDaemon(info, procd?.[name], procd != null),
        startOrder: typeof info.start === 'number' ? info.start : undefined
      });
    }
    out.sort((a, b) => Number(!!b.desc) - Number(!!a.desc) || a.name.localeCompare(b.name));
    return { available: true, services: out };
  } catch {
    return { available: false, services: [] };
  }
}

/** Whether an init script normally keeps a background process running. */
export function isDaemon(rcInfo: any, procdEntry: any, procdKnown: boolean): boolean {
  if (rcInfo?.running === true) return true;
  // rpcd only reports `running` for procd-style scripts; plain scripts (boot, done)
  // run once and exit.
  if (!rcInfo || !('running' in rcInfo)) return false;
  // procd-style script with no instances registered: it applies config and exits.
  if (procdKnown && procdEntry && typeof procdEntry === 'object' && !procdEntry.instances) return false;
  return true;
}

export type RcAction = 'start' | 'stop' | 'restart' | 'enable' | 'disable';

export async function runServiceAction(name: string, action: RcAction): Promise<void> {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new Error('Invalid service name');
  // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","rc","init",{"name":"dnsmasq","action":"restart"}]}'
  await call('rc', 'init', { name, action }, { retries: 0 });
}

// ---- Cron tasks (/etc/crontabs/root) ---------------------------------------
const CRON_PATH = '/etc/crontabs/root';

export interface CronTask {
  raw: string;
  schedule: string;
  command: string;
  isSystemManaged: boolean;
}

export async function loadCronTasks(): Promise<CronTask[]> {
  try {
    const r = await call<any>('file', 'read', { path: CRON_PATH });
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
