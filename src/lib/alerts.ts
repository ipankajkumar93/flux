// U-TD6a: alert settings (UCI `flux.alerts`) + write-only channel secrets (`flux.alerts` rpcd helper).
// Order on save: secrets first (the helper validates everything before writing anything), then UCI,
// then the mesh cron line. A refused secret leaves the settings untouched.
import { tr } from './i18n';
import { call, defaultUbusClient, type UbusClient } from './ubus';
import { getUciConfig, noUciIfMissing } from './schemas';
import { syncAlertsMeshCron } from './alertsCron';
import type { MeshMembership } from './meshMembership';

export interface AlertSettings {
  enabled: boolean;
  evWan: boolean;
  evNewDevice: boolean;
  evMesh: boolean;
  quietFrom: string;
  quietTo: string;
}
export interface AlertChannels {
  ntfyConfigured: boolean;
  ntfyUrl: string;
  ntfyTokenSet: boolean;
  tgConfigured: boolean;
  /** Channel switches (UCI, missing = on). They live here so the events card never writes an old value. */
  ntfyOn: boolean;
  tgOn: boolean;
}
/** Channel edits: a field left undefined keeps the saved value. */
export interface AlertSecretEdit {
  ntfyUrl?: string;
  ntfyTopic?: string;
  ntfyToken?: string;
  tgToken?: string;
  tgChatId?: string;
  clearNtfy?: boolean;
  clearTg?: boolean;
  ntfyOn?: boolean;
  tgOn?: boolean;
}

const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const NTFY_URL = /^https?:\/\/[a-zA-Z0-9.-]+(:[0-9]{1,5})?(\/[a-zA-Z0-9._~-]+)*\/?$/;
const NTFY_TOPIC = /^[a-zA-Z0-9_-]{1,64}$/;
const TG_TOKEN = /^[0-9]+:[a-zA-Z0-9_-]{20,}$/;
const TG_CHAT = /^-?[0-9]{1,20}$/;

/** Field errors keyed by field name; empty object when everything is valid. */
export function validateAlerts(s: AlertSettings, e: AlertSecretEdit, ch: AlertChannels): Record<string, string> {
  const err: Record<string, string> = {};
  const qf = s.quietFrom.trim();
  const qt = s.quietTo.trim();
  if (qf || qt) {
    if (!HHMM.test(qf) || !HHMM.test(qt))
      err.quiet = tr('alerts.errQuiet', 'Use 24-hour times like 23:00 and 07:00, or leave both empty.');
    else if (qf === qt) err.quiet = tr('alerts.errQuietSame', 'Start and end must differ.');
  }
  const url = (e.ntfyUrl ?? '').trim();
  const topic = (e.ntfyTopic ?? '').trim();
  if (url && !NTFY_URL.test(url))
    err.ntfyUrl = tr('alerts.errNtfyUrl', 'Enter the server address, for example https://ntfy.sh');
  if (topic && !NTFY_TOPIC.test(topic))
    err.ntfyTopic = tr('alerts.errNtfyTopic', 'Letters, digits, - and _ only (up to 64).');
  if (!!url !== !!topic && !ch.ntfyConfigured)
    err.ntfyTopic ??= tr('alerts.errNtfyBoth', 'Enter both the server and the topic.');
  const token = (e.ntfyToken ?? '').trim();
  const tokenAfter = token || (ch.ntfyTokenSet && !e.clearNtfy);
  if (tokenAfter && /^http:/.test(url || ch.ntfyUrl))
    err.ntfyToken = tr('alerts.errNtfyHttp', 'A token is only sent over HTTPS. Use an https:// server.');
  if (token && (token.length > 256 || /\s/.test(token)))
    err.ntfyToken = tr('alerts.errNtfyToken', 'The token cannot contain spaces.');
  const tgTok = (e.tgToken ?? '').trim();
  const tgChat = (e.tgChatId ?? '').trim();
  if (tgTok && !TG_TOKEN.test(tgTok))
    err.tgToken = tr('alerts.errTgToken', 'A bot token looks like 123456:ABC… (from @BotFather).');
  if (tgChat && !TG_CHAT.test(tgChat))
    err.tgChatId = tr('alerts.errTgChat', 'A chat ID is a number, for example -1001234567890.');
  if (!!tgTok !== !!tgChat && !ch.tgConfigured)
    err.tgChatId ??= tr('alerts.errTgBoth', 'Enter both the bot token and the chat ID.');
  if (
    s.enabled &&
    !e.clearNtfy &&
    !e.clearTg &&
    e.ntfyOn === undefined &&
    e.tgOn === undefined &&
    !(ch.ntfyConfigured && ch.ntfyOn) &&
    !(ch.tgConfigured && ch.tgOn) &&
    !(url && topic) &&
    !(tgTok && tgChat)
  ) {
    err.channel = tr('alerts.errNoChannel', 'Set up ntfy or Telegram and turn it on to receive alerts.');
  }
  return err;
}

