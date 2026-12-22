// HTTPS redirect switch (U-R5r). Lockout path: the uhttpd change is applied with a 120 s rollback; turning
// it on from an http:// page hands the browser to https:// and warns about the self-signed certificate.
// Router calls are injectable.
import { startRollbackConfirm } from './confirm';
import { setHttpsRedirect } from './system';
import { toast } from './toast';

export const adminDeps = { setHttpsRedirect, startRollbackConfirm, toast };
export type AdminDeps = typeof adminDeps;

export const HTTPS_ROLLBACK_SEC = 120;

/** true when the change is staged and the confirm started; `onRevert` restores the switch. */
export async function httpsRedirectRun(
  want: boolean,
  pageProtocol: string,
  onRevert: () => void,
  deps: AdminDeps = adminDeps
): Promise<boolean> {
  try {
    await deps.setHttpsRedirect(want);
    const toHttps = want && pageProtocol === 'http:';
    deps.startRollbackConfirm(want ? 'HTTPS redirect on' : 'HTTPS redirect off', {
      timeout: HTTPS_ROLLBACK_SEC,
      configs: ['uhttpd'],
      ...(toHttps ? { newProtocol: 'https:' as const } : {}),
      warnings: toHttps
        ? [
            "This page moves to https://. If your browser warns about the router's self-signed certificate, accept it, then press Keep before the timer ends."
          ]
        : [],
      onRevert
    });
    return true;
  } catch (e) {
    deps.toast((e instanceof Error && e.message) || 'Could not update HTTPS redirect', 'error');
    return false;
  }
}
