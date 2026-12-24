// Firmware upgrade, backup/restore (cgi-backup + cgi-io), keep-list, ASU check, and factory reset.
import { tr } from './i18n';
import { TIMEOUT_MS } from './defaults';
import { get } from 'svelte/store';
import { call, getSession } from './ubus';
import { execFile, type ExecResult } from './exec';
import { getBoard } from './net';
import { capabilities, hasUbusMethod } from './capabilities';
import { rebootingState } from './stores';
import { ExecReply, callChecked, readFileText } from './schemas';
import { errorText, errorCode } from './errors';

export interface FwInfo { model: string; firmware: string; target?: string | undefined; }

export async function firmwareInfo(): Promise<FwInfo> {
  const b = await getBoard();
  return { model: b.model, firmware: b.firmware, target: b.target };
}

export interface UploadResult { size: number; checksum: string; sha256sum?: string }

/**
 * Where rpcd's rpc-sys upgrade_test / upgrade_start / upgrade_clean look (rpcsys.so, same as LuCI).
 * HW-48 (VERIFIED 25.12.7): Flux uploaded to /tmp/firmware.img, so every check ran on a missing file
 * ("Image metadata not present"), Flash was never possible and the upload stayed in RAM.
 */
export const FIRMWARE_PATH = '/tmp/firmware.bin';

export async function uploadFirmware(file: File): Promise<UploadResult> {
  const fd = new FormData();
  fd.append('sessionid', getSession());
  fd.append('filename', FIRMWARE_PATH);
  fd.append('filemode', '600');
  fd.append('filedata', file, file.name);
  const res = await fetch('/cgi-bin/cgi-upload', { method: 'POST', body: fd });
  if (res.status === 404) throw new Error(tr('firmware.cgiIoMissing', 'cgi-io missing'));
  if (!res.ok) throw new Error(tr('firmware.uploadFailedHttp', 'upload failed (HTTP {status})', { status: res.status }));
  return res.json();
}

export interface TestResult { code: number; stdout: string; stderr: string }

export async function testFirmware(): Promise<TestResult> {
  const r = await callChecked(ExecReply, 'rpc-sys', 'upgrade_test', {});
  // Fail closed (C-73): only an explicit numeric 0 from the router means "image valid".
  const code = r.code ?? -1;
  const stderr = r.stderr || (code === -1 ? 'The router did not report a result for the image check.' : '');
  return { code, stdout: r.stdout, stderr };
}

export async function flashFirmware(keepSettings: boolean): Promise<void> {
  await call('rpc-sys', 'upgrade_start', { keep: keepSettings });
  // Only once the flash has started (C-74): a failed start must stay visible, not be hidden by the reload.
  rebootingState.set({ active: true, startedAt: Date.now(), reason: 'Flashing firmware & rebooting…' });
}

export async function cleanFirmware(): Promise<void> {
  await call('rpc-sys', 'upgrade_clean', {}).catch(() => {});
}

const BACKUP_PATH = '/tmp/flux-backup.tar.gz';