/** Channel switches: on unless switched off, so routers set up before the switches keep sending. */
export function parseChannelSwitches(
  flux: Record<string, Record<string, unknown>>
): Pick<AlertChannels, 'ntfyOn' | 'tgOn'> {
  return { ntfyOn: flux.alerts?.ntfy_enabled !== '0', tgOn: flux.alerts?.tg_enabled !== '0' };
}

/** State chip of a channel card. */
export function channelChip(configured: boolean, on: boolean): { text: string; cls: string } {
  if (!configured) return { text: tr('alerts.notSetUp', 'Not set up'), cls: 'st-sched' };
  return on
    ? { text: tr('alerts.on', 'On'), cls: 'st-ok' }
    : { text: tr('alerts.off', 'Off'), cls: 'st-sched' };
}

export function parseAlertSettings(flux: Record<string, Record<string, unknown>>): AlertSettings {
  const a = flux.alerts;
  return {
    enabled: a?.enabled === '1',
    evWan: a?.ev_wan !== '0',
    evNewDevice: a?.ev_new_device === '1',
    evMesh: a?.ev_mesh_offline !== '0',
    quietFrom: typeof a?.quiet_from === 'string' ? a.quiet_from : '',
    quietTo: typeof a?.quiet_to === 'string' ? a.quiet_to : ''
  };
}

/** flux.monitor.probe_enabled: the active connectivity probe (Speed & Uptime) runs from cron when '1'. */
export function parseProbeEnabled(flux: Record<string, Record<string, unknown>>): boolean {
  return flux.monitor?.probe_enabled === '1';
}

/**
 * HW-51: an access point (Adopted or Monitored AP) has no WAN-role interface, so its
 * "Internet goes down or comes back" alert comes only from the active connectivity probe.
 * True when that alert cannot fire here because the probe is off (not while membership is unknown).
 */
export function wanAlertNeedsProbe(m: Pick<MeshMembership, 'role' | 'loaded'>, probeEnabled: boolean): boolean {
  return m.loaded && m.role === 'agent' && !probeEnabled;
}

interface ChannelReply {
  ok?: boolean;
  error?: string;
  ntfy_configured?: boolean;
  ntfy_url?: string;
  ntfy_token_set?: boolean;
  tg_configured?: boolean;
}
const channelsOf = (r: ChannelReply, on: Pick<AlertChannels, 'ntfyOn' | 'tgOn'>, url = ''): AlertChannels => ({
  ntfyConfigured: !!r.ntfy_configured,
  ntfyUrl: typeof r.ntfy_url === 'string' ? r.ntfy_url : url,
  ntfyTokenSet: !!r.ntfy_token_set,
  tgConfigured: !!r.tg_configured,
  ntfyOn: on.ntfyOn,
  tgOn: on.tgOn
});

export function alertErrorText(code: string | undefined): string {
  switch (code) {
    case 'invalid_ntfy_url':
      return tr('alerts.errNtfyUrl', 'Enter the server address, for example https://ntfy.sh');
    case 'invalid_ntfy_topic':
      return tr('alerts.errNtfyTopic', 'Letters, digits, - and _ only (up to 64).');
    case 'invalid_ntfy_token':
      return tr('alerts.errNtfyToken', 'The token cannot contain spaces.');
    case 'ntfy_token_needs_https':
      return tr('alerts.errNtfyHttp', 'A token is only sent over HTTPS. Use an https:// server.');
    case 'invalid_tg_token':
      return tr('alerts.errTgToken', 'A bot token looks like 123456:ABC… (from @BotFather).');
    case 'invalid_tg_chat_id':
      return tr('alerts.errTgChat', 'A chat ID is a number, for example -1001234567890.');
    case 'not_configured':
      return tr('alerts.errNoChannel', 'Set up ntfy or Telegram and turn it on to receive alerts.');
    case 'write_failed':
      return tr('alerts.errWrite', 'The router could not store the alert settings.');
    default:
      return tr('alerts.saveFailed', 'Could not save alerts');
  }
}

export async function loadAlerts(
  client: UbusClient = defaultUbusClient
): Promise<{ settings: AlertSettings; channels: AlertChannels; probeEnabled: boolean }> {
  const [flux, sec] = await Promise.all([
    getUciConfig('flux', client).catch(noUciIfMissing),
    client.call<ChannelReply>('flux.alerts', 'get', {})
  ]);
  if (!sec?.ok) throw new Error(alertErrorText(sec?.error));
  return { settings: parseAlertSettings(flux), channels: channelsOf(sec, parseChannelSwitches(flux)), probeEnabled: parseProbeEnabled(flux) };
}

