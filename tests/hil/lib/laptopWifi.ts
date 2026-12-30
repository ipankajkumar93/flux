// This computer as a phone that walks between the routers: its own Wi-Fi leaves the owner's network for some minutes and
// joins the main Wi-Fi of the lab. Its cable to the Gateway stays, so the tests keep their way to the routers. A timer
// brings the owner's network back even if the test dies.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { expect } from '@playwright/test';
import { outside } from './laptop';
import { countSince, markLog } from './logMark';
import { AP, GW, sh, ubus, uciGet, waitFor } from './router';

const CON = 'FluxHIL-roam';
export type Band = '2.4 GHz' | '5 GHz';
const DEV: Record<Band, string> = { '2.4 GHz': 'phy0-ap0', '5 GHz': 'phy1-ap0' };

const run = (cmd: string, args: string[], timeout = 60_000): string =>
  execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryRun = (cmd: string, args: string[], timeout?: number): string => {
  try {
    return run(cmd, args, timeout);
  } catch {
    return '';
  }
};

let dev = '';
let home = '';
let timer: ChildProcess | undefined;

const activeOn = (d: string) =>
  run('nmcli', ['-t', '-f', 'UUID,DEVICE', 'con', 'show', '--active'])
    .split('\n')
    .find((l) => l.endsWith(`:${d}`))
    ?.split(':')[0] ?? '';

/** The access point (lower-case MAC) this computer is on; '' = none. */
export const bssid = (): string =>
  /Connected to (\S+)/.exec(tryRun('iw', ['dev', dev, 'link']))?.[1]?.toLowerCase() ?? '';
export const address = (): string => /inet (\S+)\//.exec(tryRun('ip', ['-4', '-o', 'addr', 'show', dev]))?.[1] ?? '';
export const macOf = (ip: string, band: Band): string =>
  sh(ip, `cat /sys/class/net/${DEV[band]}/address`).toLowerCase();
export const ownMac = (): string => /link\/ether (\S+)/.exec(run('ip', ['link', 'show', dev]))![1]!.toLowerCase();
export const wifiDevice = (): string => dev;

/**
 * Leaves the owner's Wi-Fi and joins the lab on this band: the main Wi-Fi, or `other` at one access point only.
 * `minutes`: then the way back comes alone.
 */
export async function leaveHome(
  band: Band,
  minutes: number,
  other?: { ssid: string; key: string; bssid: string }
): Promise<void> {
  if (!dev) {
    dev = outside().name;
    home = activeOn(dev);
    expect(home, 'the network this computer belongs to').not.toBe('');
  }
  timer ??= spawn('sh', ['-c', `sleep ${minutes * 60}; nmcli con delete ${CON}; nmcli con up ${home}`], {
    detached: true,
    stdio: 'ignore'
  });
  const sec = `wireless.default_radio${band === '5 GHz' ? 1 : 0}`;
  tryRun('nmcli', ['con', 'delete', CON]);
  run('nmcli', [
    'con',
    'add',
    'type',
    'wifi',
    'ifname',
    dev,
    'con-name',
    CON,
    'autoconnect',
    'no',
    'ssid',
    other?.ssid ?? uciGet(GW, `${sec}.ssid`),
    '802-11-wireless.band',
    band === '5 GHz' ? 'a' : 'bg',
    // Its own fixed address, so that the routers keep knowing it.
    '802-11-wireless.cloned-mac-address',
    'permanent',
    'wifi-sec.key-mgmt',
    'wpa-psk',
    'wifi-sec.psk',
    other?.key ?? uciGet(GW, `${sec}.key`),
    'ipv4.method',
    'auto',
    'ipv6.method',
    'disabled'
  ]);
  if (other) run('nmcli', ['con', 'modify', CON, '802-11-wireless.bssid', other.bssid]);
  run('nmcli', ['con', 'up', CON], 90_000);
  expect(await waitFor(() => bssid() !== '' && address() !== '', 40_000), 'joined the main Wi-Fi').toBe(true);
}

