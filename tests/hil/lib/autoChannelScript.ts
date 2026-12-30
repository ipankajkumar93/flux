// The router's own automatic channel check (/usr/libexec/flux/auto-channel.uc), run at pretended times. The mode is set
// over SSH here: that the page sets it on every router is what AC1 proves.
import { expect } from '@playwright/test';
import { sh, shIn, trySh, uciGet } from './router';

export const HELPER = '/usr/libexec/flux/auto-channel.uc';
/** What the page reads. */
export const STATE = '/tmp/flux-autochan.json';

export interface AutoRadio {
  band: string;
  channel: number;
  width: number;
  fixed: string;
  busy: number | null;
  samples: number[];
  scanned: number;
  night?: string;
  none?: number;
  left: Record<string, number>;
  better?: { from: number; ch: number; at: number };
  moved?: { from: number; to: number; at: number; ok: boolean };
}
export const autoState = (ip: string, path = STATE): Record<string, AutoRadio> =>
  (JSON.parse(sh(ip, `cat ${path}`)) as { radios: Record<string, AutoRadio> }).radios;

/** A copy of the script with some lines changed; every change must hit exactly one place. */
export function patchedScript(ip: string, name: string, edits: [from: string, to: string][]): string {
  let text = sh(ip, `cat ${HELPER}`);
  for (const [from, to] of edits) {
    expect(text.split(from).length, `"${from}" is in the script once`).toBe(2);
    text = text.replace(from, () => to);
  }
  const path = `/tmp/hil-${name}.uc`;
  shIn(ip, `cat > ${path} && chmod 700 ${path}`, `${text}\n`);
  return path;
}
/** Any busy share counts, and the scan's own measuring does not decide: only the neighbours' weight does. */
export const ALWAYS_BUSY: [string, string][] = [
  ['const BUSY = 50;', 'const BUSY = 0;'],
  ['const LESS_BUSY = 20;', 'const LESS_BUSY = -1000;']
];

/** One run at `at` (Unix seconds). The counters need more than a second of real time between two runs. */
export function runAutoAt(ip: string, at: number, script = HELPER, state = STATE, jitter = false): void {
  sh(ip, `sleep 2; ${jitter ? '' : 'FLUX_AC_JITTER=0 '}FLUX_AC_STATE=${state} FLUX_AC_NOW=${at} ${script}`, 180_000);
}

/** The next `hhmm` on the router's clock, `days` nights later, in Unix seconds. */
export const nextNight = (ip: string, hhmm: string, days = 0): number =>
  Number(sh(ip, `date -d "$(date -d @$(( $(date +%s) + ${86400 * (days + 1)} )) +%Y-%m-%d) ${hhmm}:00" +%s`));

export function setAutoMode(ip: string, mode: 'suggest' | 'auto'): void {
  sh(ip, `uci set flux.autochan=autochan && uci set flux.autochan.mode=${mode} && uci commit flux`);
  expect(uciGet(ip, 'flux.autochan.mode')).toBe(mode);
}

/** The scheduled runs would write into the same state with the real time. */
export function pauseCron(ip: string): void {
  sh(ip, '/etc/init.d/cron stop; true');
}
export function endAuto(ip: string): void {
  trySh(ip, `rm -f /tmp/hil-*.uc /tmp/hil-auto*.json ${STATE}; pidof crond >/dev/null || /etc/init.d/cron start`);
  expect(sh(ip, 'pidof crond >/dev/null && echo runs || echo stopped'), `cron of ${ip}`).toBe('runs');
}

/** rpcd keeps the files of the last apply; fresh ones make the script wait, so they are made old. */
export const settleApply = (ip: string): string =>
  sh(ip, "find /var/run/rpcd/snapshot-* -type f -exec touch -d '2020-01-01 00:00:00' {} + 2>/dev/null; true");

export const airChannel = (ip: string, dev: string): number =>
  Number(trySh(ip, `ubus call iwinfo info '{"device":"${dev}"}' | jsonfilter -e '@.channel'`) ?? 0);

export interface Near {
  ssid: string;
  bssid: string;
  channel: number;
  signal: number;
}
export const scanFrom = (ip: string, dev: string): Near[] =>
  (
    JSON.parse(sh(ip, `ubus -t 30 call iwinfo scan '{"device":"${dev}"}'`)) as { results: Partial<Near>[] }
  ).results.map((r) => ({
    ssid: r.ssid ?? '',
    bssid: (r.bssid ?? '').toLowerCase(),
    channel: r.channel ?? 0,
    signal: r.signal ?? 0
  }));
export const ownSsids = (ip: string): string[] =>
  sh(ip, `uci show wireless | sed -n "s/^wireless\\.[^.]*\\.ssid='\\(.*\\)'$/\\1/p"`).split('\n');
