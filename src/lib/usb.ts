// USB apps: attached storage, safe eject, SMB (ksmbd/samba4), and DLNA (minidlna).
import { call, uciGet, uciSet, uciAdd, uciDelete } from './ubus';
import { applyWithVerifiedConfirm } from './confirm';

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
  let data = '';
  try { const r = await call<any>('file', 'read', { path: '/proc/mounts' }); data = text(r?.data); } catch { /* */ }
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
    const r = await uciGet(SMB[server].config);
    const v = (r as any)?.values ?? r ?? {};
    let id: string | null = null, path = '', enabled = false, writable = false;
    for (const [sid, s] of Object.entries<any>(v)) {
      if (s?.['.type'] !== SMB[server].type) continue;
      // Only Flux's own share (C-71): other shares (e.g. made in LuCI) are never adopted.
      if (text(s.name) === SHARE_NAME) { id = sid; path = text(s.path); enabled = true; writable = text(s.read_only) === 'no'; break; }
    }
    return { installed: true, enabled, path, id, server, writable };
  } catch { return null; }
}

async function loadSmb(): Promise<ShareSvc> {
  return (await loadSmbFrom('ksmbd'))
    ?? (await loadSmbFrom('samba4'))
    ?? { installed: false, enabled: false, path: '', id: null };
}

async function loadDlna(): Promise<ShareSvc> {
  try {
    const r = await uciGet('minidlna');
    const v = (r as any)?.values ?? r ?? {};
    for (const [sid, s] of Object.entries<any>(v)) {
      if (s?.['.type'] !== 'minidlna') continue;
      return { installed: true, enabled: text(s.enabled) === '1', path: first(s.media_dir), id: sid };
    }
    return { installed: true, enabled: false, path: '', id: 'config' };
  } catch {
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
    const r = (await uciGet(config)) as { values?: Record<string, { name?: unknown }> };
    const sec = r?.values?.[id];
    if (!sec || text(sec.name) !== SHARE_NAME) throw new Error(`Share "${id}" is not Flux's own share; manage it in LuCI.`);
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
  await call('file', 'exec', { command: init, params: [on ? 'restart' : 'reload'] }).catch(() => {});
  if (on) await call('file', 'exec', { command: init, params: ['enable'] }).catch(() => {});
}

export async function setDlna(on: boolean, path: string, id: string | null): Promise<void> {
  const sid = id ?? 'config';
  const values: Record<string, unknown> = { enabled: on ? '1' : '0' };
  if (on && path) values.media_dir = [path];
  if (id) await uciSet('minidlna', sid, values);
  else await uciAdd('minidlna', 'minidlna', 'config', { enabled: on ? '1' : '0', media_dir: on && path ? [path] : [], friendly_name: 'Flux' });
  await applyWithVerifiedConfirm({ configs: ['minidlna'] });
  await call('file', 'exec', { command: '/etc/init.d/minidlna', params: [on ? 'restart' : 'stop'] }).catch(() => {});
  if (on) await call('file', 'exec', { command: '/etc/init.d/minidlna', params: ['enable'] }).catch(() => {});
}

export async function ejectMount(mountpoint: string): Promise<void> {
  if (!/^\/(mnt|media)\/[a-zA-Z0-9._-]+$/.test(mountpoint)) throw new Error('Unsafe mountpoint');
  // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","file","exec",{"command":"/bin/umount","params":["/mnt/usb"]}]}'
  const r = await call<any>('file', 'exec', { command: '/bin/umount', params: [mountpoint] }, { retries: 0 });
  if (r && typeof r.code === 'number' && r.code !== 0) {
    throw new Error(text(r.stderr) || 'Drive is busy');
  }
}