/** Does this answer over the Wi-Fi (not over the cable)? */
export const answers = (ip: string): boolean => tryRun('ping', ['-c', '3', '-W', '2', '-I', dev, ip], 15_000) !== '';

/** Back in the owner's network; always call it. */
export async function goHome(): Promise<void> {
  if (!home) return;
  tryRun('nmcli', ['con', 'delete', CON]);
  for (let i = 0; i < 5 && activeOn(dev) !== home; i++) tryRun('nmcli', ['con', 'up', home], 90_000);
  expect(activeOn(dev) === home, 'this computer is back in its own Wi-Fi').toBe(true);
  if (timer?.pid) process.kill(-timer.pid);
  timer = undefined;
}

/** The router this computer is on asks it to move to the other one (802.11v, as the roaming service does). */
export async function moveTo(to: string, band: Band): Promise<{ seconds: number; fast: boolean }> {
  const from = to === GW ? AP : GW;
  const [target, me] = [macOf(to, band), ownMac()];
  expect(bssid(), `starts at ${from}`).toBe(macOf(from, band));
  const own = ubus<{ value: string[] }>(to, `hostapd.${DEV[band]}`, 'rrm_nr_get_own').value[2]!;
  const mark = markLog(to);
  const t0 = Date.now();
  sh(
    from,
    `ubus call hostapd.${DEV[band]} bss_transition_request '${JSON.stringify({ addr: me, disassociation_imminent: true, disassociation_timer: 100, validity_period: 100, abridged: true, neighbors: [own] })}'`
  );
  expect(await waitFor(() => bssid() === target, 60_000, 200), `moved to ${to} on ${band}`).toBe(true);
  const seconds = (Date.now() - t0) / 1000;
  await new Promise((r) => setTimeout(r, 3000));
  const fast = countSince(to, mark, me, 'auth_alg=ft') > 0;
  return { seconds, fast };
}

/** Pings five times a second until stop(), over the Wi-Fi or another device of this computer. */
export function watchGap(target: string, via = dev): { stop(): { longest: number; answers: number } } {
  let out = '';
  const p = spawn('ping', ['-D', '-n', '-i', '0.2', '-W', '1', '-I', via, target], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  p.stdout.on('data', (d: Buffer) => (out += d.toString()));
  const began = Date.now() / 1000;
  return {
    stop: () => {
      p.kill('SIGINT');
      const at = [...out.matchAll(/^\[([\d.]+)\] .*bytes from/gm)].map((m) => Number(m[1]));
      const all = [began, ...at, Date.now() / 1000];
      let longest = 0;
      for (let i = 1; i < all.length; i++) longest = Math.max(longest, all[i]! - all[i - 1]!);
      return { longest, answers: at.length };
    }
  };
}

/** One long download over the Wi-Fi on a single connection. */
export function download(bytes: number, perSecond: number): Promise<{ ok: boolean; got: number }> {
  return new Promise((done) => {
    let out = '';
    const p = spawn(
      'curl',
      [
        '-s',
        '-o',
        '/dev/null',
        '-w',
        '%{size_download} %{num_connects}',
        '--interface',
        dev,
        '--limit-rate',
        String(perSecond),
        `https://speed.cloudflare.com/__down?bytes=${bytes}`
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    p.stdout.on('data', (d: Buffer) => (out += d.toString()));
    p.on('close', (code) => {
      const [got, connects] = out.split(' ').map(Number);
      done({ ok: code === 0 && connects === 1, got: got ?? 0 });
    });
  });
}

/** Every access point this computer hears right now. */
export const heard = (): string[] =>
  run('nmcli', ['-t', '-e', 'no', '-f', 'BSSID', 'dev', 'wifi', 'list', 'ifname', dev, '--rescan', 'yes'], 40_000)
    .split('\n')
    .map((l) => l.toLowerCase());
