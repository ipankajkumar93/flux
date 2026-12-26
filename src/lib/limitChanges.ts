/**
 * The changes a device's limits can get (pause, block, schedule, bandwidth), shared by Parental Controls and the
 * Device Inspector: what to write, how to tell the router kept it, and what to say.
 */
import { removeBandwidthLimit, saveBandwidthLimit } from './bandwidth';
import type { ControlTarget } from './controlPlacement';
import { bwSaveCheck, parentalPlan, type BwDraft, type ParentalDraft } from './deviceDrawer';
import { setBlocked } from './devices';
import { changeLimits, type DeviceLimits } from './fleetControls';
import { tr } from './i18n';
import { parentalChangeAllowed } from './meshMembership';
import { clearDevice, pauseDevice, scheduleDevice } from './parental';
import { toast } from './toast';
import type { UbusClient } from './ubus';

export interface LimitDevice {
  mac: string;
  name: string;
  /** Static IP; a download limit is keyed on it only (C-66). */
  reservedIp?: string | null;
}

export interface LimitChange {
  run: (client: UbusClient) => Promise<void>;
  /** True when the re-read limits show the change. */
  applied: (l: DeviceLimits) => boolean;
  ok: string;
  fail: string;
}

/** A change, a reason it cannot be saved, 'none' (already as wanted) or 'refused' (not possible here). */
export type LimitStep = LimitChange | { error: string } | 'none' | 'refused';

const macOf = (d: LimitDevice) => d.mac.toUpperCase();

/** `dhcpOff`: a Monitored AP that only bridges its clients; a limit set there would do nothing (HW-57). */
export function pauseStep(dev: LimitDevice, limits: DeviceLimits, dhcpOff: boolean): LimitStep {
  if (!parentalChangeAllowed(dhcpOff, true)) return 'refused';
  const ids = limits.parental?.pauseIds ?? [];
  return {
    run: (c) => pauseDevice(macOf(dev), dev.name, ids, c),
    applied: (l) => Boolean(l.parental?.paused),
    ok: tr('limitChanges.paused', 'Paused {name}', { name: dev.name }),
    fail: tr('limitChanges.couldNotPause', 'Could not pause')
  };
}

export function resumeStep(dev: LimitDevice, limits: DeviceLimits): LimitStep {
  const ids = limits.parental?.pauseIds;
  if (!ids?.length) return 'none';
  return {
    run: (c) => clearDevice(ids, c),
    applied: (l) => !l.parental?.paused,
    ok: tr('limitChanges.resumed', 'Resumed {name}', { name: dev.name }),
    fail: tr('limitChanges.couldNotResume', 'Could not resume')
  };
}

export function toggleBlockStep(dev: LimitDevice, limits: DeviceLimits, dhcpOff: boolean): LimitStep {
  const next = !limits.blocked;
  if (!parentalChangeAllowed(dhcpOff, next)) return 'refused';
  const { blockId } = limits;
  return {
    run: (c) => setBlocked(macOf(dev), dev.name, next, blockId, c),
    applied: (l) => l.blocked === next,
    ok: next
      ? tr('limitChanges.blocked', '{name} blocked', { name: dev.name })
      : tr('limitChanges.unblocked', '{name} unblocked', { name: dev.name }),
    fail: tr('limitChanges.couldNotChangeBlock', 'Could not change block state')
  };
}

export function scheduleStep(
  dev: LimitDevice,
  limits: DeviceLimits,
  draft: ParentalDraft,
  dhcpOff: boolean
): LimitStep {
  if (!parentalChangeAllowed(dhcpOff, draft.enabled)) return 'refused';
  const plan = parentalPlan(draft, limits.parental ?? null);
  if (plan.kind === 'error') return { error: plan.error };
  if (plan.kind === 'none') return 'none';
  if (plan.kind === 'clear') {
    return {
      run: (c) => clearDevice(plan.ids, c),
      applied: (l) => !l.parental?.scheduled,
      ok: tr('limitChanges.scheduleOff', 'Parental schedule turned off'),
      fail: tr('limitChanges.couldNotTurnOffSchedule', 'Could not turn off the schedule')
    };
  }
  const ids = limits.parental?.scheduleIds ?? [];
  return {
    run: (c) => scheduleDevice(macOf(dev), dev.name, plan.days, plan.from, plan.to, ids, c),
    applied: (l) => Boolean(l.parental?.scheduled),
    ok: tr('limitChanges.scheduleSaved', 'Schedule saved'),
    fail: tr('limitChanges.couldNotSaveSchedule', 'Could not save the schedule')
  };
}

export function bandwidthStep(dev: LimitDevice, draft: BwDraft, dhcpOff: boolean): LimitStep {
  if (!parentalChangeAllowed(dhcpOff, draft.enabled)) return 'refused';
  const chk = bwSaveCheck(draft, { mac: macOf(dev), name: dev.name, reservedIp: dev.reservedIp ?? null });
  if (!chk.ok) return { error: chk.error };
  const { limit } = chk;
  return {
    run: (c) => saveBandwidthLimit(limit, c),
    applied: (l) => l.bw?.enabled === limit.enabled,
    ok: limit.enabled
      ? tr('limitChanges.bwSaved', 'Bandwidth limit saved for {name}', { name: dev.name })
      : tr('limitChanges.bwPaused', 'Bandwidth limit paused for {name}', { name: dev.name }),
    fail: tr('limitChanges.couldNotApplyBw', 'Could not apply bandwidth limit')
  };
}

export function removeBandwidthStep(dev: LimitDevice, limits: DeviceLimits): LimitStep {
  if (!limits.bw) return 'none';
  return {
    run: (c) => removeBandwidthLimit(macOf(dev), c),
    applied: (l) => !l.bw,
    ok: tr('limitChanges.bwRemoved', 'Bandwidth limit removed for {name}', { name: dev.name }),
    fail: tr('limitChanges.couldNotRemoveBw', 'Could not remove bandwidth limit')
  };
}

/** Removes the pause and the schedule of a device. */
export function removeParentalStep(limits: DeviceLimits): LimitStep {
  const ids = limits.parental?.ids;
  if (!ids) return 'none';
  return {
    run: (c) => clearDevice(ids, c),
    applied: (l) => !l.parental?.ids.length,
    ok: tr('limitChanges.limitsRemoved', 'Limits removed'),
    fail: tr('limitChanges.couldNotRemoveLimits', 'Could not remove limits')
  };
}

/**
 * Runs a step on the router that owns the device's limits. True only once the change is re-read there (or there was
 * nothing to change). `start`/`done` run around the router part only; `done` also after a failure.
 */
export async function runLimitStep(
  step: LimitStep,
  where: { target: ControlTarget; selfIp: string; mac: string },
  { start, done }: { start: () => void; done: () => Promise<void> }
): Promise<boolean> {
  if (step === 'none') return true;
  if (step === 'refused') return false;
  if ('error' in step) {
    toast(step.error, 'error');
    return false;
  }
  start();
  try {
    await changeLimits(where.target, where.selfIp, where.mac.toUpperCase(), step.run, step.applied);
    toast(step.ok);
    return true;
  } catch (e) {
    toast(e instanceof Error && e.message ? `${step.fail}: ${e.message}` : step.fail, 'error');
    return false;
  } finally {
    await done();
  }
}
