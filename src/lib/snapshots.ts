// U-TD7b: Flux configuration snapshots + browser-side WebCrypto AES-GCM download encryption.
import { fitOtherModel } from './otherModel';
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { editCrontab, readCrontab, replaceMarkedCronLines } from './services';
import { getWholeUciConfig, noUciIfMissing } from './schemas';
import { parseUciFile } from './uciText';
import { planRestore, stageRestore, type RestoreOp } from './changeHistory';

export const SNAPSHOT_CRON_TAG = '# flux-snapshot';
export const HEAL_REPORT_PATH = '/etc/flux/heal-report.json';

export type SnapshotSchedule = 'off' | 'daily' | 'weekly' | 'monthly';

export const SNAPSHOT_CRON_BY_SCHED: Record<Exclude<SnapshotSchedule, 'off'>, string> = {
  daily: `0 3 * * * /usr/libexec/rpcd/flux.snapshot call create --cron ${SNAPSHOT_CRON_TAG}`,
  weekly: `0 3 * * 0 /usr/libexec/rpcd/flux.snapshot call create --cron ${SNAPSHOT_CRON_TAG}`,
  monthly: `0 3 1 * * /usr/libexec/rpcd/flux.snapshot call create --cron ${SNAPSHOT_CRON_TAG}`
};

export interface HealReport {
  ts: number;
  status: 'ok' | 'partial' | 'failed' | 'skipped';
  manifest_created: number;
  reinstalled: string[];
  missing: string[];
  errors: string[];
}

export interface SnapshotMeta {
  id: string;
  ts: number;
  label: string;
  reason: string;
  hash: string;
  bytes: number;
  files: string[];
}

export interface SnapshotFull {
  schema: number;
  id: string;
  ts: number;
  label: string;
  reason: string;
  hash: string;
  files: Record<string, string>;
}

export interface EncryptedSnapshotEnvelope {
  format: 'flux-snapshot-enc-v1';
  kdf: 'PBKDF2-SHA256';
  iter: number;
  salt: string;
  iv: string;
  ct: string;
}

export const SNAPSHOT_CRON_LINE = SNAPSHOT_CRON_BY_SCHED.weekly;

export function parseSnapshotSchedule(crontab: string): SnapshotSchedule {
  const line = crontab.split('\n').find((l) => l.includes(SNAPSHOT_CRON_TAG));
  if (!line) return 'off';
  if (line.trim().startsWith('0 3 * * * ')) return 'daily';
  if (line.trim().startsWith('0 3 1 * * ')) return 'monthly';
  return 'weekly';
}

export function updateSnapshotCron(crontab: string, schedule: SnapshotSchedule): string {
  return replaceMarkedCronLines(crontab, [SNAPSHOT_CRON_TAG], schedule === 'off' ? [] : [SNAPSHOT_CRON_BY_SCHED[schedule]]);
}

/** A read error is thrown (the UI shows it) instead of pretending the schedule is off. */
export async function loadSnapshotSchedule(client: UbusClient = defaultUbusClient): Promise<SnapshotSchedule> {
  return parseSnapshotSchedule(await readCrontab(client));
}

/** Through the shared crontab editor: a failed read aborts instead of wiping other jobs (C-72). */
export async function saveSnapshotSchedule(schedule: SnapshotSchedule): Promise<void> {
  if (schedule !== 'off' && !Object.keys(SNAPSHOT_CRON_BY_SCHED).includes(schedule))
    throw new Error(tr('monitor.badSchedule', 'Choose one of the schedules in the list.'));
  await editCrontab((cur) => updateSnapshotCron(cur, schedule));
}