function triggerDownload(blob: Blob, hostname: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  // Local calendar date (toISOString is UTC: a backup taken after local midnight got yesterday's date).
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  a.href = url;
  a.download = `backup-${hostname || 'router'}-${stamp}.tar.gz`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Create and download a config backup archive (tries LuCI cgi-backup, falls back to sysupgrade + cgi-download). */
export async function downloadBackup(): Promise<void> {
  const b: { hostname: string } = await getBoard().catch(() => ({ hostname: 'router' }));

  // Prefer LuCI's native /cgi-bin/cgi-backup when present; fallback to sysupgrade + cgi-download.
  try {
    const made = (await execFile('sysupgrade', ['-b', BACKUP_PATH])).ok;
    if (made) {
      const body = new URLSearchParams({ sessionid: getSession(), path: BACKUP_PATH, filename: 'backup.tar.gz' });
      const res = await fetch('/cgi-bin/cgi-download', { method: 'POST', body });
      if (res.ok) {
        triggerDownload(await res.blob(), b.hostname);
        return;
      }
      if (res.status === 404) {
        const luciRes = await fetch('/cgi-bin/cgi-backup', {
          method: 'POST',
          body: new URLSearchParams({ sessionid: getSession() })
        });
        if (luciRes.ok) {
          triggerDownload(await luciRes.blob(), b.hostname);
          return;
        }
        throw new Error(tr('firmware.cgiIoMissing', 'cgi-io missing'));
      }
    }
  } catch (e) {
    if (errorText(e, '') === 'cgi-io missing') throw e;
  } finally {
    // The archive holds the router's secrets (keys, Wi-Fi passwords): never leave it in /tmp (C-74).
    // Always, also after a failed/unclear run: a partial archive may exist, and rm -f of nothing is harmless.
    await execFile('rm', ['-f', BACKUP_PATH]).catch(() => {});
  }
  throw new Error(tr('firmware.couldNotCreateBackup', 'Could not create backup'));
}

export async function restoreBackup(file: File): Promise<void> {
  const path = '/tmp/flux-restore.tar.gz';
  const fd = new FormData();
  fd.append('sessionid', getSession());
  fd.append('filename', path);
  fd.append('filemode', '600');
  fd.append('filedata', file, file.name);
  const up = await fetch('/cgi-bin/cgi-upload', { method: 'POST', body: fd });
  if (up.status === 404) throw new Error(tr('firmware.cgiIoMissing', 'cgi-io missing'));
  if (!up.ok) throw new Error(tr('firmware.uploadFailedHttp', 'upload failed (HTTP {status})', { status: up.status }));
  const r = await execFile('sysupgrade', ['-r', path]);
  if (!r.ok) {
    throw new Error(r.stderr.trim() || `restore exited ${r.code ?? 'without a status'}`);
  }
  rebootingState.set({ active: true, startedAt: Date.now(), reason: 'Restoring settings & rebooting…' });
  await call('system', 'reboot', {}).catch(() => execFile('/sbin/reboot').catch(() => {}));
}

export async function loadKeepList(): Promise<string> {
  try {
    return await readFileText('/etc/sysupgrade.conf');
  } catch { return ''; }
}

export async function saveKeepList(text: string): Promise<void> {
  await call('file', 'write', { path: '/etc/sysupgrade.conf', data: text, mode: 0o644 });
}

async function hasAclAccess(scope: string, object: string, fn: string): Promise<boolean> {
  try {
    const r = await call<{ access?: boolean }>('session', 'access', { scope, object, function: fn }, { retries: 0 });
    return Boolean(r?.access);
  } catch {
    return false;
  }
}

export async function factoryReset(): Promise<void> {
  const caps = get(capabilities);
  // listObjects('*') reveals registered methods even when the rpcd ACL denies them,
  // so verify session.access before calling rpc-sys.factory and fall back on denial.
  if (hasUbusMethod(caps, 'rpc-sys', 'factory') && await hasAclAccess('ubus', 'rpc-sys', 'factory')) {
    rebootingState.set({ active: true, startedAt: Date.now(), reason: 'Resetting router to factory defaults…' });
    try {
      await call('rpc-sys', 'factory', {}, { timeoutMs: TIMEOUT_MS.factoryReset, retries: 0 });
      return;
    } catch (e) {
      // Network drop / timeout after rpc-sys.factory usually means the router is already rebooting.
      if (errorCode(e) === -1 || errorCode(e) === 7) return;
      rebootingState.set({ active: false, startedAt: 0, reason: '' });
      if (errorCode(e) !== 6 && errorCode(e) !== -32002) throw e;
    }
  }

  // Stock LuCI (luci-mod-system.json) grants `/sbin/firstboot -r -y` rather than `-y` alone.
  if (await hasAclAccess('file', '/sbin/firstboot -r -y', 'exec')) {
    rebootingState.set({ active: true, startedAt: Date.now(), reason: 'Resetting router to factory defaults…' });
    try {
      const r2 = await execFile('/sbin/firstboot', ['-r', '-y'], { timeoutMs: TIMEOUT_MS.factoryReset, retries: 0 });
      if (!r2.ok) {
        // Fail safe: without a clean exit, do not go on as if the reset happened.
        rebootingState.set({ active: false, startedAt: 0, reason: '' });
        const detail = (r2.stderr || r2.stdout).trim();
        throw new Error(detail ? `Factory reset failed: ${detail}` : `Factory reset failed (exit ${r2.code ?? 'unknown'})`);
      }
      return;
    } catch (e) {
      if (errorCode(e) === -1 || errorCode(e) === 7) return;
      rebootingState.set({ active: false, startedAt: 0, reason: '' });
      if (errorCode(e) !== 6 && errorCode(e) !== -32002) throw e;
    }
  }

  // Fallback for rpcd ACLs (like flux.json) that grant /sbin/firstboot -y instead of rpc-sys.factory.
  // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","file","exec",{"command":"/sbin/firstboot","params":["-y"]}]}'
  const runFirstboot = (command: string) => execFile(command, ['-y'], { timeoutMs: TIMEOUT_MS.factoryReset, retries: 0 });

  let res: ExecResult;
  try {
    res = await runFirstboot('/sbin/firstboot');
  } catch (e) {
    if (errorCode(e) === 4 || errorCode(e) === 6 || errorCode(e) === -32002) {
      try {
        res = await runFirstboot('firstboot');
      } catch (e2) {
        if (errorCode(e2) === 6 || errorCode(e2) === -32002) {
          throw Object.assign(new Error(tr('firmware.factoryResetDeniedByRouter', 'Factory reset denied by router ACL (neither rpc-sys.factory nor /sbin/firstboot -y/-r -y is permitted).')), { cause: e2 });
        }
        throw Object.assign(new Error(errorText(e2, tr('firmware.factoryResetWasRejectedOr', 'Factory reset was rejected or timed out'))), { cause: e2 });
      }
    } else {
      throw Object.assign(new Error(errorText(e, tr('firmware.factoryResetWasRejectedOr', 'Factory reset was rejected or timed out'))), { cause: e });
    }
  }
  if (!res.ok) {
    const detail = (res.stderr || res.stdout).trim();
    throw new Error(detail ? `Factory reset failed: ${detail}` : `Factory reset failed (exit ${res.code ?? 'unknown'})`);
  }

  rebootingState.set({ active: true, startedAt: Date.now(), reason: 'Resetting router to factory defaults…' });
  await call('system', 'reboot', {}, { retries: 0 }).catch(() => execFile('/sbin/reboot', undefined, { retries: 0 }).catch(() => {}));
}

/** Browser-side check against OpenWrt's Attended Sysupgrade overview JSON. */
export async function checkOpenWrtRelease(): Promise<{ latest: string; url: string } | null> {
  try {
    const r = await fetch('https://sysupgrade.openwrt.org/json/v1/overview.json', { cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    const latest = String(j?.latest?.[0] || '');
    return latest ? { latest, url: 'https://firmware-selector.openwrt.org/' } : null;
  } catch { return null; }
}
