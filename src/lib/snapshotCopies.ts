// Snapshot copies off the router (U-SNAP-MORE, approved 2026-12-22):
// - Import: a downloaded snapshot file (plain or passphrase-encrypted) is checked and decrypted in
//   the browser and planned against the live configs. Nothing reaches the router until the staged
//   changes are applied (Changes Bar: apply-with-rollback + management-path guard).
// - USB: copy a stored snapshot to a USB drive (by hand, or every new one), read one back to restore.
// - Mesh: the Gateway and its Adopted APs keep each other's latest snapshot (flux.snapshot put_peer),
//   so a router that was reset can be recovered from a peer.
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getBeaconClient } from './beaconSession';
import { errorText } from './errors';
import { getUciConfig, noUciIfMissing } from './schemas';
import {
  decryptSnapshot,
  getSnapshot,
  listSnapshots,
  planFilesRestore,
  stagePlans,
  type EncryptedSnapshotEnvelope,
  type FilePlan,
  type SnapshotFull
} from './snapshots';
import type { MeshTarget } from './meshTargets';

/** Files a snapshot may carry: the same list flux.snapshot stores (TRACKED_PATHS). */
export const SNAPSHOT_PATHS: readonly string[] = [
  '/etc/config/flux',
  '/etc/config/firewall',
  '/etc/config/network',
  '/etc/config/wireless',
  '/etc/config/dhcp',
  '/etc/config/system',
  '/etc/flux/mesh-peers.json',
  '/etc/flux/mesh-removed.json',
  '/etc/crontabs/root'
];
export const SNAPSHOT_MAX_BYTES = 1048576;
const SNAP_ID = /^[0-9]{1,14}-[0-9]{1,6}$/;

export interface ImportedSnapshot extends SnapshotFull {
  manifest: { model: string; release: string };
}

export class SnapshotFileError extends Error {
  constructor(
    message: string,
    readonly reason: 'passphrase' | 'invalid'
  ) {
    super(message);
  }
}

const badFile = () =>
  new SnapshotFileError(tr('firmware.snapBadFile', 'This is not a Flux snapshot file, or it is damaged.'), 'invalid');

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

function isEnvelope(x: unknown): x is EncryptedSnapshotEnvelope {
  return (
    isObj(x) &&
    x.format === 'flux-snapshot-enc-v1' &&
    typeof x.salt === 'string' &&
    typeof x.iv === 'string' &&
    typeof x.ct === 'string' &&
    typeof x.iter === 'number'
  );
}

/** Same rules as the router's checkSnapshot: schema 1, known id shape, tracked files, text only. */
export function checkSnapshotShape(x: unknown): ImportedSnapshot {
  if (!isObj(x) || x.schema !== 1 || typeof x.id !== 'string' || !SNAP_ID.test(x.id) || !isObj(x.files)) {
    throw badFile();
  }
  const files: Record<string, string> = {};
  for (const [path, data] of Object.entries(x.files)) {
    if (!SNAPSHOT_PATHS.includes(path) || typeof data !== 'string') throw badFile();
    files[path] = data;
  }
  const man = isObj(x.manifest) ? x.manifest : {};
  const text = (v: unknown, max: number) => String(v ?? '').slice(0, max);
  return {
    schema: 1,
    id: x.id,
    ts: Number.isFinite(x.ts) ? Number(x.ts) : 0,
    label: text(x.label, 64),
    reason: text(x.reason, 24),
    hash: text(x.hash, 64),
    files,
    manifest: { model: text(man.model, 64), release: text(man.release, 32) }
  };
}

/**
 * Reads a snapshot file the user picked. An encrypted file needs `passphrase`: without one it
 * throws reason 'passphrase'; a wrong one throws the same reason with another message.
 */
export async function readSnapshotFile(text: string, passphrase = ''): Promise<ImportedSnapshot> {
  if (text.length > SNAPSHOT_MAX_BYTES * 2) throw badFile(); // encrypted base64 is ~1.33x
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw badFile();
  }
  if (isEnvelope(parsed)) {
    if (!passphrase) {
      throw new SnapshotFileError(
        tr('firmware.snapNeedPass', 'This snapshot is encrypted. Enter its passphrase.'),
        'passphrase'
      );
    }
    let plain: string;
    try {
      plain = await decryptSnapshot(parsed, passphrase);
    } catch (e) {
      if (e instanceof SnapshotFileError || (e instanceof Error && /not a Flux snapshot/.test(e.message)))
        throw badFile();
      throw new SnapshotFileError(
        tr('firmware.snapWrongPass', 'Wrong passphrase, or the file is damaged.'),
        'passphrase'
      );
    }
    try {
      parsed = JSON.parse(plain);
    } catch {
      throw badFile();
    }
  }
  return checkSnapshotShape(parsed);
}