export async function saveAlerts(
  s: AlertSettings,
  e: AlertSecretEdit,
  ch: AlertChannels,
  client: UbusClient = defaultUbusClient
): Promise<AlertChannels> {
  const errs = validateAlerts(s, e, ch);
  if (Object.keys(errs).length) throw new Error(Object.values(errs)[0]);
  const payload: Record<string, string | boolean> = {};
  if (e.clearNtfy) payload.clear_ntfy = true;
  if (e.clearTg) payload.clear_tg = true;
  if (e.ntfyUrl?.trim()) payload.ntfy_url = e.ntfyUrl.trim();
  if (e.ntfyTopic?.trim()) payload.ntfy_topic = e.ntfyTopic.trim();
  if (e.ntfyToken?.trim()) payload.ntfy_token = e.ntfyToken.trim();
  if (e.tgToken?.trim()) payload.tg_token = e.tgToken.trim();
  if (e.tgChatId?.trim()) payload.tg_chat_id = e.tgChatId.trim();
  let channels = ch;
  if (Object.keys(payload).length) {
    const res = await client.call<ChannelReply>('flux.alerts', 'set_secret', payload);
    if (!res?.ok) throw new Error(alertErrorText(res?.error));
    channels = channelsOf(res, ch, payload.ntfy_url === undefined ? ch.ntfyUrl : String(payload.ntfy_url));
  }
  const flux = await getUciConfig('flux', client).catch(noUciIfMissing);
  // A removed channel starts switched on when it is set up again.
  const saved = parseChannelSwitches(flux);
  const ntfyOn = e.clearNtfy ? true : (e.ntfyOn ?? saved.ntfyOn);
  const tgOn = e.clearTg ? true : (e.tgOn ?? saved.tgOn);
  const vals: Record<string, string> = {
    enabled: s.enabled ? '1' : '0',
    ev_wan: s.evWan ? '1' : '0',
    ev_new_device: s.evNewDevice ? '1' : '0',
    ev_mesh_offline: s.evMesh ? '1' : '0',
    quiet_from: s.quietFrom.trim(),
    quiet_to: s.quietTo.trim()
  };
  if (ntfyOn !== saved.ntfyOn) vals.ntfy_enabled = ntfyOn ? '1' : '0';
  if (tgOn !== saved.tgOn) vals.tg_enabled = tgOn ? '1' : '0';
  if (flux.alerts) await client.uciSet('flux', 'alerts', vals);
  else await client.uciAdd('flux', 'alerts', 'alerts', vals);
  await client.uciCommit('flux');
  await syncAlertsMeshCron(s.enabled && s.evMesh);
  return { ...channels, ntfyOn, tgOn };
}

export type AlertTestResult = {
  ok: boolean;
  ntfy: string;
  telegram: string;
  ntfyStatus?: number;
  telegramStatus?: number;
  error?: string;
};

export async function sendTestAlert(): Promise<AlertTestResult> {
  const r = await call<{
    ok?: boolean;
    ntfy?: string;
    telegram?: string;
    ntfy_status?: number;
    telegram_status?: number;
    error?: string;
  }>('flux.alerts', 'test', {});
  return {
    ok: !!r?.ok,
    ntfy: r?.ntfy ?? 'off',
    telegram: r?.telegram ?? 'off',
    ...(typeof r?.ntfy_status === 'number' ? { ntfyStatus: r.ntfy_status } : {}),
    ...(typeof r?.telegram_status === 'number' ? { telegramStatus: r.telegram_status } : {}),
    ...(r?.error ? { error: r.error } : {})
  };
}

function failedChannelReason(channel: 'ntfy' | 'telegram', status: number | undefined): string {
  const name = channel === 'ntfy' ? 'ntfy' : 'Telegram';
  if (status === 401 || status === 403)
    return tr('alerts.testRefused', '{name} refused the request (HTTP {code}): check the access token or permissions.', {
      name,
      code: status
    });
  if (typeof status === 'number' && status >= 400)
    return tr('alerts.testHttpError', '{name} returned HTTP {code}.', { name, code: status });
  return '';
}

/** One line for the toast: which channels got the test, and why a server refused it. */
export function testResultText(r: AlertTestResult): string {
  if (r.error === 'not_configured') return alertErrorText(r.error);
  const name = (c: string) => (c === 'ntfy' ? 'ntfy' : 'Telegram');
  const statusOf = (c: 'ntfy' | 'telegram') => (c === 'ntfy' ? r.ntfyStatus : r.telegramStatus);
  const ok = (['ntfy', 'telegram'] as const).filter((c) => r[c] === 'ok').map(name);
  const bad = (['ntfy', 'telegram'] as const).filter((c) => r[c] === 'failed');
  if (!bad.length) return tr('alerts.testSentTo', 'Test alert sent to {list}.', { list: ok.join(', ') });
  const detailed = bad.map((c) => failedChannelReason(c, statusOf(c))).filter(Boolean);
  const unreachable = bad.filter((c) => !failedChannelReason(c, statusOf(c))).map(name);
  const parts: string[] = [...detailed];
  if (unreachable.length) {
    parts.push(
      ok.length
        ? tr('alerts.testCouldNotReach', 'could not reach {list}', { list: unreachable.join(', ') })
        : tr(
            'alerts.testFailedTo',
            'Could not reach {list}. Check the settings and the router’s internet connection.',
            { list: unreachable.join(', ') }
          )
    );
  }
  if (!ok.length) return parts.join(' ');
  return tr('alerts.testSentAndIssues', 'Sent to {ok}; {issues}', { ok: ok.join(', '), issues: parts.join('; ') });
}
