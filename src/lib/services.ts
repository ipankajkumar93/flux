// Router startup services via ubus `rc` (rc.list / rc.init) + Cron tasks.
import { tr } from './i18n';
import { isDenied, isNotPresent } from './errors';
import { defaultUbusClient, UbusError, type UbusClient } from './ubus';
import { execFile } from './exec';
import { cronProblem } from './cronCheck';
import { RcList, ServiceList, callChecked, readFileText } from './schemas';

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
  sqm: 'SQM (Smart Queue Management)',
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
      callChecked(RcList, 'rc', 'list', {}, {}, client),
      callChecked(ServiceList, 'service', 'list', {}, { retries: 0 }, client).catch(() => null)
    ]);
    const out: RcService[] = [];
    for (const [name, info] of Object.entries(r)) {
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
        ...(info.start != null ? { startOrder: info.start } : {})
      });
    }
    out.sort((a, b) => Number(!!b.desc) - Number(!!a.desc) || a.name.localeCompare(b.name));
    return { available: true, services: out };
  } catch (e) {
    // Only a missing or ACL-refused `rc` object means "not available"; any other failure is an error (Retry) (U-X5).
    if (!isNotPresent(e) && !isDenied(e)) throw e;
    return { available: false, services: [] };
  }
}

/**
 * Whether a service starts at boot, from `rc list {name}`; 'unknown' when the router does not say.
 * Use this, not `running`, for set-up-and-exit services such as fw4 `firewall`: rc reports them as
 * not running even while their rules are loaded (verified on 25.12.6 with `inet fw4` active).
 */
export type ServiceBootState = 'enabled' | 'disabled' | 'unknown';
export async function serviceBootState(name: string, client: UbusClient = defaultUbusClient): Promise<ServiceBootState> {
  const r = await callChecked(RcList, 'rc', 'list', { name }, { retries: 0 }, client).catch(() => null);
  const info = r?.[name];
  if (!info || typeof info.enabled !== 'boolean') return 'unknown';
  return info.enabled ? 'enabled' : 'disabled';
}

export type RcAction = 'start' | 'stop' | 'restart' | 'enable' | 'disable';

/** Services this UI and the owner's connection depend on: stopping/disabling them locks you out. */
const LIFELINE: Record<string, string> = {
  uhttpd: 'It serves this web interface (and LuCI); stopping it disconnects you immediately.',
  rpcd: 'It answers every request this web interface makes; stopping it disconnects you immediately.',
  network: 'It runs every network interface; stopping it disconnects all devices, including you.',
  ubus: 'It is the system message bus everything else relies on.',
  dropbear: 'It is the SSH server, your recovery path if the web interface becomes unreachable.'
};
/** Services whose stop/restart has a visible effect worth stating before it happens. */
const IMPACT: Record<string, string> = {
  dnsmasq: 'Devices stop getting IP addresses and local name lookups (DNS) until it runs again.',
  odhcpd: 'IPv6 address and router announcements stop for your devices.',
  firewall: 'The firewall rules are removed: NAT stops (no internet for devices) and nothing is filtered.',
  wpad: 'All Wi-Fi networks go down.',
  sysntpd: 'The router stops keeping its clock in sync.',
  cron: 'Scheduled tasks stop running.',
  log: 'System logging stops.',
  usteer: 'Band steering and roaming help between routers stop.',
  umdns: 'Mesh routers can no longer discover each other.',
  dropbear: 'SSH logins stop working.'
};

export interface ServiceActionRisk {
  /** Set when the action must not be offered at all (reason shown to the user). */
  blocked?: string;
  /** Plain-language consequence to confirm before running the action. */
  confirm?: string;
}

