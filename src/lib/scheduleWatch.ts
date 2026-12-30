// The router's own watcher for hours in firewall rules (/usr/libexec/flux/tz-watch, one cron line): People
// bedtimes (/etc/config/flux) and a device's Schedule (/etc/config/firewall).
// - nft compiles local hours to UTC when the rules load, so they are rebuilt when the UTC offset changes (DST).
// - With flow offloading on, open connections skip every rule: the firewall is reloaded in the minute a schedule
//   starts, which ends them (HW-75). That is why it runs every minute; most runs only look at one small file.
import { tr } from './i18n';
import { getUciConfig, noUciIfMissing, type UciSection } from './schemas';
import { editCrontab, readCrontab, replaceMarkedCronLines } from './services';
import type { UbusClient } from './ubus';

export const TZWATCH_CRON_MARK = '# flux-tzwatch';
export const TZWATCH_CRON_LINE = `* * * * * /usr/libexec/flux/tz-watch ${TZWATCH_CRON_MARK}`;

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

/** True when an enabled bedtime remains (ignoring `skipPerson`, whose sections are being removed). */
export function hasActiveBedtime(fluxVals: Record<string, UciSection>, skipPerson = '', extra = false): boolean {
  if (extra) return true;
  return Object.values(fluxVals).some(
    (s) => s['.type'] === 'bedtime' && text(s.enabled) !== '0' && text(s.person) !== skipPerson
  );
}

/** True when a device's Schedule (a firewall rule with hours, written by Parental Controls) is on. */
export function hasActiveDeviceSchedule(fwVals: Record<string, UciSection>): boolean {
  return Object.values(fwVals).some(
    (s) =>
      s['.type'] === 'rule' &&
      text(s.name).startsWith('Parental') &&
      s.enabled !== '0' &&
      Boolean(s.start_time || s.stop_time || s.weekdays)
  );
}

/**
 * Brings the cron line in step with what is saved on the router, after a change to a bedtime or a schedule. The
 * crontab is rewritten (and cron restarted) only when the line has to appear, change or go.
 */
export async function syncScheduleWatch(client: UbusClient): Promise<void> {
  const [fluxVals, fwVals] = await Promise.all([
    getUciConfig('flux', client).catch(noUciIfMissing),
    getUciConfig('firewall', client).catch(noUciIfMissing)
  ]);
  const active = hasActiveBedtime(fluxVals) || hasActiveDeviceSchedule(fwVals);
  try {
    const cron = await readCrontab(client);
    if (active ? cron.split('\n').includes(TZWATCH_CRON_LINE) : !cron.includes(TZWATCH_CRON_MARK)) return;
    await editCrontab((c) => replaceMarkedCronLines(c, [TZWATCH_CRON_MARK], active ? [TZWATCH_CRON_LINE] : []), client);
  } catch (e) {
    throw Object.assign(
      new Error(
        tr('scheduleWatch.failed', 'Saved, but the router could not set up its check for schedule times: {error}', {
          error: e instanceof Error ? e.message : String(e)
        })
      ),
      { cause: e }
    );
  }
}
