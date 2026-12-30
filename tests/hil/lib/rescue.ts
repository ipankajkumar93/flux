// A router put back to the very files it had, whatever happened to it since: flashed, reset, or without Flux.
// Everything that differs from its firmware image lies in /overlay/upper; that folder is kept on the laptop, outside the
// repository (it holds the passwords and keys of the router). Only for the same firmware image as before.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { expect } from '@playwright/test';
import { SSH_OPTS, reachable, runningAps, sh, shIn, trySh, uciChanges, waitFor } from './router';

export interface Rescue {
  ip: string;
  /** The firmware image's own package list: the copy fits only to the same image. */
  image: string;
  /** `md5  path` of every file outside the image, without what a running router writes by itself. */
  files: string[];
  /** Files of the image that are deleted. */
  gone: string[];
  world: string;
  aps: string;
  online: boolean;
}

const dirOf = (ip: string) => `${homedir()}/flux-router-rescue-hil/full-${ip}`;
const OWN_WRITES = /^(etc\/flux\/(history|usage)|etc\/backup|var|tmp)\//;
const imageOf = (ip: string) => sh(ip, 'md5sum < /rom/lib/apk/db/installed');
export const bootId = (ip: string): string => trySh(ip, 'cat /proc/sys/kernel/random/boot_id', 8000) ?? '';
export const installedNames = (ip: string): string[] =>
  sh(ip, "apk query --fields name --installed '*' 2>/dev/null | sed -n 's/^Name: //p' | sort").split('\n');
export const hasInternet = (ip: string): boolean =>
  /[1-9] packets received/.test(trySh(ip, 'ping -c 2 -W 3 1.1.1.1; true', 20_000) ?? '');

/** What the listed paths hold now, seen through the running system. */
function filesNow(ip: string, paths: string[]): string[] {
  return shIn(
    ip,
    'cd /; while read -r p; do if [ -L "$p" ]; then echo "link $(readlink "$p")  $p"; elif [ -f "$p" ]; then md5sum "$p"; else echo "none  $p"; fi; done',
    `${paths.join('\n')}\n`,
    180_000
  )
    .split('\n')
    .filter(Boolean);
}
const upper = (ip: string, kind: string): string[] =>
  sh(ip, `cd /overlay/upper; find . ${kind} | sed 's#^\\./##' | sort`)
    .split('\n')
    .filter((p) => p && !OWN_WRITES.test(p));

export function takeRescue(ip: string): Rescue {
  expect(uciChanges(ip), `${ip}: nothing staged`).toBe('');
  const dir = dirOf(ip);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const gone = upper(ip, '-type c');
  const kept: Rescue = {
    ip,
    image: imageOf(ip),
    files: filesNow(ip, [...upper(ip, '-type f'), ...upper(ip, '-type l')]),
    gone,
    world: sh(ip, 'cat /etc/apk/world'),
    aps: runningAps(ip),
    online: hasInternet(ip)
  };
  // tar cannot make the marks of deleted files again, so they are a list of their own.
  const data = execFileSync(
    'ssh',
    [
      ...SSH_OPTS,
      `root@${ip}`,
      'cd /overlay/upper; find . -type c > /tmp/hil-gone; [ -s /tmp/hil-gone ] || echo ./none > /tmp/hil-gone; tar -czf - -X /tmp/hil-gone .; rm -f /tmp/hil-gone'
    ],
    { maxBuffer: 256e6 }
  );
  for (const [name, content] of [
    ['overlay.tgz', data],
    ['rescue.json', JSON.stringify(kept)]
  ] as const) {
    writeFileSync(`${dir}/${name}`, content);
    chmodSync(`${dir}/${name}`, 0o600);
  }
  const inside = execFileSync('tar', ['-tzf', `${dir}/overlay.tgz`], { maxBuffer: 64e6 })
    .toString()
    .split('\n');
  for (const f of ['network', 'wireless', 'flux', 'system'])
    expect(inside, `${f} is in the rescue copy`).toContain(`./etc/config/${f}`);
  expect(inside, 'the package list is in the rescue copy').toContain('./lib/apk/db/installed');
  return kept;
}

/** The copy of an earlier run that did not come to its end. */
export function lastRescue(ip: string): Rescue {
  const file = `${dirOf(ip)}/rescue.json`;
  if (!existsSync(file)) throw new Error(`no rescue copy of ${ip}`);
  return JSON.parse(readFileSync(file, 'utf8')) as Rescue;
}