export async function loadHealReport(client: UbusClient = defaultUbusClient): Promise<HealReport | null> {
  try {
    const res = await client.call<{ data?: string }>('file', 'read', { path: HEAL_REPORT_PATH });
    const raw = typeof res?.data === 'string' ? res.data : '';
    if (!raw.trim()) return null;
    const d = JSON.parse(raw) as Partial<HealReport>;
    if (!d || typeof d !== 'object' || typeof d.status !== 'string') return null;
    return {
      ts: Number(d.ts ?? 0),
      status: d.status === 'ok' || d.status === 'partial' || d.status === 'failed' ? d.status : 'skipped',
      manifest_created: Number(d.manifest_created ?? 0),
      reinstalled: Array.isArray(d.reinstalled) ? d.reinstalled.map(String) : [],
      missing: Array.isArray(d.missing) ? d.missing.map(String) : [],
      errors: Array.isArray(d.errors) ? d.errors.map(String) : []
    };
  } catch {
    return null;
  }
}

export interface SnapshotPreview {
  /** Files whose saved content differs from the router's current content. */
  changed: string[];
  /** False when the snapshot was taken on a different model (its settings may not fit this router). */
  sameDevice: boolean;
  fromModel: string;
  fromRelease: string;
  model: string;
}

type SnapReply = { ok?: boolean; error?: string; free_kb?: number };

/** Every flux.snapshot reply must say ok: a refusal is an error, never an empty answer. */
async function snapCall<T extends SnapReply>(method: string, params: Record<string, unknown>, client: UbusClient): Promise<T> {
  const res = await client.call<T>('flux.snapshot', method, params);
  if (!res || res.ok !== true) {
    const why = String(res?.error ?? 'unknown');
    if (why === 'no_space') {
      const free =
        typeof res?.free_kb === 'number' && Number.isFinite(res.free_kb)
          ? `${Math.max(0, Math.round(res.free_kb))} KB`
          : tr('firmware.snapNoSpaceUnknown', 'unknown space');
      throw new Error(
        tr('firmware.snapNoSpace', 'Not enough free storage to take a snapshot ({free} free). Free some space and try again.', {
          free
        })
      );
    }
    throw new Error(tr('firmware.snapRefused', 'The router refused the snapshot request ({error}).', { error: why }));
  }
  return res;
}

const SNAP_ID = /^[0-9]{1,14}-[0-9]{1,6}$/; // same shape flux.snapshot accepts
function checkId(id: string): void {
  if (!SNAP_ID.test(id)) throw new Error(tr('firmware.snapBadId', 'Unknown snapshot.'));
}

export async function stageSnapshotRestore(
  id: string,
  opts: { allowOtherDevice?: boolean } = {},
  client: UbusClient = defaultUbusClient
): Promise<{ stagedCount: number; changedFiles: string[]; nonUciFiles: string[] }> {
  const [preview, full] = await Promise.all([previewSnapshot(id, client), getSnapshot(id, client)]);
  if (!preview.sameDevice && !opts.allowOtherDevice) {
    throw new Error(
      tr('firmware.snapOtherDevice', 'This snapshot was taken on a {model}. Confirm restoring it onto this router first.', {
        model: preview.fromModel || tr('firmware.snapUnknownModel', 'different or unknown model')
      })
    );
  }
  const { plans, nonUciFiles } = await planFilesRestore(full.files, preview.changed, client, !preview.sameDevice);
  const stagedCount = await stagePlans(plans, client);
  return { stagedCount, changedFiles: preview.changed, nonUciFiles };
}

export interface FilePlan {
  cfg: string;
  ops: RestoreOp[];
}

/**
 * What restoring `paths` from `files` changes in the live configs. Plans every config first: one
 * unreadable config or missing copy plans (and so stages) nothing at all. Files outside
 * /etc/config are listed in `nonUciFiles` (never restored by the UI).
 */
export async function planFilesRestore(
  files: Record<string, string>,
  paths: readonly string[],
  client: UbusClient = defaultUbusClient,
  /** Taken on another model: its ports, radios and LEDs are left out (otherModel.ts). */
  otherModel = false
): Promise<{ plans: FilePlan[]; nonUciFiles: string[] }> {
  const plans: FilePlan[] = [];
  const nonUciFiles: string[] = [];
  for (const path of paths) {
    const cfg = path.startsWith('/etc/config/') ? path.slice('/etc/config/'.length) : '';
    if (!/^[a-z0-9_-]+$/.test(cfg)) {
      nonUciFiles.push(path);
      continue;
    }
    const raw = files[path];
    if (typeof raw !== 'string') {
      throw new Error(tr('firmware.snapMissingFile', 'The snapshot has no copy of {path}.', { path }));
    }
    const current = await getWholeUciConfig(cfg, client).catch(noUciIfMissing);
    const old = parseUciFile(raw);
    plans.push({ cfg, ops: planRestore(otherModel ? fitOtherModel(cfg, old, current) : old, current) });
  }
  return { plans, nonUciFiles };
}

