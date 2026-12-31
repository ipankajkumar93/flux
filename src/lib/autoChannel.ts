// Channel Scanner > Automatic channel, for this router and its Adopted APs. Each router measures and
// decides for itself (/usr/libexec/flux/auto-channel.uc, cron); this reads what it found and sets the mode.
import { getBeaconClient } from './beaconSession';
import { errorCode, errorText } from './errors';
import { tr } from './i18n';
import { meshTargets, type MeshTarget } from './meshTargets';
import { getUciConfig, noUciIfMissing, readFileText } from './schemas';
import { editCrontab, replaceMarkedCronLines } from './services';
import { defaultUbusClient, type UbusClient } from './ubus';

export type AutoChannelMode = 'off' | 'suggest' | 'auto';

const STATE_PATH = '/tmp/flux-autochan.json';
const CRON_MARK = '# flux-autochan';
const CRON_LINE = `*/15 * * * * /usr/libexec/flux/auto-channel.uc </dev/null >/dev/null 2>&1 ${CRON_MARK}`;
const NOT_FOUND = 4;
const NO_PERMISSION = 6;
/** Four measurements, 15 minutes apart, make the hour the router decides on. */
const FULL_HOUR = 4;
const BUSY = 50;
/** Older than this (seconds): the check is not running. */
const STALE = 3600;

export interface AutoChannelRadio {
  id: string;
  band: string;
  channel: number;
  /** % of the time others used the channel, averaged over the last hour; null while there is no reading. */
  busy: number | null;
  /** A full hour was measured. */
  settled: boolean;
  /** Why the channel must stay: its own Wi-Fi uplink, or a wireless link between routers. */
  fixed: '' | 'uplink' | 'backhaul';
  /** The clearly better channel, when the current one stayed busy. */
  better: number | null;
  /** It looked for a better channel today and found none. */
  noneBetter: boolean;
  moved: { from: number; to: number; at: number; ok: boolean } | null;
}

export interface AutoChannelRouter {
  /** '' = the router Flux runs on. */
  ip: string;
  name: string;
  mode: AutoChannelMode;
  radios: AutoChannelRadio[];
  /** 'signIn' and 'update' are for the person to solve; 'failed' carries `error`. */
  problem: '' | 'signIn' | 'update' | 'failed';
  error?: string;
}

const rec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0);

/** What the router's own check wrote. Nothing usable (first run, old file) = no radios. */
export function parseAutoChannelState(data: string, nowSec: number): AutoChannelRadio[] {
  let state: Record<string, unknown>;
  try {
    state = rec(JSON.parse(data));
  } catch {
    return [];
  }
  if (nowSec - int(state.checked) > STALE) return [];
  return Object.entries(rec(state.radios))
    .map(([id, raw]): AutoChannelRadio => {
      const r = rec(raw);
      const samples = Array.isArray(r.samples) ? r.samples.filter((n): n is number => typeof n === 'number') : [];
      const better = rec(r.better);
      const moved = rec(r.moved);
      return {
        id,
        band: String(r.band ?? ''),
        channel: int(r.channel),
        busy: samples.length ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length) : null,
        settled: samples.length >= FULL_HOUR,
        fixed: r.fixed === 'uplink' || r.fixed === 'backhaul' ? r.fixed : '',
        better: int(better.ch) || null,
        noneBetter: int(r.none) > 0,
        moved: int(moved.to)
          ? { from: int(moved.from), to: int(moved.to), at: int(moved.at), ok: moved.ok === true }
          : null
      };
    })
    .filter((r) => r.channel > 0)
    .sort((a, b) => a.band.localeCompare(b.band));
}

export function bandName(band: string): string {
  return band === '24' ? '2.4 GHz' : band === '5' ? '5 GHz' : band === '6' ? '6 GHz' : band;
}

/** One plain sentence about a radio, with the tone of its badge. */
export function radioVerdict(
  r: AutoChannelRadio,
  mode: AutoChannelMode
): { tone: 'ok' | 'warn' | 'off'; text: string } {
  if (r.fixed === 'uplink') {
    return { tone: 'off', text: tr('autoChannel.uplink', 'Stays: this radio also receives your internet over Wi-Fi') };
  }
  if (r.fixed === 'backhaul') {
    return { tone: 'off', text: tr('autoChannel.backhaul', 'Stays: this radio links your routers over Wi-Fi') };
  }
  if (r.better) {
    return mode === 'auto'
      ? { tone: 'warn', text: tr('autoChannel.movesTonight', 'Moves to channel {ch} tonight', { ch: r.better }) }
      : { tone: 'warn', text: tr('autoChannel.clearer', 'Clearer channel available') };
  }
  if (r.moved && !r.moved.ok) {
    return {
      tone: 'warn',
      text: tr('autoChannel.moveFailed', 'Channel {to} did not start, so it went back to {from}', {
        to: r.moved.to,
        from: r.moved.from
      })
    };
  }
  if (r.busy === null) return { tone: 'off', text: tr('autoChannel.measuring', 'Measuring') };
  if (r.busy >= BUSY) {
    return r.settled && r.noneBetter
      ? { tone: 'warn', text: tr('autoChannel.noneBetter', 'Busy, but no other channel is clearly better') }
      : { tone: 'warn', text: tr('autoChannel.busyNow', 'Busy') };
  }
  return { tone: 'ok', text: tr('autoChannel.fine', 'Clear enough') };
}