/** A router with other SSH keys is another router for ssh: forget the old key of the test's own list. */
export function newHostKey(ip: string): void {
  execFileSync('ssh-keygen', ['-R', ip, '-f', 'tests/hil/.results/known_hosts'], { stdio: 'ignore' });
}
/** Waits for the next start of the router; its SSH keys may have changed. */
export async function nextBoot(ip: string, before: string, minutes = 10): Promise<void> {
  const back = () => {
    if (!reachable(ip)) newHostKey(ip);
    const id = bootId(ip);
    return id !== '' && id !== before;
  };
  expect(await waitFor(back, minutes * 60_000, 8000), `${ip} started again`).toBe(true);
}

/** Puts every file back, restarts the router and compares it with the copy. */
export async function rebuild(kept: Rescue): Promise<void> {
  const { ip } = kept;
  expect(
    await waitFor(
      () => {
        if (!reachable(ip)) newHostKey(ip);
        return reachable(ip);
      },
      600_000,
      8000
    ),
    `${ip} answers`
  ).toBe(true);
  expect(imageOf(ip), 'the firmware image is the one of the rescue copy').toBe(kept.image);
  const data = readFileSync(`${dirOf(ip)}/overlay.tgz`);
  execFileSync('ssh', [...SSH_OPTS, `root@${ip}`, 'cat > /tmp/hil-overlay.tgz'], { input: data, timeout: 300_000 });
  const sum = execFileSync('md5sum', [`${dirOf(ip)}/overlay.tgz`])
    .toString()
    .split(' ')[0]!;
  expect(sh(ip, 'md5sum < /tmp/hil-overlay.tgz | cut -d" " -f1'), 'the copy arrived whole').toBe(sum);
  const wanted = kept.files.map((l) => l.slice(l.indexOf('  ') + 2));
  // Services that write settings of their own at the end stop first; the network stays.
  shIn(
    ip,
    `cat > /tmp/hil-wanted; for s in cron usteer umdns vnstat nlbwmon flux-usage flux-netled flux-backhaul flux-roam; do [ -x /etc/init.d/$s ] && /etc/init.d/$s stop; done >/dev/null 2>&1
tar -xzf /tmp/hil-overlay.tgz -C / && rm -f /tmp/hil-overlay.tgz || exit 1
cd /overlay/upper; { find . -type f; find . -type l; find . -type c; } | sed 's#^\\./##' > /tmp/hil-have; cd /
grep -vxFf /tmp/hil-wanted /tmp/hil-have | while read -r p; do
  case $p in var/*|tmp/*) continue ;; esac
  if [ -e "/rom/$p" ]; then cp -a "/rom/$p" "/$p"; else rm -f "/$p"; fi
done
rm -f /tmp/hil-wanted /tmp/hil-have; sync`,
    `${wanted.join('\n')}\n`,
    300_000
  );
  if (kept.gone.length) shIn(ip, 'cd /; while read -r p; do rm -f "$p"; done; sync', `${kept.gone.join('\n')}\n`);
  expect(filesNow(ip, wanted).sort(), 'every file is written').toEqual([...kept.files].sort());
  const before = bootId(ip);
  newHostKey(ip);
  trySh(ip, 'sync; reboot', 15_000);
  await nextBoot(ip, before);
  expect(await waitFor(() => trySh(ip, 'ubus list flux.monitor') === 'flux.monitor', 120_000), 'Flux answers').toBe(
    true
  );
  expect(await waitFor(() => runningAps(ip) === kept.aps, 300_000, 5000), `Wi-Fi of ${ip} as before`).toBe(true);
  if (kept.online) expect(await waitFor(() => hasInternet(ip), 300_000, 8000), `${ip} is online`).toBe(true);
  expect(filesNow(ip, wanted).sort(), `${ip} has the files of before`).toEqual([...kept.files].sort());
  expect(
    filesNow(ip, kept.gone).filter((l) => !l.startsWith('none')),
    'deleted files stay deleted'
  ).toEqual([]);
  expect(sh(ip, 'cat /etc/apk/world'), 'wanted packages').toBe(kept.world);
  expect(uciChanges(ip), 'nothing staged').toBe('');
}