export function serviceActionRisk(name: string, action: RcAction): ServiceActionRisk {
  const life = LIFELINE[name];
  if (life && (action === 'stop' || action === 'disable')) {
    return { blocked: `${name} cannot be ${action === 'stop' ? 'stopped' : 'disabled at boot'} here. ${life}` };
  }
  if (action === 'restart') {
    if (name === 'rpcd') return { confirm: 'Restarting rpcd signs everyone out of this web interface; you will need to log in again.' };
    if (name === 'network') return { confirm: 'Restarting the network drops every connection (including yours and the internet) for several seconds.' };
    if (name === 'uhttpd') return { confirm: 'This web interface will be unreachable for a few seconds while the web server restarts.' };
    if (name === 'wpad' || name === 'firewall' || name === 'dnsmasq') return { confirm: `${IMPACT[name]} It comes back by itself after the restart.` };
    return {};
  }
  // (The dialog title already asks "Stop x?"; the message only states the consequence.)
  if (action === 'stop') return { confirm: IMPACT[name] || 'Anything that depends on it stops working until it is started again.' };
  if (action === 'disable') return { confirm: `It will not start after the next reboot.${IMPACT[name] ? ' ' + IMPACT[name] : ''}` };
  return {};
}

/** Did the service end up in the state the action asked for? (re-checked after the action, C-79) */
export function serviceActionTookEffect(action: RcAction, svc: RcService | undefined): boolean {
  if (!svc) return false;
  switch (action) {
    case 'start':
    case 'restart': return svc.running || Boolean(svc.noBackgroundTask);
    case 'stop': return !svc.running;
    case 'enable': return svc.enabled;
    case 'disable': return !svc.enabled;
    default: return true;
  }
}