/** Stages planned restores in the Changes Bar (applied later with rollback); returns how many. */
export async function stagePlans(plans: readonly FilePlan[], client: UbusClient = defaultUbusClient): Promise<number> {
  let stagedCount = 0;
  for (const p of plans) if (p.ops.length) stagedCount += await stageRestore(p.cfg, p.ops, client);
  return stagedCount;
}

export async function listSnapshots(client: UbusClient = defaultUbusClient): Promise<SnapshotMeta[]> {
  const res = await snapCall<SnapReply & { snapshots?: SnapshotMeta[] }>('list', {}, client);
  return Array.isArray(res.snapshots) ? res.snapshots : [];
}

export async function createSnapshot(
  label = 'Before upgrade',
  reason = 'manual',
  client: UbusClient = defaultUbusClient
): Promise<{ id: string; dedup: boolean }> {
  const res = await snapCall<SnapReply & { id?: string; dedup?: boolean }>('create', { label, reason }, client);
  return { id: String(res.id ?? ''), dedup: res.dedup === true };
}

export async function getSnapshot(id: string, client: UbusClient = defaultUbusClient): Promise<SnapshotFull> {
  checkId(id);
  const res = await snapCall<SnapReply & { snapshot?: SnapshotFull }>('get', { id }, client);
  if (!res.snapshot || typeof res.snapshot.files !== 'object') {
    throw new Error(tr('firmware.snapCouldNotRead', 'Snapshot could not be read.'));
  }
  return res.snapshot;
}

export async function previewSnapshot(id: string, client: UbusClient = defaultUbusClient): Promise<SnapshotPreview> {
  checkId(id);
  const res = await snapCall<
    SnapReply & { changed?: string[]; same_device?: boolean; from_model?: string; from_release?: string; model?: string }
  >('preview', { id }, client);
  return {
    changed: Array.isArray(res.changed) ? res.changed.map(String) : [],
    sameDevice: res.same_device === true,
    fromModel: String(res.from_model ?? ''),
    fromRelease: String(res.from_release ?? ''),
    model: String(res.model ?? '')
  };
}

export async function deleteSnapshot(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  checkId(id);
  await snapCall('delete', { id }, client);
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
}

function fromB64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iter: number): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptSnapshot(plainJson: string, passphrase: string): Promise<EncryptedSnapshotEnvelope> {
  const iter = 100000;
  const saltBuf = new ArrayBuffer(16);
  const salt = new Uint8Array(saltBuf);
  const ivBuf = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuf);
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);
  const key = await deriveKey(passphrase, salt, iter);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plainJson)));
  return {
    format: 'flux-snapshot-enc-v1',
    kdf: 'PBKDF2-SHA256',
    iter,
    salt: toB64(salt),
    iv: toB64(iv),
    ct: toB64(ct)
  };
}

/** PBKDF2 rounds a file may ask for: an imported file is untrusted (a huge count would hang the page). */
export const KDF_ITER_RANGE = { min: 100000, max: 2000000 } as const;

export async function decryptSnapshot(env: EncryptedSnapshotEnvelope, passphrase: string): Promise<string> {
  if (!Number.isInteger(env.iter) || env.iter < KDF_ITER_RANGE.min || env.iter > KDF_ITER_RANGE.max) {
    throw new Error(tr('firmware.snapBadFile', 'This is not a Flux snapshot file, or it is damaged.'));
  }
  const key = await deriveKey(passphrase, fromB64(env.salt), env.iter);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(env.iv) }, key, fromB64(env.ct));
  return new TextDecoder().decode(pt);
}

export function triggerJsonDownload(filename: string, body: string): void {
  const blob = new Blob([body], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
