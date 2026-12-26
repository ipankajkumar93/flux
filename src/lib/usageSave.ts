// Usage History > "Save across reboots". vnStat and nlbwmon keep their totals in RAM on OpenWrt, so a
// restart empties them. When flux.usage.persist is '1', /usr/libexec/flux/usage-save copies them to
// /etc/flux/usage/ (cron every 6 hours, restart, firmware update) and back at boot. Off by default.
import { errorCode } from './errors';
import { execOk } from './exec';
import { tr } from './i18n';
import { getUciSection } from './schemas';
import { editCrontab, replaceMarkedCronLines } from './services';
import { findExternalUciChanges, uciAdd, uciApply, uciRevert, uciSet } from './ubus';

const HELPER = '/usr/libexec/flux/usage-save';
const CRON_MARK = '# flux-usage';
const CRON_LINE = `23 */6 * * * ${HELPER} save </dev/null >/dev/null 2>&1 ${CRON_MARK}`;
const NOT_FOUND = 4;
/** The helper may stop and start both services once and waits for a busy database (5 s each). */
const HELPER_TIMEOUT_MS = 30_000;

/** Is saving on? False when it was never set; null when this user may not read the setting. */
export async function loadUsageSave(): Promise<boolean | null> {
  try {
    return (await getUciSection('flux', 'usage')).persist === '1';
  } catch (e) {
    return errorCode(e) === NOT_FOUND ? false : null;
  }
}

/** Turn saving on (and take the first copy now) or off (and delete the copies). Throws when it did not work. */
export async function setUsageSave(on: boolean): Promise<void> {
  if (Object.keys(await findExternalUciChanges(['flux'])).length > 0) {
    throw new Error(
      tr('usageSave.pendingChanges', 'Pending LuCI changes exist in /etc/config/flux. Review or discard them first.')
    );
  }
  const exists = await getUciSection('flux', 'usage').then(
    (s) => Object.keys(s).length > 0,
    (e: unknown) => {
      if (errorCode(e) === NOT_FOUND) return false;
      throw e;
    }
  );
  const values = { persist: on ? '1' : '0' };
  try {
    if (exists) await uciSet('flux', 'usage', values);
    else await uciAdd('flux', 'usage', 'usage', values);
    await uciApply();
  } catch (e) {
    await uciRevert('flux').catch(() => {});
    throw e;
  }
  await editCrontab((cur) => replaceMarkedCronLines(cur, [CRON_MARK], on ? [CRON_LINE] : []));
  await execOk(HELPER, [on ? 'save' : 'forget'], { timeoutMs: HELPER_TIMEOUT_MS, retries: 0 });
}
