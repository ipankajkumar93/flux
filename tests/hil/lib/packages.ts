// Optional packages a row needs but does not test: added and removed over SSH by exact name. The package database must
// be the same afterwards, and settings the package brought are taken away (apk keeps a changed one).
import { expect } from '@playwright/test';
import { sh, trySh } from './router';

const NAME = /^[a-z0-9][a-z0-9.+-]*$/;
const installed = (ip: string) => sh(ip, 'apk info 2>/dev/null | sort');

export interface PackageState {
  ip: string;
  world: string;
  all: string;
  configs: string;
}

export const packageState = (ip: string): PackageState => ({
  ip,
  world: sh(ip, 'cat /etc/apk/world'),
  all: installed(ip),
  configs: sh(ip, 'ls /etc/config')
});

export const hasPackage = (ip: string, name: string): boolean => sh(ip, `apk info -e ${name}; true`) !== '';

export function addPackage(ip: string, name: string): void {
  if (!NAME.test(name)) throw new Error(`bad package name ${name}`);
  expect(hasPackage(ip, name), `starts without ${name}`).toBe(false);
  // Flux's own update check may hold the package lock for a moment.
  const said = sh(
    ip,
    `for i in $(seq 30); do { apk update && apk add ${name}; } >/tmp/hil.apk 2>&1 && break; sleep 4; done; tail -3 /tmp/hil.apk; rm -f /tmp/hil.apk`,
    300_000
  );
  expect(hasPackage(ip, name), `${name} is installed: ${said}`).toBe(true);
}

/** Removes what `addPackage` or the page added. `paths` = folders the package leaves behind, below /etc or /tmp. */
export function dropPackages(before: PackageState, names: string[], paths: string[] = []): void {
  const { ip } = before;
  for (const n of names) {
    if (!NAME.test(n)) throw new Error(`bad package name ${n}`);
    if (before.world.split('\n').includes(n)) throw new Error(`${n} was there before the test`);
    if (!hasPackage(ip, n)) continue;
    trySh(ip, `[ ! -x /etc/init.d/${n} ] || /etc/init.d/${n} stop`, 60_000);
    trySh(ip, `apk del ${n}`, 180_000);
  }
  const had = new Set(before.configs.split('\n'));
  for (const c of sh(ip, 'ls /etc/config').split('\n')) if (c && !had.has(c)) sh(ip, `rm -f '/etc/config/${c}'`);
  for (const p of paths) {
    if (!/^\/(etc|tmp)\/[A-Za-z0-9_-]+$/.test(p)) throw new Error(`will not remove ${p}`);
    sh(ip, `rm -rf '${p}'`);
  }
  expect(sh(ip, 'cat /etc/apk/world'), 'the list of wanted packages as before').toBe(before.world);
  expect(installed(ip), 'the same packages as before').toBe(before.all);
}
