// LED Configuration page helpers (U-R5m): dirty tracking, field checks, LED name choices and the
// trigger to pick when the chosen LED changes.
import {
  NETDEV_MODE_OPTIONS,
  type LedCfg,
  type LedNetDeviceOption,
  type NetdevMode,
  type SysfsLedInfo
} from './system';
import { isIntIn } from './validate';

const MODE_LABEL_MAP = new Map(NETDEV_MODE_OPTIONS.map((m) => [m.value, m.label]));

export function formatModeSummary(modes: NetdevMode[]): string {
  if (!modes.length) return '-- Please choose --';
  const labels = modes.map((m) => MODE_LABEL_MAP.get(m) ?? m);
  if (labels.length <= 2) return labels.join(', ');
  return `${labels.slice(0, 2).join(', ')} +${labels.length - 2}`;
}

export function toggleMode(modes: NetdevMode[], m: NetdevMode): NetdevMode[] {
  return modes.includes(m) ? modes.filter((x) => x !== m) : [...modes, m];
}

/** The saved fields of one rule, for dirty tracking. */
export const ledSnapshot = (l: LedCfg): string =>
  JSON.stringify({
    name: l.name,
    sysfs: l.sysfs,
    trigger: l.trigger,
    defaultOn: l.defaultOn,
    dev: l.dev,
    interval: l.interval,
    mode: l.mode,
    delayon: l.delayon,
    delayoff: l.delayoff
  });

export const isLedDirty = (l: LedCfg, origMap: Record<string, string>): boolean =>
  Boolean(origMap[l.id]) && ledSnapshot(l) !== origMap[l.id];

export interface LedFields {
  name: string;
  sysfs: string;
  trigger: string;
  interval: string;
  delayon: string;
  delayoff: string;
}

/** A number input bound to a draft gives a number, or null when cleared, not a string. */
const fieldText = (v: unknown): string => (v == null ? '' : String(v)).trim();

export function validateLedFields(f: LedFields): string {
  if (!f.name.trim() && !f.sysfs.trim()) return 'Enter a name or sysfs LED identifier.';
  if (f.sysfs.trim() && !/^[a-zA-Z0-9:._-]+$/.test(f.sysfs.trim())) {
    return 'Sysfs LED name may only contain letters, numbers, :, ., _, and -.';
  }
  const interval = fieldText(f.interval);
  if (f.trigger === 'netdev' && interval && !isIntIn(interval, 10, 60000)) {
    return 'Interval must be between 10 and 60000 ms (or leave blank for default).';
  }
  if (f.trigger === 'timer' && (!isIntIn(f.delayon, 1, 60000) || !isIntIn(f.delayoff, 1, 60000))) {
    return 'Blink timer delays must be between 1 and 60000 ms.';
  }
  return '';
}

/** Every LED name the router or its board file knows, plus the ones rules already use, sorted. */
export function sysfsChoicesOf(hw: SysfsLedInfo[], hints: { sysfs: string }[], leds: LedCfg[]): string[] {
  return Array.from(
    new Set([...hw.map((h) => h.sysfs), ...hints.map((h) => h.sysfs), ...leds.map((l) => l.sysfs).filter(Boolean)])
  ).sort((a, b) => a.localeCompare(b));
}

/** New-rule form: keep the trigger if this LED supports it, else its active one, else its first. */
export function triggerForNew(hw: SysfsLedInfo | undefined, current: string): string {
  const opts = hw?.triggers;
  if (!hw || !opts?.length || opts.some((t) => t.value === current)) return current;
  return opts.some((t) => t.value === hw.activeTrigger) ? hw.activeTrigger : opts[0]!.value; // length checked above
}

/** Existing rule: an LED without the current trigger falls back to its active one, its first, or default-on. */
export function triggerForRule(hw: SysfsLedInfo, current: string): string {
  if (hw.triggers.some((t) => t.value === current)) return current;
  return hw.triggers.some((t) => t.value === hw.activeTrigger)
    ? hw.activeTrigger
    : hw.triggers[0]?.value || 'default-on';
}

export interface LedDraft {
  name: string;
  sysfs: string;
  trigger: string;
  defaultOn: boolean;
  dev: string;
  interval: string;
  mode: NetdevMode[];
  delayOn: string;
  delayOff: string;
}

export const emptyLedDraft = (): LedDraft => ({
  name: '',
  sysfs: '',
  trigger: 'default-on',
  defaultOn: true,
  dev: 'br-lan',
  interval: '',
  mode: [],
  delayOn: '500',
  delayOff: '500'
});

/** After a load: pick a device the router has and a first LED (with a trigger it supports) for the form. */
export function draftAfterLoad(
  d: LedDraft,
  hw: SysfsLedInfo[],
  hints: { sysfs: string }[],
  leds: LedCfg[],
  devs: LedNetDeviceOption[]
): LedDraft {
  const next = { ...d };
  if (devs.length && !devs.some((x) => x.value === next.dev)) next.dev = devs[0]!.value; // length checked
  const choices = sysfsChoicesOf(hw, hints, leds);
  if (!next.sysfs && choices.length) {
    next.sysfs = choices[0]!; // length checked
    next.trigger = triggerForNew(
      hw.find((h) => h.sysfs === next.sysfs),
      next.trigger
    );
  }
  return next;
}
