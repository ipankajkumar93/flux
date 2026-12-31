// Whether cron can run a schedule. The page offers lists only (cronPick); this is asked again where a task is saved. The router's cron (BusyBox) saves nothing of its complaints but a line in the
// log: "25" as an hour, day 0 or month 13 would stand in the list and never run (SVC-02; tried on 25.12.7).
import { daysFor } from './cronPick';
import { tr } from './i18n';

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const DAYS = 'sun mon tue wed thu fri sat'.split(' ');
const FIELDS = [
  { min: 0, max: 59, names: [], what: () => tr('cronCheck.minute', 'minute') },
  { min: 0, max: 23, names: [], what: () => tr('cronCheck.hour', 'hour') },
  { min: 1, max: 31, names: [], what: () => tr('cronCheck.day', 'day of the month') },
  { min: 1, max: 12, names: MONTHS, what: () => tr('cronCheck.month', 'month') },
  { min: 0, max: 7, names: DAYS, what: () => tr('cronCheck.weekday', 'day of the week') }
];

/** `*`, a value, a range (also over the end, "22-6"), each with an optional step, in a list with commas. */
function fieldOk(text: string, f: (typeof FIELDS)[number]): boolean {
  const value = (v: string) =>
    f.names.includes(v.toLowerCase()) || (/^\d{1,2}$/.test(v) && Number(v) >= f.min && Number(v) <= f.max);
  return text.split(',').every((part) => {
    const [range = '', step, ...more] = part.split('/');
    if (more.length) return false;
    if (step !== undefined && !(/^\d{1,2}$/.test(step) && Number(step) >= 1 && Number(step) <= f.max)) return false;
    const ends = range.split('-');
    return range === '*' || (ends.length <= 2 && ends.every(value));
  });
}

/** Why cron would not run this schedule, or ''. */
export function cronProblem(schedule: string): string {
  const parts = schedule.trim().split(/\s+/);
  if (parts.length !== 5)
    return tr('services.cronScheduleMustHave5', 'Cron schedule must have 5 fields (e.g. 0 4 * * *)');
  const bad = FIELDS.findIndex((f, i) => !fieldOk(parts[i]!, f)); // five parts, checked above
  const f = FIELDS[bad];
  if (!f) {
    // 30 and 31 February, 31 April and so on: cron takes them and never runs.
    const never =
      /^\d+$/.test(parts[3]!) &&
      parts[4] === '*' &&
      Number(parts[2]) > daysFor({ repeat: 'year', month: Number(parts[3]) }).length;
    return never ? tr('cronCheck.noSuchDay', 'Schedule: this month has no day {day}', { day: parts[2]! }) : '';
  }
  return tr('cronCheck.badField', 'Schedule: "{value}" is not a valid {field} ({min} to {max})', {
    value: parts[bad]!,
    field: f.what(),
    min: f.min,
    max: f.max
  });
}
