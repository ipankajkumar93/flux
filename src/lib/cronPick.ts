// A schedule chosen from lists (Services & Tasks): nothing is typed, so every choice is one that cron runs.
import { tr } from './i18n';

export type Repeat = 'minutes' | 'hour' | 'day' | 'week' | 'month' | 'year';
export interface SchedulePick {
  repeat: Repeat;
  /** Minutes between two runs, for "every few minutes". */
  every: number;
  hour: number;
  minute: number;
  /** Day of the week as cron writes it: "1", "0" for Sunday, "1-5", "0,6". */
  weekday: string;
  day: number;
  month: number;
}

export const DEFAULT_PICK: SchedulePick = {
  repeat: 'day',
  every: 15,
  hour: 4,
  minute: 0,
  weekday: '1',
  day: 1,
  month: 1
};
/** Parts of an hour only: cron starts anew each hour, "every 25 minutes" would run at 0, 25, 50 and 0. */
export const EVERY_MINUTES = [1, 2, 5, 10, 15, 20, 30];
export const HOURS = Array.from({ length: 24 }, (_, i) => i);
export const MINUTES = Array.from({ length: 60 }, (_, i) => i);
/** Days of each month; February with its 29th, which comes only in leap years. */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export const two = (n: number): string => String(n).padStart(2, '0');

/** The days that can be chosen: all 31 for every month, or those the month has. */
export const daysFor = (p: Pick<SchedulePick, 'repeat' | 'month'>): number[] =>
  Array.from({ length: p.repeat === 'year' ? (MONTH_DAYS[p.month - 1] ?? 31) : 31 }, (_, i) => i + 1);

export const repeatChoices = (): { value: Repeat; label: string }[] => [
  { value: 'minutes', label: tr('cronPick.minutes', 'Every few minutes') },
  { value: 'hour', label: tr('cronPick.hourly', 'Every hour') },
  { value: 'day', label: tr('cronPick.daily', 'Every day') },
  { value: 'week', label: tr('cronPick.weekly', 'Every week') },
  { value: 'month', label: tr('cronPick.monthly', 'Every month') },
  { value: 'year', label: tr('cronPick.yearly', 'Every year') }
];

export const weekdayChoices = (): { value: string; label: string }[] => [
  { value: '1', label: tr('cronPick.monday', 'Monday') },
  { value: '2', label: tr('cronPick.tuesday', 'Tuesday') },
  { value: '3', label: tr('cronPick.wednesday', 'Wednesday') },
  { value: '4', label: tr('cronPick.thursday', 'Thursday') },
  { value: '5', label: tr('cronPick.friday', 'Friday') },
  { value: '6', label: tr('cronPick.saturday', 'Saturday') },
  { value: '0', label: tr('cronPick.sunday', 'Sunday') },
  { value: '1-5', label: tr('cronPick.weekdays', 'Monday to Friday') },
  { value: '0,6', label: tr('cronPick.weekend', 'Saturday and Sunday') }
];

export const monthNames = (): string[] => [
  tr('cronPick.january', 'January'),
  tr('cronPick.february', 'February'),
  tr('cronPick.march', 'March'),
  tr('cronPick.april', 'April'),
  tr('cronPick.may', 'May'),
  tr('cronPick.june', 'June'),
  tr('cronPick.july', 'July'),
  tr('cronPick.august', 'August'),
  tr('cronPick.september', 'September'),
  tr('cronPick.october', 'October'),
  tr('cronPick.november', 'November'),
  tr('cronPick.december', 'December')
];

/** The five fields cron reads. */
export function cronOf(p: SchedulePick): string {
  if (p.repeat === 'minutes') return `${Number(p.every) === 1 ? '*' : `*/${p.every}`} * * * *`;
  if (p.repeat === 'hour') return `${p.minute} * * * *`;
  const at = `${p.minute} ${p.hour}`;
  if (p.repeat === 'week') return `${at} * * ${p.weekday}`;
  if (p.repeat === 'month') return `${at} ${p.day} * *`;
  if (p.repeat === 'year') return `${at} ${p.day} ${p.month} *`;
  return `${at} * * *`;
}

/** What a chosen day means in months or years that do not have it, or ''. */
export function rareDay(p: SchedulePick): string {
  if (p.repeat === 'month' && p.day > 28)
    return tr('cronPick.shortMonths', 'Months without a day {day} are skipped.', { day: p.day });
  if (p.repeat === 'year' && p.month === 2 && p.day === 29)
    return tr('cronPick.leapYears', '29 February comes only in leap years.');
  return '';
}

/** The choice in words: "Every Monday at 04:00". */
export function describePick(p: SchedulePick): string {
  const time = `${two(p.hour)}:${two(p.minute)}`;
  const day = weekdayChoices().find((d) => d.value === p.weekday)?.label ?? p.weekday;
  switch (p.repeat) {
    case 'minutes':
      return p.every === 1
        ? tr('cronPick.sayMinute', 'Every minute')
        : tr('cronPick.sayMinutes', 'Every {n} minutes', { n: p.every });
    case 'hour':
      return tr('cronPick.sayHour', 'Every hour at minute {m}', { m: two(p.minute) });
    case 'week':
      return /^\d$/.test(p.weekday)
        ? tr('cronPick.sayWeekday', 'Every {day} at {time}', { day, time })
        : tr('cronPick.sayWeekdays', '{day} at {time}', { day, time });
    case 'month':
      return tr('cronPick.sayMonth', 'Every month on day {day} at {time}', { day: p.day, time });
    case 'year':
      return tr('cronPick.sayYear', 'Every year on {day} {month} at {time}', {
        day: p.day,
        month: monthNames()[p.month - 1] ?? p.month,
        time
      });
    default:
      return tr('cronPick.sayDay', 'Every day at {time}', { time });
  }
}
