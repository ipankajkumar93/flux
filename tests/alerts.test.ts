// U-TD6a: Alerts (ntfy + Telegram). Behaviour on a real 25.12 rootfs: scripts/test/alerts-checks.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ALERTS_MESH_CRON_LINE, updateAlertsMeshCron } from '../src/lib/alertsCron';
import {
  alertErrorText,
  channelChip,
  loadAlerts,
  saveAlerts,
  testResultText,
  validateAlerts,
  type AlertChannels,
  type AlertSettings
} from '../src/lib/alerts';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const S: AlertSettings = { enabled: true, evWan: true, evNewDevice: false, evMesh: true, quietFrom: '', quietTo: '' };
const NONE: AlertChannels = { ntfyConfigured: false, ntfyUrl: '', ntfyTokenSet: false, tgConfigured: false, ntfyOn: true, tgOn: true };
const NTFY: AlertChannels = { ...NONE, ntfyConfigured: true, ntfyUrl: 'https://ntfy.sh' };
const TG = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ';

test('ACL: read-only users get nothing; secrets never come back from get', () => {
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8'));
  assert.deepEqual(acl.flux.read.ubus['flux.alerts'], ['get']);
  assert.deepEqual(acl.flux.write.ubus['flux.alerts'], ['set_secret', 'test']);
  assert.equal(acl['flux-readonly'].read?.ubus?.['flux.alerts'], undefined);
  const helper = readFileSync('openwrt/files/usr/libexec/rpcd/flux.alerts', 'utf8');
  const getBlock = helper.slice(helper.indexOf("if (method == 'get')"), helper.indexOf("if (method == 'set_secret')"));
  assert.doesNotMatch(getBlock, /ntfy_topic|ntfy_token:|tg_token:|tg_chat_id:/);
  assert.match(helper, /open\(tmp, 'w', 0600\)/, 'secret file created 0600, never briefly world-readable');
  assert.match(helper, /!rename\(tmp, path\)/, 'rename result checked');
  assert.match(helper, /error: 'not_configured'/);
});

