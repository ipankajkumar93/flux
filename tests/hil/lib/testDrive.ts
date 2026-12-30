// A drive without a USB port: an image with a real file system, made on this computer and mounted on the Gateway below
// /mnt, where Flux looks for drives. Pulling it out = the mount and the device are gone at once. Lives in /tmp only.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { GW, SSH_OPTS, sh, trySh } from './router';

export type Fs = 'ext4' | 'exfat' | 'ntfs';
const MAKE: Record<Fs, string[]> = {
  ext4: ['mkfs.ext4', '-q', '-F'],
  exfat: ['mkfs.exfat', '-q'],
  ntfs: ['mkntfs', '-F', '-q']
};
/** What the router needs besides its own ext4 support. */
export const DRIVE_PACKAGES = ['losetup', 'kmod-fs-exfat', 'kmod-fs-ntfs3'];

export interface Drive {
  /** /mnt/hil-<name> */
  at: string;
  /** The device behind it, as /dev/loop3. */
  dev(): string;
  plug(): void;
  pull(): void;
}

function send(file: string, to: string): void {
  const packed = execFileSync('gzip', ['-c', file], { maxBuffer: 64 << 20 });
  execFileSync('ssh', [...SSH_OPTS, `root@${GW}`, `gunzip -c > ${to}`], { input: packed, timeout: 120_000 });
}

export function testDrive(name: string, fs: Fs, mb = 24): Drive {
  if (!/^[a-z0-9]+$/.test(name)) throw new Error(`bad name ${name}`);
  const img = `/tmp/hil-drive-${name}.img`;
  const at = `/mnt/hil-${name}`;
  const dir = mkdtempSync(join(tmpdir(), 'hil-drive-'));
  try {
    const file = join(dir, 'img');
    execFileSync('truncate', ['-s', `${mb}M`, file]);
    const [cmd, ...args] = MAKE[fs] as [string, ...string[]];
    execFileSync(cmd, [...args, file], { stdio: 'ignore' });
    send(file, img);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const dev = () => sh(GW, `losetup -j ${img} | cut -d: -f1 | head -1`);
  const drive: Drive = {
    at,
    dev,
    plug() {
      sh(GW, `mkdir -p ${at}; d=$(losetup -f --show ${img}); mount -t ${fs === 'ntfs' ? 'ntfs3' : fs} $d ${at}`);
      expect(trySh(GW, `grep -q ' ${at} ' /proc/mounts && echo y`), `${at} is mounted`).toBe('y');
    },
    pull() {
      sh(GW, `sync; umount -l ${at}; for d in $(losetup -j ${img} | cut -d: -f1); do losetup -d $d; done; rmdir ${at}`);
    }
  };
  drive.plug();
  return drive;
}
/** Writes a file that is not text (the router has no base64). */
export function putBytes(path: string, bytes: Buffer): void {
  if (!/^\/mnt\/hil-[a-z0-9]+\/[\w.-]+$/.test(path)) throw new Error(`not on a test drive: ${path}`);
  execFileSync('ssh', [...SSH_OPTS, `root@${GW}`, `cat > ${path}; sync`], { input: bytes, timeout: 60_000 });
}
/** Takes every test drive away. Call it before the packages go. */
export function dropDrives(): void {
  trySh(
    GW,
    `[ ! -x /etc/init.d/ksmbd ] || /etc/init.d/ksmbd stop; [ ! -x /etc/init.d/minidlna ] || /etc/init.d/minidlna stop
for m in /mnt/hil-*; do [ -d "$m" ] || continue; umount "$m" 2>/dev/null || umount -l "$m" 2>/dev/null; rmdir "$m" 2>/dev/null; done
for i in /tmp/hil-drive-*.img; do [ -e "$i" ] || continue; for d in $(losetup -j "$i" | cut -d: -f1); do losetup -d $d; done; rm -f "$i"; done; true`,
    60_000
  );
  expect(sh(GW, 'ls -d /mnt/hil-* /tmp/hil-drive-* 2>/dev/null; true'), 'no test drive is left').toBe('');
}

/** The share as a computer in the LAN uses it, without a password. Returns what smbclient said and how it ended. */
export function share(command: string, name = 'Flux'): { ok: boolean; said: string } {
  const r = spawnSync('smbclient', [`//${GW}/${name}`, '-N', '-m', 'SMB3', '-s', '/dev/null', '-c', command], {
    encoding: 'utf8',
    timeout: 40_000
  });
  if (r.error) throw r.error;
  const said = `${r.stdout}${r.stderr}`;
  return { ok: r.status === 0 && !/NT_STATUS_/.test(said), said: said.trim() };
}
/** The text of a file in the share; null when it cannot be read. */
export function readShared(path: string, name = 'Flux'): string | null {
  const dir = mkdtempSync(join(tmpdir(), 'hil-share-'));
  try {
    const to = join(dir, 'file');
    if (!share(`get "${path}" "${to}"`, name).ok) return null;
    return execFileSync('cat', [to], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
