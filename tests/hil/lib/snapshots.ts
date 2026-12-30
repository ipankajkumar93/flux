// The snapshots a router keeps (/etc/flux/snapshots): read them, keep the owner's own safe during a test, and a drive
// to copy them to.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { SSH_OPTS, sh, trySh, ubus } from './router';

const DIR = '/etc/flux/snapshots';
const SAFE = '/root/.hil-snapshots.tgz';
export interface Snapshot {
  schema: number;
  id: string;
  ts: number;
  label: string;
  files: Record<string, string>;
  manifest: { model: string; release: string };
  [k: string]: unknown;
}
export const snapshotIds = (ip: string): string[] =>
  (ubus<{ snapshots?: { id: string }[] }>(ip, 'flux.snapshot', 'list').snapshots ?? []).map((s) => s.id);
export const readSnapshot = (ip: string, id: string): Snapshot =>
  ubus<{ snapshot: Snapshot }>(ip, 'flux.snapshot', 'get', { id }).snapshot;

const state = (ip: string) => sh(ip, `[ -d ${DIR} ] && cd ${DIR} && find . -type f -exec md5sum {} + | sort -k2; true`);
const kept = new Map<string, string>();
/** The owner's snapshots would be rotated away by a test that makes more than five. */
export function keepSnapshots(ip: string): void {
  expect(sh(ip, `[ -e ${SAFE} ] && echo there || echo none`), `no test left snapshots of ${ip} packed`).toBe('none');
  kept.set(ip, state(ip));
  sh(
    ip,
    `umask 077; cd /; if [ -d ${DIR} ]; then tar -czf ${SAFE} ${DIR.slice(1)}; else tar -czf ${SAFE} -T /dev/null; fi`
  );
}
export function putSnapshots(ip: string): void {
  const before = kept.get(ip);
  if (before === undefined) return;
  sh(ip, `tar -tzf ${SAFE} >/dev/null && rm -rf ${DIR} && tar -xzf ${SAFE} -C / && rm -f ${SAFE}`);
  expect(state(ip), `snapshots of ${ip} as before`).toBe(before);
  kept.delete(ip);
}

export const snapshotPanel = (page: Page) =>
  page.locator('.main .panel').filter({ has: page.getByRole('heading', { name: /^Snapshots/ }) });
/** Gives the page a snapshot file and hands back its text to the test's own temp folder only. */
export async function pickFile(page: Page, text: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'hil-snap-'));
  try {
    writeFileSync(join(dir, 'snapshot.json'), text, { mode: 0o600 });
    await page.locator('.sfi-input').setInputFiles(join(dir, 'snapshot.json'));
    await page.waitForTimeout(1000); // the page reads the file before the folder goes
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const DRIVE = '/mnt/hil-usb';
/** An ext4 drive under /mnt from a file in RAM: the same mount a USB stick gives, without the stick. */
export function plugDrive(ip: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'hil-usb-'));
  const img = join(dir, 'drive.img');
  try {
    execFileSync('mkfs.ext4', ['-q', '-F', img, '8M'], { stdio: 'ignore' });
    execFileSync('ssh', [...SSH_OPTS, `root@${ip}`, 'cat > /tmp/hil-usb.img'], { input: readFileSync(img) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  sh(ip, `mkdir -p ${DRIVE}; mount -t ext4 -o loop /tmp/hil-usb.img ${DRIVE}`);
  expect(sh(ip, 'cat /proc/mounts')).toMatch(new RegExp(`^/dev/loop\\d+ ${DRIVE} ext4 rw`, 'm'));
}
export function pullDrive(ip: string): void {
  trySh(ip, `umount ${DRIVE} 2>/dev/null; rmdir ${DRIVE} 2>/dev/null; rm -f /tmp/hil-usb.img; true`);
  expect(sh(ip, 'cat /proc/mounts'), 'the drive is gone').not.toContain(DRIVE);
}