test('sender keeps secrets in-process (uclient), verifies TLS, refuses a token over HTTP', () => {
  const notify = readFileSync('openwrt/files/usr/libexec/flux/notify', 'utf8');
  const code = notify.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /import \* as uclient from 'uclient'/);
  assert.doesNotMatch(code, /uclient-fetch|system\(|popen\(/, 'no child process carries a secret');
  assert.match(code, /ssl_init\(\{ verify: true/);
  assert.match(code, /plainOk = !length\(tok\)/);
  assert.match(code, /if \(!c\.connect\(\)\) return null;/, 'never request() after a failed connect (crashes)');
  assert.match(code, /if \(sent\) writefile\(RL_DIR/, 'rate stamp only after a successful send');
  assert.match(code, /wan_down\.pending/);
  const mk = readFileSync('openwrt/Makefile', 'utf8');
  assert.match(mk, /\+ucode-mod-uclient \+ucode-mod-uloop \+ca-bundle/);
});

test('mesh check reads the IP-keyed peers cache and alerts on transitions only', () => {
  const helper = readFileSync('openwrt/files/usr/libexec/rpcd/flux.alerts', 'utf8');
  assert.match(helper, /for \(let ip, p in peers\)/);
  assert.match(helper, /if \(down && !was\.down\)/);
  assert.match(helper, /if \(up && was\.down\)/);
  assert.doesNotMatch(helper, /'ping'/);
});

test('new-device hook: bounded list, serialised writers, sanitised hostname', () => {
  const hook = readFileSync('openwrt/files/etc/hotplug.d/dhcp/99-flux-newdev', 'utf8');
  assert.match(hook, /MAX=1024/);
  assert.match(hook, /until mkdir "\$LOCK"/);
  assert.match(hook, /tr -cd 'A-Za-z0-9\._ -'/);
  assert.match(readFileSync('openwrt/files/etc/uci-defaults/90-flux', 'utf8'), /dnsmasq running.*\n.*dnsmasq restart/);
});

test('cron line: idempotent, keeps other jobs', () => {
  const base = '0 3 * * * /usr/bin/backup\n';
  const on = updateAlertsMeshCron(base, true);
  assert.equal(on, `${base}${ALERTS_MESH_CRON_LINE}\n`);
  assert.equal(updateAlertsMeshCron(on, true), on);
  assert.equal(updateAlertsMeshCron(on, false), base);
});

test('validation: quiet hours, URL/topic pairs, Telegram pairs, token over HTTP, a channel when enabled', () => {
  assert.deepEqual(validateAlerts(S, {}, NTFY), {});
  assert.ok(validateAlerts({ ...S, quietFrom: '23:00' }, {}, NTFY).quiet);
  assert.ok(validateAlerts({ ...S, quietFrom: '7:00', quietTo: '08:00' }, {}, NTFY).quiet);
  assert.ok(validateAlerts({ ...S, quietFrom: '08:00', quietTo: '08:00' }, {}, NTFY).quiet);
  assert.deepEqual(validateAlerts({ ...S, quietFrom: '23:00', quietTo: '07:00' }, {}, NTFY), {});
  assert.ok(validateAlerts(S, {}, NONE).channel, 'enabled with no channel');
  assert.ok(validateAlerts(S, { ntfyUrl: 'https://ntfy.sh' }, NONE).ntfyTopic, 'server without topic');
  assert.ok(validateAlerts(S, { ntfyUrl: 'ftp://x', ntfyTopic: 't' }, NONE).ntfyUrl);
  assert.ok(validateAlerts(S, { ntfyUrl: 'https://ntfy.sh', ntfyTopic: 'a/b' }, NONE).ntfyTopic);
  assert.deepEqual(validateAlerts(S, { ntfyUrl: 'https://push.example.com/ntfy/', ntfyTopic: 'home' }, NONE), {});
  assert.ok(validateAlerts(S, { ntfyUrl: 'http://10.0.0.2', ntfyTopic: 'home', ntfyToken: 'tk' }, NONE).ntfyToken);
  assert.ok(validateAlerts(S, { ntfyUrl: 'http://10.0.0.2' }, { ...NTFY, ntfyTokenSet: true }).ntfyToken, 'saved token + new http server');
  assert.ok(validateAlerts(S, { tgToken: TG }, NONE).tgChatId);
  assert.ok(validateAlerts(S, { tgToken: 'nope', tgChatId: '1' }, NONE).tgToken);
  assert.deepEqual(validateAlerts(S, { tgToken: TG, tgChatId: '-100123' }, NONE), {});
  assert.deepEqual(validateAlerts(S, { clearNtfy: true }, NTFY), {}, 'removing a channel is allowed');
});

test('save: secrets first, settings only after the helper accepted them', async () => {
  const router = createMockRouter({
    uci: { flux: {} },
    handlers: {
      'flux.alerts.set_secret': () => ({ ok: false, error: 'invalid_tg_token' }),
      'file.read': () => ({ data: '' }),
      'file.write': () => ({})
    }
  });
  try {
    await assert.rejects(saveAlerts(S, { tgToken: TG, tgChatId: '1' }, NONE), /bot token/);
    assert.ok(!router.calls.some((c) => c.object === 'uci' && ['set', 'add', 'commit'].includes(c.method)), 'UCI untouched');
  } finally {
    router.restore();
  }
});

test('save: writes UCI + mesh cron; a failed crontab read aborts the cron edit (C-72)', async () => {
  let cron = '5 5 * * * /usr/bin/job\n';
  const router = createMockRouter({
    uci: { flux: {} },
    handlers: {
      'flux.alerts.set_secret': (p) => ({ ok: true, ntfy_configured: !!p.ntfy_url, tg_configured: false }),
      'file.read': (p) => (p.path === '/etc/crontabs/root' ? { data: cron } : { data: '' }),
      'file.write': (p) => {
        if (p.path === '/etc/crontabs/root') cron = String(p.data);
        return {};
      }
    }
  });
  try {
    const ch = await saveAlerts(S, { ntfyUrl: 'https://ntfy.sh', ntfyTopic: 'home' }, NONE);
    assert.equal(ch.ntfyConfigured, true);
    assert.equal(router.uci.flux.alerts?.enabled, '1');
    assert.match(cron, /# flux-alerts-mesh/);
    assert.match(cron, /\/usr\/bin\/job/);
  } finally {
    router.restore();
  }
  let wrote = false;
  const broken = createMockRouter({
    uci: { flux: {} },
    handlers: {
      'file.read': () => ubusError(7),
      'file.write': () => {
        wrote = true;
        return {};
      }
    }
  });
  try {
    await assert.rejects(saveAlerts(S, {}, NTFY));
    assert.equal(wrote, false, 'crontab never rewritten after a failed read');
  } finally {
    broken.restore();
  }
});

test('channel switches: missing = on; each saved on its own; removing a channel resets its switch', async () => {
  const BOTH: AlertChannels = { ...NTFY, tgConfigured: true };
  const uci = { flux: { alerts: { '.type': 'alerts', '.name': 'alerts', enabled: '1' } as Record<string, string> } };
  const router = createMockRouter({
    uci,
    handlers: {
      'flux.alerts.get': () => ({ ok: true, ntfy_configured: true, ntfy_url: 'https://ntfy.sh', tg_configured: true }),
      'flux.alerts.set_secret': () => ({ ok: true, ntfy_configured: false, tg_configured: true }),
      'file.read': () => ({ data: '' }),
      'file.write': () => ({})
    }
  });
  const saved = () => router.uci.flux.alerts as Record<string, unknown>;
  try {
    const first = await loadAlerts();
    assert.deepEqual([first.channels.ntfyOn, first.channels.tgOn], [true, true], 'old routers keep sending');
    const off = await saveAlerts(S, { ntfyOn: false }, BOTH);
    assert.deepEqual([off.ntfyOn, off.tgOn, off.ntfyConfigured], [false, true, true]);
    assert.deepEqual([saved().ntfy_enabled, saved().tg_enabled], ['0', undefined]);
    assert.ok(!router.calls.some((c) => c.method === 'set_secret'), 'a switch never touches the saved secrets');
    await saveAlerts(S, {}, BOTH);
    assert.equal(saved().ntfy_enabled, '0', 'saving the events card (even with old channel state) keeps the switch');
    assert.equal((await loadAlerts()).channels.ntfyOn, false);
    await saveAlerts(S, { tgOn: false }, off);
    assert.deepEqual([saved().ntfy_enabled, saved().tg_enabled], ['0', '0'], 'both may be off');
    const gone = await saveAlerts(S, { clearNtfy: true }, off);
    assert.equal(gone.ntfyOn, true);
    assert.equal(saved().ntfy_enabled, '1');
  } finally {
    router.restore();
  }
});

test('channel switch: a refused save is reported, not shown as done', async () => {
  const router = createMockRouter({
    uci: { flux: { alerts: { '.type': 'alerts', '.name': 'alerts', enabled: '1' } } },
    handlers: { 'uci.set': () => ubusError(6), 'file.read': () => ({ data: '' }), 'file.write': () => ({}) }
  });
  try {
    await assert.rejects(saveAlerts(S, { ntfyOn: false }, NTFY));
  } finally {
    router.restore();
  }
  const sw = readFileSync('src/components/alerts/AlertChannelSwitch.svelte', 'utf8');
  assert.match(sw, /catch \(err\)[\s\S]*loadAlerts\(\)[\s\S]*box\.checked = now/, 'switch goes back to the router state');
});

test('channel switches: alerts need a channel that is set up and on', () => {
  assert.ok(validateAlerts(S, {}, { ...NTFY, ntfyOn: false }).channel);
  assert.deepEqual(validateAlerts(S, {}, { ...NTFY, ntfyOn: false, tgConfigured: true }), {});
  assert.deepEqual(validateAlerts(S, { ntfyOn: false }, NTFY), {}, 'switching the last channel off is allowed');
  assert.deepEqual(validateAlerts({ ...S, enabled: false }, {}, { ...NTFY, ntfyOn: false }), {});
  assert.deepEqual(
    [channelChip(false, true).text, channelChip(true, true).text, channelChip(true, false).text],
    ['Not set up', 'On', 'Off']
  );
  const notify = readFileSync('openwrt/files/usr/libexec/flux/notify', 'utf8');
  assert.match(notify, /length\(topic\) && uciGet\('ntfy_enabled'\) != '0'/);
  assert.match(notify, /length\(chat\) && uciGet\('tg_enabled'\) != '0'/);
});

test('load surfaces a helper failure instead of showing an empty form', async () => {
  const router = createMockRouter({ uci: { flux: {} }, handlers: { 'flux.alerts.get': () => ubusError(6) } });
  try {
    await assert.rejects(loadAlerts());
  } finally {
    router.restore();
  }
});

test('messages: per-channel test result, mapped error codes', () => {
  assert.match(testResultText({ ok: true, ntfy: 'ok', telegram: 'off' }), /sent to ntfy/);
  assert.match(testResultText({ ok: true, ntfy: 'ok', telegram: 'failed' }), /could not reach Telegram/);
  assert.match(testResultText({ ok: false, ntfy: 'failed', telegram: 'failed' }), /Could not reach ntfy, Telegram/);
  assert.match(testResultText({ ok: false, ntfy: 'failed', ntfyStatus: 403, telegram: 'off' }), /ntfy.*refused.*403.*token/i);
  assert.match(testResultText({ ok: false, ntfy: 'failed', ntfyStatus: 401, telegram: 'off' }), /ntfy.*refused.*401.*token/i);
  assert.match(testResultText({ ok: false, ntfy: 'failed', ntfyStatus: 500, telegram: 'off' }), /ntfy.*HTTP 500/i);
  assert.match(testResultText({ ok: true, ntfy: 'failed', ntfyStatus: 403, telegram: 'ok' }), /Sent to Telegram.*ntfy.*refused.*403/i);
  assert.match(testResultText({ ok: false, ntfy: 'off', telegram: 'off', error: 'not_configured' }), /Set up ntfy or Telegram/);
  assert.match(alertErrorText('ntfy_token_needs_https'), /HTTPS/);
  const notify = readFileSync('openwrt/files/usr/libexec/flux/notify', 'utf8');
  const rpc = readFileSync('openwrt/files/usr/libexec/rpcd/flux.alerts', 'utf8');
  assert.match(notify, /ntfy_status/);
  assert.match(rpc, /ntfy_status/);
});

test('Alerts tab: own screen, three centred cards, each saves only its part, channels removable', () => {
  const screen = readFileSync('src/screens/Alerts.svelte', 'utf8');
  assert.match(screen, /error \|\| !settings/, 'load error shown with Retry instead of an empty form');
  assert.match(screen, /\$session\.readOnly/);
  for (const f of ['AlertEventsCard', 'AlertNtfyCard', 'AlertTelegramCard']) {
    const c = readFileSync(`src/components/alerts/${f}.svelte`, 'utf8');
    assert.match(c, /class="panel narrow"/, `${f} uses the shared centred column`);
    assert.doesNotMatch(c, /style="/, `${f} has no inline styles`);
    assert.match(c, /disabled=\{[^}]*!(dirty|canSave)\b/, `${f}: Save disabled when nothing changed`);
  }
  for (const f of ['AlertNtfyCard', 'AlertTelegramCard']) {
    const c = readFileSync(`src/components/alerts/${f}.svelte`, 'utf8');
    assert.match(c, /clear(Ntfy|Tg): true/, `${f} can remove its channel`);
    assert.match(c, /saveAlerts\(settings, e, channels\)/, `${f} saves the saved settings, not unsaved event edits`);
  }
  assert.match(readFileSync('src/app.css', 'utf8'), /\.main \.panel\.narrow\{max-width:740px;width:100%;margin-inline:auto\}/);
  assert.doesNotMatch(readFileSync('src/screens/Administration.svelte', 'utf8'), /Alerts/);
});
