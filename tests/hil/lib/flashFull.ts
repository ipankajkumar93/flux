// A router whose storage is full, for a short time. The file is gone again after the test; if the test cannot do it,
// the router deletes it itself.
import { expect } from '@playwright/test';
import { sh, trySh } from './router';

const FILE = '/root/hil-fill';
export const freeKb = (ip: string): number => Number(sh(ip, "df -k /overlay | tail -1 | awk '{print $4}'"));

/** Fills /overlay with data that does not compress. `minutes`: after that the router frees it alone. */
export function fillFlash(ip: string, minutes = 5): number {
  expect(freeKb(ip), `${ip} has room before the test`).toBeGreaterThan(2048);
  const free = `sleep ${minutes * 60}; rm -f ${FILE}`;
  sh(ip, `(${free}) </dev/null >/dev/null 2>&1 & echo $! > /tmp/hil-fill.pid; true`);
  sh(
    ip,
    `dd if=/dev/urandom of=${FILE} bs=64k 2>/dev/null; dd if=/dev/urandom bs=1k 2>/dev/null >> ${FILE}; sync; true`,
    300_000
  );
  return freeKb(ip);
}
export function emptyFlash(ip: string): void {
  trySh(
    ip,
    `rm -f ${FILE}; sync; p=$(cat /tmp/hil-fill.pid) && kill $p $(pgrep -P $p) 2>/dev/null; rm -f /tmp/hil-fill.pid; true`,
    60_000
  );
  expect(sh(ip, `[ -e ${FILE} ] && echo there || echo gone`), `${ip}: the filler is gone`).toBe('gone');
}
