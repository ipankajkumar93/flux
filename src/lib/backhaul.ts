// Wireless Backhaul: access points without a network cable reach the Gateway over a hidden Wi-Fi network of
// their own, 5 GHz first and 2.4 GHz only as the last resort. The browser only writes the networks and proves
// that they work; picking the parent is the router's job (openwrt/files-mesh/usr/libexec/flux/backhaul.uc).
import * as v from 'valibot';
import { autoAuthenticateBeacons, getBeaconClient, mayReceive } from './beaconSession';
import { applyWithVerifiedConfirm } from './confirm';
import { TIMEOUT_MS } from './defaults';
import { errorText, isNotPresent } from './errors';
import { tr } from './i18n';
import { meshTargets, type MeshTarget } from './meshTargets';
import { LINK_SECTIONS } from './routerLinks';
import { callChecked, getUciConfig, getWholeUciConfig, noUciIfMissing, uciStr, type UciSection } from './schemas';
import { defaultUbusClient, type UbusClient } from './ubus';
import { loadWireless, type WifiRadio } from './wireless';

type Band = '5' | '24';
const text = v.fallback(v.string(), '');
const flag = v.fallback(v.boolean(), false);
const count = v.fallback(v.number(), 0);
const maybe = v.fallback(v.nullable(v.number()), null);
const list = <S extends v.GenericSchema>(item: S) => v.fallback(v.array(item), []);

/** `flux.backhaul status` (rpcd object of the service on the router). */
export const BackhaulStatus = v.object({
  id: text,
  cable: flag,
  hop: count,
  children: count,
  link: v.fallback(
    v.nullable(
      v.object({
        phase: text,
        band: text,
        connected: flag,
        parent: text,
        signal: maybe,
        path: count,
        hop: maybe
      })
    ),
    null
  ),
  log: list(v.object({ at: count, what: text })),
  test: v.fallback(
    v.nullable(v.object({ running: flag, ok: v.fallback(v.nullable(v.boolean()), null), why: text })),
    null
  )
});
export type BackhaulStatus = v.InferOutput<typeof BackhaulStatus>;

export interface BackhaulRouter {
  /** '' = this router (the Gateway). */
  ip: string;
  name: string;
  /** The hidden networks are in this router's settings. */
  ready: boolean;
  status: BackhaulStatus | null;
  problem: '' | 'monitored' | 'signIn' | 'update' | 'failed';
  error?: string;
}

/** Why a step failed, in words the owner can act on. */
export class BackhaulError extends Error {}