export interface ImportPreview {
  /** Configs whose restore changes something (with what changes). */
  plans: FilePlan[];
  /** Files the snapshot has that the UI never restores (crontab, mesh lists). */
  nonUciFiles: string[];
  sameDevice: boolean;
  fromModel: string;
  model: string;
}

/** This router's model id: the same /etc/board.json field a snapshot's manifest records. */
export async function routerModel(client: UbusClient = defaultUbusClient): Promise<string> {
  const b = await client.call<{ model?: { id?: unknown } }>('luci-rpc', 'getBoardJSON', {}).catch(() => null);
  return String(b?.model?.id ?? '');
}

export async function previewImported(
  snap: ImportedSnapshot,
  client: UbusClient = defaultUbusClient
): Promise<ImportPreview> {
  const [model, planned] = await Promise.all([
    routerModel(client),
    planFilesRestore(snap.files, Object.keys(snap.files), client)
  ]);
  return {
    plans: planned.plans.filter((p) => p.ops.length > 0),
    nonUciFiles: planned.nonUciFiles,
    // Unknown on either side counts as different: the user then confirms.
    sameDevice: !!model && model === snap.manifest.model,
    fromModel: snap.manifest.model,
    model
  };
}

/** Stages the restore of an imported snapshot (re-planned against the live configs right now). */
export async function stageImportedRestore(
  snap: ImportedSnapshot,
  opts: { allowOtherDevice?: boolean } = {},
  client: UbusClient = defaultUbusClient
): Promise<{ stagedCount: number; configs: string[]; nonUciFiles: string[] }> {
  const pv = await previewImported(snap, client);
  if (!pv.sameDevice && !opts.allowOtherDevice) {
    throw new Error(
      tr(
        'firmware.snapOtherDevice',
        'This snapshot was taken on a {model}. Confirm restoring it onto this router first.',
        {
          model: pv.fromModel || tr('firmware.snapUnknownModel', 'different or unknown model')
        }
      )
    );
  }
  const stagedCount = await stagePlans(pv.plans, client);
  return { stagedCount, configs: pv.plans.map((p) => p.cfg), nonUciFiles: pv.nonUciFiles };
}

// ---- USB ----

export interface UsbTarget {
  mount: string;
  device: string;
  fs: string;
  /** Snapshot ids on the drive, oldest first. */
  copies: string[];
}
export interface UsbState {
  targets: UsbTarget[];
  auto: boolean;
  autoMount: string;
}

type Reply = { ok?: boolean; error?: string };
async function snap<T extends Reply>(method: string, params: Record<string, unknown>, client: UbusClient): Promise<T> {
  const res = await client.call<T>('flux.snapshot', method, params);
  if (!res || res.ok !== true) {
    throw new Error(
      tr('firmware.snapRefused', 'The router refused the snapshot request ({error}).', {
        error: String(res?.error ?? 'unknown')
      })
    );
  }
  return res;
}

export async function loadUsbState(client: UbusClient = defaultUbusClient): Promise<UsbState> {
  const r = await snap<Reply & { targets?: unknown; auto?: boolean; auto_mount?: string }>('usb_targets', {}, client);
  const list = Array.isArray(r.targets) ? (r.targets as Record<string, unknown>[]) : [];
  return {
    targets: list.map((t) => ({
      mount: String(t.mount ?? ''),
      device: String(t.device ?? ''),
      fs: String(t.fs ?? ''),
      copies: Array.isArray(t.copies) ? t.copies.map(String).filter((id) => SNAP_ID.test(id)) : []
    })),
    auto: r.auto === true,
    autoMount: String(r.auto_mount ?? '')
  };
}

const MOUNT = /^\/mnt\/[A-Za-z0-9._-]{1,64}$/;
function checkMount(mount: string): void {
  if (!MOUNT.test(mount)) throw new Error(tr('firmware.usbBadMount', 'Choose a USB drive.'));
}

export async function copySnapshotToUsb(
  id: string,
  mount: string,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  if (!SNAP_ID.test(id)) throw new Error(tr('firmware.snapBadId', 'Unknown snapshot.'));
  checkMount(mount);
  await snap('copy_usb', { id, mount }, client);
}

export async function readUsbSnapshot(
  mount: string,
  name: string,
  client: UbusClient = defaultUbusClient
): Promise<ImportedSnapshot> {
  if (!SNAP_ID.test(name)) throw new Error(tr('firmware.snapBadId', 'Unknown snapshot.'));
  checkMount(mount);
  const r = await snap<Reply & { snapshot?: unknown }>('get_usb', { mount, name }, client);
  return checkSnapshotShape(r.snapshot);
}

