// Administration page helpers (U-R5r): scheduled-reboot time, field checks and the LuCI map rows.
import type { RebootSchedule, SysCfg } from './system';
import { hostnameProblem, isClockTime, isHostnameOrIp, isIntIn, passwordProblem } from './validate';

export const DOW = [
  { v: '*', label: 'Every day' },
  { v: '1', label: 'Monday' },
  { v: '2', label: 'Tuesday' },
  { v: '3', label: 'Wednesday' },
  { v: '4', label: 'Thursday' },
  { v: '5', label: 'Friday' },
  { v: '6', label: 'Saturday' },
  { v: '0', label: 'Sunday' }
];

export const ADMIN_PASSWORD_MAX = 128;

export const schedTimeText = (s: Pick<RebootSchedule, 'hour' | 'minute'>): string =>
  !Number.isInteger(s.hour) ? '' : String(s.hour).padStart(2, '0') + ':' + String(s.minute).padStart(2, '0');

/** "HH:MM" from a time input; an emptied or impossible one gives NaN, which cannot be saved (rebootTimeProblem). */
export function parseSchedTime(value: string): { hour: number; minute: number } {
  const [h, m] = isClockTime(value) ? value.split(':') : [];
  return { hour: Number(h ?? NaN), minute: Number(m ?? NaN) };
}

/** A hostname LuCI already set is kept as is; a changed one must be valid. */
export function hostnameChangeProblem(cfg: SysCfg, orig: string): string {
  const origHost = orig ? (JSON.parse(orig) as SysCfg).hostname : '';
  return cfg.hostname === origHost ? '' : hostnameProblem(cfg.hostname);
}

export function ntpServerList(text: string): { servers: string[]; problem: string } {
  const servers = text
    .trim()
    .split(/[\s,;]+/)
    .filter(Boolean);
  const bad = servers.find((v) => !isHostnameOrIp(v));
  return { servers, problem: bad !== undefined ? `"${bad}" is not a valid NTP server name or address` : '' };
}

export function adminPasswordProblem(pw1: string, pw2: string): string {
  const bad = passwordProblem(pw1, { maxLen: ADMIN_PASSWORD_MAX, label: 'Admin password' });
  if (bad) return bad;
  return pw1 !== pw2 ? 'Passwords do not match' : '';
}

export const sshPortProblem = (port: string): string =>
  isIntIn(port, 1, 65535) ? '' : 'SSH port must be between 1 and 65535';

export const ADMIN_LUCI_ROWS = [
  {
    what: 'Hostname, timezone & NTP time servers',
    luci: 'System → System (General Settings & Time Synchronization)',
    config: '/etc/config/system'
  },
  {
    what: 'Router root password & SSH (Dropbear) port / password login / key access',
    luci: 'System → Administration (Router Password & SSH Access)',
    config: '/etc/config/dropbear'
  },
  {
    what: 'HTTPS redirect for web admin interface',
    luci: 'System → Administration → HTTP(S) Access',
    config: '/etc/config/uhttpd'
  },
  { what: 'Status LEDs (Night Mode)', luci: 'System → LED Configuration', config: '/etc/config/system' },
  { what: 'Scheduled reboot', luci: 'System → Scheduled Tasks', config: '/etc/crontabs/root' },
  { what: 'Manual router reboot', luci: 'System → Reboot' }
];