export async function runServiceAction(name: string, action: RcAction, client: UbusClient = defaultUbusClient): Promise<void> {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new Error(tr('services.invalidServiceName', 'Invalid service name'));
  const risk = serviceActionRisk(name, action);
  if (risk.blocked) throw new Error(risk.blocked);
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

// "m h dom mon dow cmd" or "@reboot|@daily|... cmd" (busybox crond + cronie syntaxes).
const CRON_LINE = /^(@[a-z]+|\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/;
// The lines Flux itself writes: the page they belong to changes them, not this list. The same marks as in the
// uninstall part of openwrt/Makefile (a test compares the two).
const FLUX_MARKERS =
  /# flux-(wan-probe|speedtest|reboot|wifisched|snapshot|alerts-mesh|tzwatch|usage|autochan)\b/;

function parseCronLine(line: string): { schedule: string; command: string } | null {
  const t = line.trim();
  if (!t || t.startsWith('#') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) return null; // comment / VAR=value
  const m = t.match(CRON_LINE);
  return m ? { schedule: m[1]!, command: m[2]! } : null; // both groups are mandatory in CRON_LINE
}

export async function loadCronTasks(client: UbusClient = defaultUbusClient): Promise<CronTask[]> {
  try {
    const text = await readFileText(CRON_PATH, client);
    const out: CronTask[] = [];
    for (const line of text.split('\n')) {
      const p = parseCronLine(line);
      if (p) out.push({ raw: line.trim(), schedule: p.schedule, command: p.command, isSystemManaged: FLUX_MARKERS.test(line) });
    }
    return out;
  } catch (e) {
    if (e instanceof UbusError && e.code === 4) return [];
    throw e;
  }
}

const normCron = (s: string) => s.trim().replace(/\s+/g, ' ');

/**
 * Merge the wanted task list into the CURRENT file (re-read just before writing): comments,
 * VAR= lines and blank lines stay exactly where they are; existing task lines keep their own
 * formatting when still wanted; removed tasks disappear; new tasks are appended. The previous
 * version rewrote the file from the parsed tasks only, silently deleting everything else
 * (e.g. MAILTO=, comments, @reboot entries written by LuCI or other packages).
 */
export function mergeCrontab(current: string, tasks: Pick<CronTask, 'schedule' | 'command'>[]): string {
  const remaining = tasks.map((t) => normCron(`${t.schedule} ${t.command}`));
  const out: string[] = [];
  for (const line of current.split('\n')) {
    const p = parseCronLine(line);
    if (!p) { out.push(line); continue; }
    const i = remaining.indexOf(normCron(`${p.schedule} ${p.command}`));
    if (i >= 0) { out.push(line); remaining.splice(i, 1); }
  }
  while (out.length && !out[out.length - 1]!.trim()) out.pop(); // length checked just before
  out.push(...remaining);
  return out.length ? out.join('\n') + '\n' : '';
}

type CronEntry = Pick<CronTask, 'schedule' | 'command'>;

/** Append one task line unless an equivalent line already exists. Everything else stays as is. */
export function addCronLine(current: string, task: CronEntry): string {
  const want = normCron(`${task.schedule} ${task.command}`);
  const exists = current.split('\n').some((l) => {
    const p = parseCronLine(l);
    return p !== null && normCron(`${p.schedule} ${p.command}`) === want;
  });
  if (exists) return current;
  const base = current.replace(/\n*$/, '');
  return `${base ? `${base}\n` : ''}${task.schedule.trim()} ${task.command.trim()}\n`;
}

/** Remove the first line matching this task. Unknown task: unchanged. */
export function removeCronLine(current: string, task: CronEntry): string {
  const want = normCron(`${task.schedule} ${task.command}`);
  const lines = current.split('\n');
  const i = lines.findIndex((l) => {
    const p = parseCronLine(l);
    return p !== null && normCron(`${p.schedule} ${p.command}`) === want;
  });
  if (i < 0) return current;
  lines.splice(i, 1);
  return lines.join('\n');
}

/**
 * Re-read the crontab, apply one change, write it back (C-72): the change never depends on a task
 * list loaded earlier, so a failed or stale load can't drop other lines (incl. Flux's own markers).
 */
/** Root crontab text: '' when it does not exist yet; any other read error is thrown (C-72). */
export async function readCrontab(client: UbusClient = defaultUbusClient): Promise<string> {
  try {
    return await readFileText(CRON_PATH, client);
  } catch (e) {
    if (e instanceof UbusError && e.code === 4) return '';
    throw e;
  }
}

/** Edits the crontab of the router `client` talks to (this router by default; an AP through its session). */
export async function editCrontab(
  edit: (current: string) => string,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const current = await readCrontab(client); // no crontab yet is fine; other read errors abort
  const content = edit(current);
  await client.call('file', 'write', { path: CRON_PATH, data: content, mode: 0o600 });
  await execFile('/etc/init.d/cron', ['enable'], {}, client).catch(() => {});
  await execFile('/etc/init.d/cron', ['restart'], {}, client).catch(() => {});
}

/**
 * Replace every line carrying one of these markers with the given lines (C-79: the one writer used
 * by the reboot schedule and the monitor probe/speed-test lines). All other lines stay untouched.
 */
export function replaceMarkedCronLines(current: string, markers: string[], lines: string[]): string {
  const kept = current.split('\n').filter((l) => l.trim() && !markers.some((m) => l.includes(m)));
  return [...kept, ...lines].join('\n') + (kept.length || lines.length ? '\n' : '');
}

export async function addCronTask(task: CronEntry): Promise<void> {
  const bad = cronProblem(task.schedule);
  if (bad) throw new Error(bad);
  // A line break would add a second line to the file, with a schedule nobody checked.
  if (/^(#|$)|[\r\n\0]/.test(task.command.trim()))
    throw new Error(tr('services.commandOneLine', 'Enter a command on one line.'));
  await editCrontab((c) => addCronLine(c, task));
}
export const removeCronTask = (task: CronEntry) => editCrontab((c) => removeCronLine(c, task));

/** Replace the whole task set. Only for a list read moments ago; the UI uses addCronTask/removeCronTask. */
export const saveCronTasks = (tasks: CronEntry[]) => editCrontab((c) => mergeCrontab(c, tasks));