const asMode = (v: unknown): AutoChannelMode => (v === 'off' || v === 'auto' ? v : 'suggest');

async function readOne(client: UbusClient): Promise<Pick<AutoChannelRouter, 'mode' | 'radios' | 'problem'>> {
  const flux = await getUciConfig('flux', client).catch(noUciIfMissing);
  const mode = asMode(flux.autochan?.mode);
  if (mode === 'off') return { mode, radios: [], problem: '' };
  try {
    const [data, clock] = await Promise.all([
      readFileText(STATE_PATH, client, { retries: 0 }),
      client.call<{ result?: number }>('luci', 'getUnixtime', {}, { retries: 0 }).catch(() => ({ result: undefined }))
    ]);
    return { mode, radios: parseAutoChannelState(data, clock?.result ?? Date.now() / 1000), problem: '' };
  } catch (e) {
    if (errorCode(e) === NOT_FOUND) return { mode, radios: [], problem: '' };
    // An older Flux on that router: its permissions do not know the file yet.
    if (errorCode(e) === NO_PERMISSION) return { mode, radios: [], problem: 'update' };
    throw e;
  }
}

/** This router first, then every Adopted AP; one that cannot be read says why. */
export async function loadAutoChannel(
  selfName: string,
  targets?: MeshTarget[],
  clientFor: (ip: string) => UbusClient = getBeaconClient
): Promise<AutoChannelRouter[]> {
  const aps = (targets ?? (await meshTargets())).filter((t) => t.kind === 'adopt');
  const self: AutoChannelRouter = { ip: '', name: selfName, ...(await readOne(defaultUbusClient)) };
  const rest = await Promise.all(
    aps.map(async (t): Promise<AutoChannelRouter> => {
      const base = { ip: t.ip, name: t.name, mode: 'suggest' as const, radios: [] };
      if (!t.signedIn) return { ...base, problem: 'signIn' };
      try {
        return { ...base, ...(await readOne(clientFor(t.ip))) };
      } catch (e) {
        return {
          ...base,
          problem: 'failed',
          error: errorText(e, tr('autoChannel.unreadable', 'Could not read this router.'))
        };
      }
    })
  );
  return [self, ...rest];
}

/** Sets the mode on one router and its cron line. Throws when it did not work. */
export async function setAutoChannelMode(mode: AutoChannelMode, client: UbusClient = defaultUbusClient): Promise<void> {
  if (!['off', 'suggest', 'auto'].includes(mode))
    throw new Error(tr('monitor.badSchedule', 'Choose one of the schedules in the list.'));
  if (Object.keys(await client.findExternalUciChanges(['flux'])).length > 0) {
    throw new Error(
      tr('usageSave.pendingChanges', 'Pending LuCI changes exist in /etc/config/flux. Review or discard them first.')
    );
  }
  const flux = await getUciConfig('flux', client).catch(noUciIfMissing);
  if (flux.autochan?.mode !== mode) {
    try {
      if (flux.autochan) await client.uciSet('flux', 'autochan', { mode });
      else await client.uciAdd('flux', 'autochan', 'autochan', { mode });
      await client.uciApply();
    } catch (e) {
      await client.uciRevert('flux').catch(() => {});
      throw e;
    }
  }
  await editCrontab((cur) => replaceMarkedCronLines(cur, [CRON_MARK], mode === 'off' ? [] : [CRON_LINE]), client);
}

/** The same mode on this router and every AP that can be reached. Returns the names that were not changed. */
export async function setAutoChannelEverywhere(
  mode: AutoChannelMode,
  routers: AutoChannelRouter[],
  clientFor: (ip: string) => UbusClient = getBeaconClient
): Promise<string[]> {
  await setAutoChannelMode(mode); // this router must work; an AP may be away
  const missed: string[] = [];
  for (const r of routers) {
    if (!r.ip) continue;
    if (r.problem === 'signIn' || r.problem === 'update') {
      missed.push(r.name);
      continue;
    }
    try {
      await setAutoChannelMode(mode, clientFor(r.ip));
    } catch {
      missed.push(r.name);
    }
  }
  return missed;
}