/** "Copy every new snapshot to USB": flux.snapshot_cfg (read by flux.snapshot create). */
export async function saveUsbAuto(on: boolean, mount: string, client: UbusClient = defaultUbusClient): Promise<void> {
  if (mount) checkMount(mount);
  const flux = await getUciConfig('flux', client).catch(noUciIfMissing);
  const values = { usb_auto: on ? '1' : '0', usb_mount: mount };
  if (flux.snapshot_cfg?.['.type'] === 'snapshot_cfg') await client.uciSet('flux', 'snapshot_cfg', values);
  else await client.uciAdd('flux', 'snapshot_cfg', 'snapshot_cfg', values);
  await client.uciApply();
}

// ---- Mesh peers ----

export interface PeerCopy {
  from: string;
  id: string;
  ts: number;
  label: string;
  model: string;
  release: string;
  received: number;
  bytes: number;
}

/** A router name as a peer key ([A-Za-z0-9._-], starts with a letter or digit, ≤63). */
export function peerKey(name: string): string {
  const k = name
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 63);
  return k || 'router';
}

export async function listPeerCopies(client: UbusClient = defaultUbusClient): Promise<PeerCopy[]> {
  const r = await snap<Reply & { peers?: unknown }>('list_peer', {}, client);
  const list = Array.isArray(r.peers) ? (r.peers as Record<string, unknown>[]) : [];
  return list
    .map((p) => ({
      from: String(p.from ?? ''),
      id: String(p.id ?? ''),
      ts: Number(p.ts) || 0,
      label: String(p.label ?? ''),
      model: String(p.model ?? ''),
      release: String(p.release ?? ''),
      received: Number(p.received) || 0,
      bytes: Number(p.bytes) || 0
    }))
    .sort((a, b) => b.ts - a.ts);
}

export async function getPeerCopy(from: string, client: UbusClient = defaultUbusClient): Promise<ImportedSnapshot> {
  const r = await snap<Reply & { snapshot?: unknown }>('get_peer', { from: peerKey(from) }, client);
  return checkSnapshotShape(r.snapshot);
}

export async function deletePeerCopy(from: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await snap('delete_peer', { from: peerKey(from) }, client);
}

/** Newest snapshot by time (the router lists oldest first; never rely on the order). */
export function latestOf<T extends { ts: number }>(list: readonly T[]): T | undefined {
  return list.reduce<T | undefined>((best, x) => (!best || x.ts > best.ts ? x : best), undefined);
}

async function latestSnapshot(client: UbusClient): Promise<SnapshotFull | null> {
  const last = latestOf(await listSnapshots(client));
  return last ? getSnapshot(last.id, client) : null;
}

export interface PeerOutcome {
  ip: string;
  name: string;
  ok: boolean;
  /** This router's latest snapshot now stored on the AP. */
  sent: boolean;
  /** The AP's latest snapshot now stored here. */
  received: boolean;
  error?: string;
  signIn?: boolean;
}

/**
 * Swaps latest snapshots with every signed-in Adopted AP: ours goes to the AP, the AP's comes here.
 * Monitored APs keep independent settings and are left out. Every AP is reported, never skipped.
 */
export async function exchangeWithAdoptedAps(
  targets: MeshTarget[],
  selfName: string,
  opts: { client?: UbusClient; clientFor?: (ip: string) => UbusClient } = {}
): Promise<PeerOutcome[]> {
  const client = opts.client ?? defaultUbusClient;
  const clientFor = opts.clientFor ?? getBeaconClient;
  const aps = targets.filter((t) => t.kind === 'adopt');
  if (!aps.length) return [];
  const mine = await latestSnapshot(client);
  const out: PeerOutcome[] = [];
  for (const t of aps) {
    const row: PeerOutcome = { ip: t.ip, name: t.name, ok: false, sent: false, received: false };
    if (!t.signedIn) {
      out.push({
        ...row,
        signIn: true,
        error: tr('wifisched.apSignIn', 'Sign in to this access point on the Beacons page first.')
      });
      continue;
    }
    try {
      const ap = clientFor(t.ip);
      if (mine) {
        await snap('put_peer', { from: peerKey(selfName), snapshot: mine }, ap);
        row.sent = true;
      }
      const theirs = await latestSnapshot(ap);
      if (theirs) {
        await snap('put_peer', { from: peerKey(t.name), snapshot: theirs }, client);
        row.received = true;
      }
      out.push({ ...row, ok: true });
    } catch (e) {
      out.push({
        ...row,
        error: errorText(e, tr('firmware.peerFailed', 'Could not exchange snapshots with this access point.'))
      });
    }
  }
  return out;
}
