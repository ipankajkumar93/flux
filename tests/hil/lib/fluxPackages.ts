// Flux packages of another version on a router, and back. Rules from the accident of 2026-12-26: one router at a time,
// a dry run first that may touch nothing but Flux, never a pipe into /etc/apk/world, never `apk add` without names.
// The package files are not in the repository: HIL_FLUX_PKGS=<folder>/<version>/{flux,flux-full,flux-mesh}.apk, for
// example <folder>/0.4.2-r1/. The folder of the version that is installed now is needed to come back.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { expect } from '@playwright/test';
import { SSH_OPTS, sh, trySh, waitFor } from './router';

export const NAMES = ['flux', 'flux-full', 'flux-mesh'] as const;
const ROOT = process.env.HIL_FLUX_PKGS ?? '';
const KEEP = '/root/.hil-flux.tgz';
/** Everything that belongs to Flux besides its settings: also files a test build put there without a package. */
const FILES =
  '/www/flux /www/flux-home.html /usr/libexec/flux /usr/libexec/rpcd/flux.* /usr/share/flux /usr/share/rpcd/acl.d/flux* /etc/init.d/flux-* /etc/hotplug.d/*/*flux* /lib/upgrade/flux.sh /lib/upgrade/keep.d/flux';

export function fluxVersion(ip: string): string {
  const all = sh(
    ip,
    "apk list -I 2>/dev/null | sed -n 's/^\\(flux\\(-full\\|-mesh\\)\\?\\)-\\([0-9][^ ]*\\) .*/\\1=\\3/p' | sort"
  ).split('\n');
  const found = NAMES.map((n) => all.find((l) => l.startsWith(`${n}=`))?.slice(n.length + 1) ?? 'none');
  return new Set(found).size === 1 ? found[0]! : `mixed: ${all.join(' ')}`;
}
/** The version the feed offers instead ('' = none). Refreshes the lists on the router. */
export function offeredFlux(ip: string): string {
  const out = sh(
    ip,
    "apk update >/dev/null 2>&1; apk list -u 2>/dev/null | sed -n 's/^flux-\\([0-9][^ ]*\\) .*/\\1/p'; true",
    90_000
  );
  return out.split('\n')[0] ?? '';
}
const numbers = (v: string) => v.split(/\D+/).filter(Boolean).map(Number);
/** 0.4.2-r1 against 0.4.10-r1: by numbers. */
function compare(a: string, b: string): number {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
const complete = (v: string) => NAMES.every((n) => existsSync(`${ROOT}/${v}/${n}.apk`));
export const havePackages = (version: string): boolean =>
  ROOT !== '' && /^\d[\w.-]*$/.test(version) && complete(version);
/** The oldest version in the folder that is older than `than`; '' without one. */
export function oldestBelow(than: string): string {
  if (!ROOT || !existsSync(ROOT)) return '';
  return (
    readdirSync(ROOT)
      .filter((v) => /^\d[\w.-]*$/.test(v) && complete(v) && compare(v, than) < 0)
      .sort(compare)[0] ?? ''
  );
}

export interface KeptFlux {
  ip: string;
  version: string;
  world: string;
  others: string;
}
const others = (ip: string) => sh(ip, "apk list -I 2>/dev/null | grep -vE '^flux(-full|-mesh)?-[0-9]' | sort");

export function keepFlux(ip: string): KeptFlux {
  expect(sh(ip, `[ -e ${KEEP} ] && echo there || echo none`), `no test left Flux half-way on ${ip}`).toBe('none');
  const kept = { ip, version: fluxVersion(ip), world: sh(ip, 'cat /etc/apk/world'), others: others(ip) };
  expect(havePackages(kept.version), `package files of ${kept.version} to come back`).toBe(true);
  for (const n of NAMES) expect(kept.world.split('\n'), `${n} is wanted by name`).toContain(n);
  sh(
    ip,
    `cd /; umask 077; tar -czf ${KEEP} $(ls -d ${FILES} 2>/dev/null | sed 's#^/##'); tar -tzf ${KEEP} | grep -q '^www/flux/index.html'`,
    60_000
  );
  return kept;
}

/** Puts exactly this version on the router. The dry run must name the Flux packages only. */
export function installFlux(ip: string, version: string): void {
  if (!havePackages(version)) throw new Error(`no package files of Flux ${version} in HIL_FLUX_PKGS`);
  const world = sh(ip, 'cat /etc/apk/world');
  sh(ip, 'rm -rf /tmp/hil-flux; mkdir -p /tmp/hil-flux');
  try {
    for (const n of NAMES)
      execFileSync('ssh', [...SSH_OPTS, `root@${ip}`, `cat > /tmp/hil-flux/${n}.apk`], {
        input: readFileSync(`${ROOT}/${version}/${n}.apk`)
      });
    const files = NAMES.map((n) => `/tmp/hil-flux/${n}.apk`).join(' ');
    const plan = sh(ip, `apk add --simulate --allow-untrusted ${files} 2>&1`, 60_000);
    const steps = [...plan.matchAll(/^\(\s*\d+\/\d+\)\s+(\S+)\s+(\S+)/gm)].map((m) => ({ what: m[1]!, name: m[2]! }));
    expect(steps.length, `a plan for ${version}:\n${plan}`).toBeGreaterThan(0);
    for (const s of steps) {
      expect(NAMES as readonly string[], `only Flux is touched:\n${plan}`).toContain(s.name);
      expect(s.what, plan).not.toMatch(/Purging|Removing/);
    }
    sh(ip, `apk add --allow-untrusted ${files} 2>&1 | tail -4`, 180_000);
    // Installed from a file the three are pinned to it; by name they follow the feed again.
    sh(ip, `apk add ${NAMES.join(' ')} 2>&1 | tail -4`, 90_000);
  } finally {
    trySh(ip, 'rm -rf /tmp/hil-flux');
  }
  expect(fluxVersion(ip), `Flux on ${ip}`).toBe(version);
  expect(sh(ip, 'cat /etc/apk/world'), 'the list of wanted packages').toBe(world);
}

/** An old Flux without the files of the test build: they would make it look newer than it is. */
export function installOldFlux(ip: string, version: string): void {
  sh(ip, `rm -rf ${FILES}`);
  installFlux(ip, version);
}

/** Back to the version and the very files of the start. */
export async function restoreFlux(kept: KeptFlux): Promise<void> {
  const { ip } = kept;
  if (fluxVersion(ip) !== kept.version) installFlux(ip, kept.version);
  sh(ip, `tar -tzf ${KEEP} >/dev/null && rm -rf ${FILES} && tar -xzf ${KEEP} -C / && rm -f ${KEEP}`, 60_000);
  sh(ip, '/etc/init.d/rpcd restart; /etc/init.d/uhttpd restart; true');
  const up = () => trySh(ip, 'ubus call flux.mesh status >/dev/null && echo up') === 'up';
  expect(await waitFor(up, 60_000, 3000), `Flux answers on ${ip}`).toBe(true);
  expect(sh(ip, 'cat /etc/apk/world'), `wanted packages of ${ip}`).toBe(kept.world);
  expect(others(ip), `all other packages of ${ip}`).toBe(kept.others);
}
