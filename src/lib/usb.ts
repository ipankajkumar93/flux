// USB apps: attached storage, safe eject, SMB (ksmbd/samba4), and DLNA (minidlna).
import { tr } from './i18n';
import { uciSet, uciAdd, uciDelete } from './ubus';
import { execFile } from './exec';
import { applyWithVerifiedConfirm } from './confirm';
import { getUciConfig, readFileText } from './schemas';
import { isNotPresent } from './errors';

export interface UsbMount { device: string; mountpoint: string; fstype: string; }

export interface ShareSvc {
  installed: boolean;
  enabled: boolean;
  path: string;
  id: string | null;
  server?: SmbServer;
  /** SMB only: the share lets clients write (default is read-only). */
  writable?: boolean;
}

export type SmbServer = 'ksmbd' | 'samba4';
const SMB: Record<SmbServer, { config: string; type: string; init: string }> = {
  ksmbd: { config: 'ksmbd', type: 'share', init: '/etc/init.d/ksmbd' },
  samba4: { config: 'samba4', type: 'sambashare', init: '/etc/init.d/samba4' }
};

export interface UsbState {
  mounts: UsbMount[];
  smb: ShareSvc;
  dlna: ShareSvc;
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));
const SHARE_NAME = 'Flux';
const SYSTEM_MOUNT = /^\/($|rom|overlay|boot|etc|tmp|proc|sys|dev|lib|usr|www|root|var)(\/|$)/;

export function shareablePath(path: string, mounts: UsbMount[]): boolean {
  const p = path.trim().replace(/\/+$/, '');
  if (!p.startsWith('/') || p.includes('..')) return false;
  return mounts.some((m) => p === m.mountpoint || p.startsWith(m.mountpoint + '/'));
}

async function readMounts(): Promise<UsbMount[]> {
  // /proc/mounts always exists: a failed read is an error (Retry), not "no storage" (U-X5)
  const data = await readFileText('/proc/mounts');
  const out: UsbMount[] = [];
  for (const line of data.split('\n')) {
    const [dev, mnt, fs] = line.split(/\s+/);
    if (!dev || !mnt) continue;
    if (SYSTEM_MOUNT.test(mnt)) continue;
    if (/^\/dev\/(sd|mmcblk|nvme)/.test(dev) || /^\/(mnt|media)\//.test(mnt)) {
      out.push({ device: dev, mountpoint: mnt, fstype: fs || '' });
    }
  }
  return out;
}

async function loadSmbFrom(server: SmbServer): Promise<ShareSvc | null> {
  try {
    const v = await getUciConfig(SMB[server].config);
    let id: string | null = null, path = '', enabled = false, writable = false;
    for (const [sid, s] of Object.entries(v)) {
      if (s['.type'] !== SMB[server].type) continue;
      // Only Flux's own share (C-71): other shares (e.g. made in LuCI) are never adopted.
      if (text(s.name) === SHARE_NAME) { id = sid; path = text(s.path); enabled = true; writable = text(s.read_only) === 'no'; break; }
    }
    return { installed: true, enabled, path, id, server, writable };
  } catch (e) {
    if (!isNotPresent(e)) throw e; // a failed read is an error (Retry), not "not installed" (U-X5)
    return null;
  }
}

async function loadSmb(): Promise<ShareSvc> {
  return (await loadSmbFrom('ksmbd'))
    ?? (await loadSmbFrom('samba4'))
    ?? { installed: false, enabled: false, path: '', id: null };
}

async function loadDlna(): Promise<ShareSvc> {
  try {
    const v = await getUciConfig('minidlna');
    for (const [sid, s] of Object.entries(v)) {
      if (s['.type'] !== 'minidlna') continue;
      return { installed: true, enabled: text(s.enabled) === '1', path: first(s.media_dir), id: sid };
    }
    return { installed: true, enabled: false, path: '', id: 'config' };
  } catch (e) {
    if (!isNotPresent(e)) throw e;
    return { installed: false, enabled: false, path: '', id: null };
  }
}

export async function loadUsb(): Promise<UsbState> {
  const [mounts, smb, dlna] = await Promise.all([readMounts(), loadSmb(), loadDlna()]);
  return { mounts, smb, dlna };
}

export async function setSmb(on: boolean, path: string, id: string | null, server: SmbServer = 'ksmbd', writable = false): Promise<void> {
  const { config, type, init } = SMB[server];
  if (id) {
    // Enforced here too: never overwrite or delete a share Flux didn't create (C-71).
    const sec = (await getUciConfig(config))[id];
    if (!sec || text(sec.name) !== SHARE_NAME) throw new Error(tr('usb.shareIsNotFluxS', 'Share "{id}" is not Flux\'s own share; manage it in LuCI.', { id }));
  }
  if (on) {
    // Read-only by default (C-78): the share has no password, so write access means any device on the
    // LAN or guest network can change or delete the drive's files. Writing is an explicit opt-in.
    const values = writable
      ? { name: SHARE_NAME, path, read_only: 'no', guest_ok: 'yes', browseable: 'yes', create_mask: '0666', dir_mask: '0777' }
      : { name: SHARE_NAME, path, read_only: 'yes', guest_ok: 'yes', browseable: 'yes', create_mask: '0644', dir_mask: '0755' };
    if (id) await uciSet(config, id, values);
    else await uciAdd(config, type, undefined, values);
  } else if (id) {
    await uciDelete(config, id);
  }
  await applyWithVerifiedConfirm({ configs: [config] });
  await execFile(init, [on ? 'restart' : 'reload']).catch(() => {});
  if (on) await execFile(init, ['enable']).catch(() => {});
}

export async function setDlna(on: boolean, path: string, id: string | null): Promise<void> {
  const sid = id ?? 'config';
  const values: Record<string, unknown> = { enabled: on ? '1' : '0' };
  if (on && path) values.media_dir = [path];
  if (id) await uciSet('minidlna', sid, values);
  else await uciAdd('minidlna', 'minidlna', 'config', { enabled: on ? '1' : '0', media_dir: on && path ? [path] : [], friendly_name: 'Flux' });
  await applyWithVerifiedConfirm({ configs: ['minidlna'] });
  await execFile('/etc/init.d/minidlna', [on ? 'restart' : 'stop']).catch(() => {});
  if (on) await execFile('/etc/init.d/minidlna', ['enable']).catch(() => {});
}

export async function ejectMount(mountpoint: string): Promise<void> {
  if (!/^\/(mnt|media)\/[a-zA-Z0-9._-]+$/.test(mountpoint)) throw new Error(tr('usb.unsafeMountpoint', 'Unsafe mountpoint'));
  // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","file","exec",{"command":"/bin/umount","params":["/mnt/usb"]}]}'
  const r = await execFile('/bin/umount', [mountpoint], { retries: 0 });
  if (!r.ok) {
    throw new Error(r.stderr.trim() || 'Drive is busy');
  }
}