const LIMITS = { rollbackS: 300, connectMs: 130_000, testMs: 75_000, backMs: 20_000, serviceMs: 25_000, everyMs: 2500 };
/** Test/demo hook. */
export function setBackhaulTiming(t: Partial<typeof LIMITS>): void {
  Object.assign(LIMITS, t);
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const readStatus = (client: UbusClient) =>
  callChecked(BackhaulStatus, 'flux.backhaul', 'status', {}, { retries: 0, timeoutMs: TIMEOUT_MS.backhaul }, client);

async function readRouter(client: UbusClient): Promise<Pick<BackhaulRouter, 'ready' | 'status' | 'problem'>> {
  const [wireless, info] = await Promise.all([
    getWholeUciConfig('wireless', client).catch(noUciIfMissing),
    client.call<{ backhaul_links?: unknown }>('flux.mesh', 'info', {}, { retries: 0 })
  ]);
  if (!info?.backhaul_links) return { ready: false, status: null, problem: 'update' };
  if (!wireless.flux_bh_ap) return { ready: false, status: null, problem: '' };
  // The service starts a moment after the networks were written.
  const status = await readStatus(client).catch((e: unknown) => {
    if (isNotPresent(e)) return null;
    throw e;
  });
  return { ready: true, status, problem: '' };
}

/** This Gateway first, then its access points. Monitored APs are only named: Flux does not change their settings. */
export async function loadBackhaul(
  selfName: string,
  targets?: MeshTarget[],
  clientFor: (ip: string) => UbusClient = getBeaconClient
): Promise<BackhaulRouter[]> {
  let aps = targets ?? (await meshTargets());
  if (!targets) {
    // Same password as the Gateway: signed in without asking, as in Devices and Overview.
    await autoAuthenticateBeacons(aps.filter((t) => t.kind === 'adopt').map((t) => t.ip)).catch(() => {});
    aps = aps.map((t) => ({ ...t, signedIn: mayReceive(t.ip) }));
  }
  const self: BackhaulRouter = { ip: '', name: selfName, ...(await readRouter(defaultUbusClient)) };
  const rest = await Promise.all(
    aps.map(async (t): Promise<BackhaulRouter> => {
      const base = { ip: t.ip, name: t.name, ready: false, status: null };
      if (t.kind === 'mon') return { ...base, problem: 'monitored' };
      if (!t.signedIn) return { ...base, problem: 'signIn' };
      try {
        return { ...base, ...(await readRouter(clientFor(t.ip))) };
      } catch (e) {
        const error = errorText(e, tr('autoChannel.unreadable', 'Could not read this router.'));
        return { ...base, problem: 'failed', error };
      }
    })
  );
  return [self, ...rest];
}

/** The Gateway is reached only over Wi-Fi now: taking the link away would cut this router off. */
export const isWirelessOnly = (r: BackhaulRouter): boolean => Boolean(r.status?.link && !r.status.cable);

/** The Gateway may drop its hidden networks: every access point was read, and none has or uses a link. */
export function canTurnOff([gateway, ...aps]: BackhaulRouter[]): boolean {
  if (!gateway?.ready || (gateway.status?.children ?? 0) > 0) return false;
  return aps.every((r) => !r.ready && (r.problem === '' || r.problem === 'monitored'));
}

export function linkVerdict(r: BackhaulRouter, all: BackhaulRouter[]): { tone: 'ok' | 'warn' | 'off'; text: string } {
  const s = r.status;
  if (!r.ready) return { tone: 'off', text: tr('backhaul.cableOnly', 'Network cable only') };
  if (!s?.link) return { tone: 'warn', text: tr('backhaul.starting', 'Starting') };
  if (s.link.phase !== 'linked' || !s.link.connected) {
    return s.cable
      ? { tone: 'warn', text: tr('backhaul.cableNoLink', 'On the cable. No wireless link right now') }
      : { tone: 'warn', text: tr('backhaul.searching', 'Looking for a router to connect to') };
  }
  const parent =
    all.find((x) => x.status?.id === s.link?.parent)?.name ?? tr('backhaul.anotherRouter', 'another router');
  const band = s.link.band === '24' ? '2.4 GHz' : '5 GHz';
  if (s.cable) {
    return {
      tone: 'ok',
      text: tr('backhaul.standby', 'On the cable. {band} link to {parent} is ready', { band, parent })
    };
  }
  return {
    tone: s.link.band === '24' ? 'warn' : 'ok',
    text: tr('backhaul.linked', '{band} link to {parent}', { band, parent })
  };
}

/** Signal, expected speed and distance of a link, as short facts. */
export function linkFacts(s: BackhaulStatus | null): string[] {
  const l = s?.link;
  if (!l?.connected) return [];
  const out: string[] = [];
  if (l.signal != null) out.push(tr('backhaul.signal', 'Signal {dbm} dBm', { dbm: l.signal }));
  if (l.path > 0) out.push(tr('backhaul.speed', 'about {mbps} Mbps', { mbps: Math.round(l.path / 10) * 10 }));
  if (l.hop != null && l.hop > 1) out.push(tr('backhaul.hops', '{n} wireless hops to the Gateway', { n: l.hop }));
  return out;
}

const LOG_TEXT: Record<string, () => string> = {
  connected: () => tr('backhaul.logConnected', 'Connected'),
  lost: () => tr('backhaul.logLost', 'Connection lost, looking for another router'),
  weak: () => tr('backhaul.logWeak', 'Signal too weak, looking for another router'),
  gateway: () => tr('backhaul.logGateway', 'The Gateway did not answer over this link, looking for another router'),
  refused: () => tr('backhaul.logRefused', 'A router did not accept the connection, trying the next one'),
  faster: () => tr('backhaul.logFaster', 'Moved to a clearly faster way to the Gateway'),
  back5: () => tr('backhaul.logBack5', 'Back to 5 GHz'),
  try24: () => tr('backhaul.logTry24', 'No 5 GHz router in reach, trying 2.4 GHz'),
  try5: () => tr('backhaul.logTry5', 'No 2.4 GHz router in reach, trying 5 GHz')
};
/** The last events, newest first; a code this version does not know is left out. */
export function linkLog(s: BackhaulStatus | null): { at: number; text: string }[] {
  return (s?.log ?? []).flatMap((e) => (LOG_TEXT[e.what] ? [{ at: e.at, text: LOG_TEXT[e.what]!() }] : [])).reverse();
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const radioOf = (radios: WifiRadio[], band: Band) => radios.find((r) => r.band === band && !r.disabled);

async function refusePending(client: UbusClient, configs: string[]): Promise<void> {
  const dirty = Object.keys(await client.findExternalUciChanges(configs));
  if (!dirty.length) return;
  throw new BackhaulError(
    tr('backhaul.pending', 'Unsaved changes exist outside Flux ({v}). Save or discard them in LuCI first.', {
      v: dirty.join(', ')
    })
  );
}

interface LinkKeys {
  ssid: string;
  key: string;
}
const common = (radio: string, k: LinkKeys) => ({
  device: radio,
  network: 'lan',
  wds: '1',
  ssid: k.ssid,
  encryption: 'sae',
  key: k.key
});

/** Writes the hidden networks of one router: where others connect, and (access points) its own link. */
async function stageLinks(client: UbusClient, k: LinkKeys, withLink: boolean): Promise<void> {
  const radios = await loadWireless(client);
  const have = await getWholeUciConfig('wireless', client);
  if (!radioOf(radios, '5')) {
    throw new BackhaulError(tr('backhaul.no5', 'This router has no 5 GHz Wi-Fi turned on, which the link needs.'));
  }
  const write = async (name: (typeof LINK_SECTIONS)[number], values: Record<string, string>) => {
    if (have[name]) await client.uciDelete('wireless', name);
    await client.uciAdd('wireless', 'wifi-iface', name, values);
  };
  for (const [band, suffix] of [
    ['5', ''],
    ['24', '2']
  ] as const) {
    const radio = radioOf(radios, band);
    if (!radio) continue;
    await write(`flux_bh_ap${suffix}`, { ...common(radio.id, k), mode: 'ap', hidden: '1' });
    if (withLink) await write(`flux_bh_sta${suffix}`, { ...common(radio.id, k), mode: 'sta' });
  }
}

/** Turns the hidden networks on at the Gateway (or returns the ones that are there). */
async function gatewayKeys(): Promise<LinkKeys> {
  const cur = (await getWholeUciConfig('wireless')).flux_bh_ap;
  const keys = { ssid: uciStr(cur, 'ssid'), key: uciStr(cur, 'key') };
  if (keys.ssid && keys.key) return keys;
  const fresh = { ssid: `flux-bh-${randomHex(4)}`, key: randomHex(16) };
  await staged(defaultUbusClient, ['wireless'], () => stageLinks(defaultUbusClient, fresh, false));
  return fresh;
}

/** Stage, apply with a way back, check, keep. Nothing stays staged when it fails. */
async function staged(
  client: UbusClient,
  configs: string[],
  stage: () => Promise<void>,
  opts: { timeout?: number; beforeVerify?: () => Promise<void> } = {}
): Promise<void> {
  await refusePending(client, configs);
  try {
    await stage();
  } catch (e) {
    for (const c of configs) await client.uciRevert(c).catch(() => {});
    throw e;
  }
  await applyWithVerifiedConfirm({ client, configs, ...opts });
}

/** A cable and a wireless link to the same network form a loop: the bridge closes one of the two. */
export const LOOP_PROTECTION = { stp: '1', forward_delay: '4', max_age: '6' };

/** The bridge the LAN is on: a cable and the wireless link meet there, so it needs loop protection. */
export function lanBridge(
  net: Record<string, UciSection>
): { section: string; name: string; protected: boolean } | null {
  const dev = uciStr(net.lan, 'device').replace(/\.\d+$/, '');
  if (!/^[A-Za-z0-9._-]{1,15}$/.test(dev)) return null;
  const hit = Object.entries(net).find(
    ([, s]) => s['.type'] === 'device' && uciStr(s, 'type') === 'bridge' && uciStr(s, 'name') === dev
  );
  return hit ? { section: hit[0], name: dev, protected: uciStr(hit[1], 'stp') === '1' } : null;
}

async function until(limitMs: number, check: () => Promise<boolean>): Promise<boolean> {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    // The router is away for moments while it changes ways: only the time limit counts.
    if (await check().catch((e: unknown) => (e instanceof BackhaulError ? Promise.reject(e) : false))) return true;
    await sleep(LIMITS.everyMs);
  }
  return false;
}

function testError(why: string): BackhaulError {
  if (why === 'noCable') {
    return new BackhaulError(
      tr('backhaul.testNoCable', 'The access point must be connected with its network cable during the setup.')
    );
  }
  return new BackhaulError(
    tr(
      'backhaul.testFailed',
      'The Gateway could not be reached over the wireless link. Place the access point closer to another router and try again.'
    )
  );
}

export type SetupStep = 'gateway' | 'saving' | 'connecting' | 'testing' | 'keeping';

const notRunning = (router: string) =>
  new BackhaulError(
    tr('backhaul.notRunning', 'The link service on {router} did not start. Restart that router and try again.', {
      router
    })
  );

/** The access point connects over Wi-Fi, then runs for a moment without its cable: only then is it a link. */
async function prove(client: UbusClient, step: (s: SetupStep) => void): Promise<void> {
  step('connecting');
  let runs = false;
  const linked = await until(LIMITS.connectMs, async () => {
    const s = await readStatus(client);
    runs = true;
    return s.link?.phase === 'linked' && s.link.connected && s.cable;
  });
  if (!linked) {
    if (!runs) throw notRunning(tr('backhaul.thisAp', 'this access point'));
    throw new BackhaulError(
      tr(
        'backhaul.noLink',
        'The access point could not connect to another router over Wi-Fi. Place it closer and try again.'
      )
    );
  }
  step('testing');
  const go = await client.call<{ ok?: unknown; why?: unknown }>(
    'flux.backhaul',
    'test',
    {},
    { retries: 0, timeoutMs: TIMEOUT_MS.backhaul }
  );
  if (go?.ok !== true) throw testError(String(go?.why ?? ''));
  const done = await until(LIMITS.testMs, async () => {
    const t = (await readStatus(client)).test;
    if (!t || t.running) return false;
    if (!t.ok) throw testError(t.why);
    return true;
  });
  if (!done) throw testError('');
  step('keeping');
}

/** Access points that were out of reach when a failed setup had to be undone: their timer undoes it. */
const unfinished = new Set<string>();

/** What the timer put back is staged again in our session; it must not look like somebody's unsaved changes. */
async function clearUnfinished(ip: string, client: UbusClient, configs: string[]): Promise<void> {
  if (!unfinished.has(ip)) return;
  try {
    for (const c of configs) await client.uciRevert(c);
  } catch {
    throw new BackhaulError(
      tr(
        'backhaul.stillUndoing',
        'The access point is still going back to its old settings. Try again in a few minutes.'
      )
    );
  }
  unfinished.delete(ip);
}

/**
 * Sets up the wireless link of an access point while its cable is still connected. The access point goes back
 * to its old settings by itself unless the link carried its traffic with the cable switched off.
 */
export async function setUpLink(
  ip: string,
  step: (s: SetupStep) => void = () => {},
  client: UbusClient = getBeaconClient(ip)
): Promise<void> {
  const configs = ['wireless', 'network', 'flux'];
  step('gateway');
  await clearUnfinished(ip, client, configs);
  const keys = await gatewayKeys();
  // Without the Gateway's service no access point can recognize it.
  const runs = await until(LIMITS.serviceMs, () => readStatus(defaultUbusClient).then(() => true));
  if (!runs) throw notRunning(tr('backhaul.theGateway', 'the Gateway'));
  step('saving');
  await staged(
    client,
    configs,
    async () => {
      const bridge = lanBridge(await getUciConfig('network', client));
      if (!bridge) {
        throw new BackhaulError(
          tr('backhaul.noBridge', 'The LAN of this access point is not a bridge, so Wi-Fi cannot be linked to it.')
        );
      }
      await stageLinks(client, keys, true);
      if (bridge.protected) return;
      await client.uciSet('network', bridge.section, LOOP_PROTECTION);
      const flux = await getUciConfig('flux', client).catch(noUciIfMissing);
      if (flux.backhaul) await client.uciSet('flux', 'backhaul', { stp_dev: bridge.name });
      else await client.uciAdd('flux', 'backhaul', 'backhaul', { stp_dev: bridge.name });
    },
    {
      timeout: LIMITS.rollbackS,
      beforeVerify: () =>
        prove(client, step).catch(async (e: unknown) => {
          // Its cable may only just be back: undoing works once it answers again (else the timer undoes it).
          const back = await until(LIMITS.backMs, () =>
            client.call('system', 'board', {}, { retries: 0 }).then(() => true)
          );
          if (!back) unfinished.add(ip);
          throw e;
        })
    }
  );
}

/** Takes the hidden networks away again. An access point needs its cable for that. */
export async function removeLinks(ip: string, client?: UbusClient): Promise<void> {
  const c = client ?? (ip ? getBeaconClient(ip) : defaultUbusClient);
  if (ip) {
    const s = await readStatus(c).catch((e: unknown) => {
      if (isNotPresent(e)) return null;
      throw e;
    });
    if (s?.link && !s.cable) {
      throw new BackhaulError(
        tr(
          'backhaul.connectCable',
          'This access point is connected over Wi-Fi only. Connect its network cable first and wait about 15 seconds.'
        )
      );
    }
  }
  const [wireless, network, flux] = await Promise.all([
    getWholeUciConfig('wireless', c),
    getUciConfig('network', c),
    getUciConfig('flux', c).catch(noUciIfMissing)
  ]);
  await staged(c, ['wireless', 'network', 'flux'], async () => {
    for (const name of LINK_SECTIONS) if (wireless[name]) await c.uciDelete('wireless', name);
    if (!flux.backhaul) return;
    const bridge = lanBridge(network);
    if (bridge && bridge.name === uciStr(flux.backhaul, 'stp_dev')) {
      for (const opt of Object.keys(LOOP_PROTECTION)) await c.uciDelete('network', bridge.section, opt);
    }
    await c.uciDelete('flux', 'backhaul');
  });
}
