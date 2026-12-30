// System > Alerts on the Gateway (R1), delivered for real but kept on the LAN:
//  AL2: ntfy server = a listener on the laptop (http://192.168.1.132:8099), "Internet goes down or comes
//       back" on. The Wi-Fi uplink wwan is taken down and up on R1 (ifdown/ifup): netifd's hotplug runs
//       the router's own notifier, and the laptop receives "Internet (wwan) is down" and "… is up".
//       Telegram: bot token (Show password reveals it) + chat ID stored in the 0600 secret file only,
//       then Remove; nothing is sent to Telegram. Everything restored after.
// HIL_COLUMN=monitored runs AL2-MON on R2 instead (tests/hil/lib/dut.ts). R2 has no uplink interface of
// its own (internet through its LAN from R1), so the event is R2 losing its default route at runtime for
// 90 s (no UCI; it restores itself even if the run dies); on an AP that alert comes from the Active
// connectivity probe (HW-51), turned on through the card's "Speed & Uptime ›" link. Telegram is checked
// as on the Gateway. flux (alerts + monitor), crontab and the secret file end as they began. The Adopted
// column has AL2-ADP (s2-adopted-sys) and skips here. Unset = the Gateway, as before.
import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import { GW, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { DUT, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.skip(COLUMN === 'adopted', 'Adopted AP: AL2-ADP (s2-adopted-sys)');

const SECRET = '/etc/flux/alerts.secret';
const TOPIC = 'hil-al2';
const TG_TOKEN = '123456789:HILfakeTokenNeverUsed_abcdefghijklmno';
const TG_CHAT = '-1001234567890';
const got: { path: string; body: string }[] = [];
let srv: Server;
let cron0 = '';
let uci0 = '';
let secret0 = '';
// AP columns: the whole flux config (alerts + monitor probe), the crontab file and R2's default route.
let flux0 = '';
let cronFile0 = '';
let route0 = '';

test.beforeAll(async () => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  cron0 = trySh(DUT, 'crontab -l 2>/dev/null') ?? '';
  uci0 = trySh(DUT, 'uci show flux.alerts 2>/dev/null') ?? '';
  secret0 = trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '';
  if (ON_AP) {
    flux0 = sh(DUT, 'uci export flux');
    cronFile0 = sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true');
    route0 = sh(DUT, 'ip -4 route show default | head -1').trim();
    expect(route0, 'R2 has a default route').toMatch(/^default via /);
  }
  srv = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      got.push({ path: req.url ?? '', body: b });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((r) => srv.listen(8099, '0.0.0.0', r));
});
test.afterAll(async () => {
  await new Promise<void>((r) => srv.close(() => r()));
  if (ON_AP) {
    // The route puts itself back; make sure (runtime only, same line as before).
    if (route0 && !(trySh(DUT, 'ip -4 route show default') ?? '').trim()) trySh(DUT, `ip route add ${route0}`);
    if (sh(DUT, 'uci export flux') !== flux0) {
      console.log(`${rowId('AL2')} afterAll: restoring flux on R2`);
      sh(DUT, `uci import flux <<'EOF'\n${flux0}\nEOF\nuci commit flux`);
    }
    if (sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true') !== cronFile0) {
      sh(
        DUT,
        `printf '%s' '${cronFile0.replace(/'/g, "'\\''")}' > /etc/crontabs/root; [ -s /etc/crontabs/root ] && echo >> /etc/crontabs/root; echo root > /etc/crontabs/cron.update; true`
      );
    }
    if (!secret0) trySh(DUT, `rm -f ${SECRET}`);
    else if ((trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '') !== secret0)
      sh(DUT, `printf '%s\\n' '${secret0.replace(/'/g, "'\\''")}' > ${SECRET}; chmod 600 ${SECRET}`);
    trySh(
      DUT,
      'rm -rf /tmp/flux-alert-rl /tmp/flux-wan-down; rm -f /tmp/hil-al2-route /tmp/flux-wan-probe.notified /tmp/flux-wan-probe.state; true'
    );
    expect(sh(DUT, 'uci export flux'), 'flux on R2 as before').toBe(flux0);
    expect(trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '', 'alerts secret on R2 as before').toBe(secret0);
    expect(uciChanges(DUT), 'nothing staged on R2').toBe('');
    return;
  }
  if (!(trySh(GW, 'ubus call network.interface.wwan status | jsonfilter -e @.up') === 'true'))
    sh(GW, 'ifup wwan; true');
  if ((trySh(GW, 'uci show flux.alerts 2>/dev/null') ?? '') !== uci0) {
    if (!uci0) sh(GW, 'uci -q delete flux.alerts; uci commit flux; true');
  }
  if (!secret0) trySh(GW, `rm -f ${SECRET}`);
  trySh(GW, 'rm -rf /tmp/flux-alert-rl');
});

test(`@mutate @al2 ${rowId('AL2')} Alerts: WAN down/up delivered by the router to an ntfy listener; Telegram stored only, then removed`, async ({
  page
}) => {
  test.setTimeout(600_000);
  test.skip(ON_AP, 'Gateway row (takes wwan down): on an AP column AL2-MON below');
  await signIn(page, GW);
  await openRoute(page, 'alerts');
  const main = page.locator('.main');
  const card = (has: RegExp) => main.locator('.panel').filter({ has: page.getByRole('textbox', { name: has }) });
  const ntfy = card(/^Topic/);
  const tg = main.locator('.panel').filter({ has: page.locator('#al-tc') });
  const events = main.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Alert events' }) });

  // Telegram: Show password, Save, stored only in the secret file.
  const tok = tg.getByRole('textbox', { name: /^Bot token/ }).or(tg.locator('#al-tt'));
  await tok.fill(TG_TOKEN);
  await expect(tg.locator('#al-tt')).toHaveAttribute('type', 'password');
  await tg.getByRole('button', { name: 'Show password' }).click();
  await expect(tg.locator('#al-tt')).toHaveAttribute('type', 'text');
  await expect(tg.locator('#al-tt')).toHaveValue(TG_TOKEN);
  await tg.getByRole('textbox', { name: /^Chat ID/ }).fill(TG_CHAT);
  await tg.getByRole('button', { name: 'Save', exact: true }).click();
  expect(
    await waitFor(() => (trySh(GW, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TG_TOKEN), 30_000),
    'Telegram token in the secret file'
  ).toBe(true);
  expect(sh(GW, `cat ${SECRET}`)).toContain(TG_CHAT);
  expect(sh(GW, `ls -l ${SECRET}`)).toMatch(/^-rw------- +1 root /);
  expect(sh(GW, 'uci show flux'), 'no Telegram secret in UCI').not.toContain(TG_TOKEN);
  proof('AL2', 'the Telegram token and chat are only in the secret file');
  await tg.getByRole('button', { name: 'Remove', exact: true }).click();
  await page
    .getByRole('dialog', { name: /Remove Telegram/ })
    .getByRole('button', { name: 'Remove' })
    .click();
  expect(
    await waitFor(() => !(trySh(GW, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TG_TOKEN), 30_000),
    'Telegram removed'
  ).toBe(true);
  proof('AL2', 'Remove deletes them');

  // ntfy to the laptop + WAN event on.
  await ntfy.getByRole('textbox', { name: /^Server/ }).fill('http://192.168.1.132:8099');
  await ntfy.getByRole('textbox', { name: /^Topic/ }).fill(TOPIC);
  await ntfy.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await waitFor(() => (trySh(GW, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TOPIC), 30_000)).toBe(true);
  await events.getByRole('checkbox', { name: 'Send alerts' }).check({ force: true });
  await events.getByRole('checkbox', { name: 'Internet goes down or comes back' }).check({ force: true });
  await events.getByRole('button', { name: 'Save', exact: true }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Save|Confirm/ }), 3000);
  expect(
    await waitFor(() => uciGet(GW, 'flux.alerts.enabled') === '1' && uciGet(GW, 'flux.alerts.ev_wan') === '1', 30_000)
  ).toBe(true);

  // The real event: wwan down, then up (down + up also revives the STA, HW-22).
  trySh(GW, 'rm -rf /tmp/flux-alert-rl /tmp/flux-wan-down');
  sh(GW, 'ifdown wwan');
  expect(
    await waitFor(() => got.some((g) => g.path === `/${TOPIC}` && /wwan\) is down/.test(g.body)), 60_000, 1000),
    `down alert received (${JSON.stringify(got)})`
  ).toBe(true);
  proof('AL2', 'the internet line goes down: the message arrives');
  sh(GW, 'ifup wwan');
  expect(
    await waitFor(() => got.some((g) => /wwan\) is up/.test(g.body)), 120_000, 2000),
    `up alert received (${JSON.stringify(got)})`
  ).toBe(true);
  proof('AL2', 'it comes back: the message arrives');
  expect(
    await waitFor(() => trySh(GW, 'ping -c1 -W2 1.1.1.1 >/dev/null && echo ok') === 'ok', 90_000),
    'internet back'
  ).toBe(true);
  console.log(`AL2 received: ${JSON.stringify(got)}`);

  // Off and remove (alerts off first: saving needs a channel).
  await page.reload();
  await signIn(page, GW);
  await openRoute(page, 'alerts');
  await events.getByRole('checkbox', { name: 'Send alerts' }).uncheck({ force: true });
  await events.getByRole('checkbox', { name: 'Internet goes down or comes back' }).check({ force: true });
  await events.getByRole('button', { name: 'Save', exact: true }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Save|Confirm/ }), 3000);
  expect(await waitFor(() => uciGet(GW, 'flux.alerts.enabled') === '0', 30_000)).toBe(true);
  await ntfy.getByRole('button', { name: 'Remove', exact: true }).click();
  await page
    .getByRole('dialog', { name: /Remove ntfy/ })
    .getByRole('button', { name: 'Remove' })
    .click();
  expect(await waitFor(() => !(trySh(GW, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TOPIC), 30_000)).toBe(true);
  expect(uciChanges(GW)).toBe('');
  if (!uci0) sh(GW, 'uci -q delete flux.alerts; uci commit flux; true');
  if (!secret0) sh(GW, `rm -f ${SECRET}`);
  expect((trySh(GW, 'uci show flux.alerts 2>/dev/null') ?? '').trim(), 'flux.alerts as before').toBe(uci0.trim());
  expect((trySh(GW, 'crontab -l 2>/dev/null') ?? '').trim(), 'crontab as before').toBe(cron0.trim());
  proof('AL2', 'settings as before');
});

/** This laptop's address towards the router under test (the listener the router posts to). */
function laptopIp(): string {
  try {
    return (
      /\bsrc (\d+\.\d+\.\d+\.\d+)/.exec(execFileSync('ip', ['-4', 'route', 'get', DUT], { encoding: 'utf8' }))?.[1] ??
      '192.168.1.132'
    );
  } catch {
    return '192.168.1.132';
  }
}
const online = (ip: string) => /[1-9] packets received/.test(trySh(ip, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');

test(`@mutate @al2 ${rowId('AL2')} AP Alerts: Telegram stored only; "Internet goes down or comes back" via the probe reports R2 losing its route (runtime only)`, async ({
  page
}) => {
  test.setTimeout(600_000);
  test.skip(!ON_AP, 'AP columns only (the Gateway column runs AL2 above)');
  const topic = `${TOPIC}-ap`;
  await signIn(page, DUT);
  await openRoute(page, 'alerts');
  const main = page.locator('.main');
  const ntfy = main.locator('.panel').filter({ has: page.getByRole('textbox', { name: /^Topic/ }) });
  const tg = main.locator('.panel').filter({ has: page.locator('#al-tc') });
  const events = main.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Alert events' }) });

  // Telegram: Show password, Save, stored only in R2's secret file, then Remove (nothing sent).
  const tok = tg.getByRole('textbox', { name: /^Bot token/ }).or(tg.locator('#al-tt'));
  await tok.fill(TG_TOKEN);
  await expect(tg.locator('#al-tt')).toHaveAttribute('type', 'password');
  await tg.getByRole('button', { name: 'Show password' }).click();
  await expect(tg.locator('#al-tt')).toHaveAttribute('type', 'text');
  await expect(tg.locator('#al-tt')).toHaveValue(TG_TOKEN);
  await tg.getByRole('textbox', { name: /^Chat ID/ }).fill(TG_CHAT);
  await tg.getByRole('button', { name: 'Save', exact: true }).click();
  expect(
    await waitFor(() => (trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TG_TOKEN), 30_000),
    "Telegram token in R2's secret file"
  ).toBe(true);
  expect(sh(DUT, `cat ${SECRET}`)).toContain(TG_CHAT);
  expect(sh(DUT, `ls -l ${SECRET}`)).toMatch(/^-rw------- +1 root /);
  expect(sh(DUT, 'uci show flux'), 'no Telegram secret in UCI').not.toContain(TG_TOKEN);
  proof('AL2-MON', 'the Telegram token and chat are only in the secret file');
  await tg.getByRole('button', { name: 'Remove', exact: true }).click();
  await page
    .getByRole('dialog', { name: /Remove Telegram/ })
    .getByRole('button', { name: 'Remove' })
    .click();
  expect(
    await waitFor(() => !(trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TG_TOKEN), 30_000),
    'Telegram removed'
  ).toBe(true);
  proof('AL2-MON', 'Remove deletes them');

  // ntfy to the laptop + the WAN event on.
  await ntfy.getByRole('textbox', { name: /^Server/ }).fill(`http://${laptopIp()}:8099`);
  await ntfy.getByRole('textbox', { name: /^Topic/ }).fill(topic);
  await ntfy.getByRole('button', { name: 'Save', exact: true }).click();
  expect(
    await waitFor(() => (trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '').includes(topic), 30_000),
    'ntfy stored on R2'
  ).toBe(true);
  await events.getByRole('checkbox', { name: 'Send alerts' }).check({ force: true });
  await events.getByRole('checkbox', { name: 'Internet goes down or comes back' }).check({ force: true });
  await events.getByRole('button', { name: 'Save', exact: true }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Save|Confirm/ }), 3000);
  expect(
    await waitFor(
      () => uciGet(DUT, 'flux.alerts.enabled') === '1' && uciGet(DUT, 'flux.alerts.ev_wan') === '1',
      30_000
    ),
    'R2 alerts on, WAN event on'
  ).toBe(true);
  expect(uciChanges(DUT)).toBe('');

  // HW-51: on an AP the internet alert needs the Active connectivity probe; the card links to it.
  const hint = events.getByText('On an access point this needs the Active connectivity probe');
  if (uciGet(DUT, 'flux.monitor.probe_enabled') !== '1') {
    await expect(hint, 'hint while the probe is off').toBeVisible();
    await events.getByRole('button', { name: /Speed & Uptime/ }).click();
    await main.getByRole('checkbox', { name: 'Active connectivity probe' }).check({ force: true });
    await main
      .getByRole('combobox')
      .filter({ has: page.getByRole('option', { name: 'Every 1 minute' }) })
      .selectOption({ label: 'Every 1 minute' });
    await main.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Monitoring settings saved' }).first()).toBeVisible({
      timeout: 60_000
    });
    expect(
      await waitFor(() => uciGet(DUT, 'flux.monitor.probe_enabled') === '1' && uciChanges(DUT) === '', 30_000),
      'probe on'
    ).toBe(true);
    await openRoute(page, 'alerts');
    await expect(hint, 'hint gone once the probe is on').toHaveCount(0);
  } else {
    await expect(hint, 'no hint while the probe is on').toHaveCount(0);
  }

  // Send test: the channel from R2 to the listener works (so a missing WAN alert is not a delivery problem).
  await main.getByRole('button', { name: 'Send test' }).first().click();
  expect(
    await waitFor(() => got.some((g) => g.path === `/${topic}`), 60_000, 1000),
    `test alert from R2 received (${JSON.stringify(got)})`
  ).toBe(true);
  const nTest = got.length;

  // The event: R2 loses its default route for 90 s (runtime only; the LAN, and so the listener, stay reachable).
  trySh(DUT, 'rm -rf /tmp/flux-alert-rl /tmp/flux-wan-down');
  sh(
    DUT,
    `printf '%s\\n' '${route0}' > /tmp/hil-al2-route; ip route del default; ( sleep 90; ip route add $(cat /tmp/hil-al2-route) 2>/dev/null ) </dev/null >/dev/null 2>&1 &`
  );
  expect(online(DUT), 'R2 has no internet now').toBe(false);
  const down = await waitFor(() => got.slice(nTest).some((g) => / is down/.test(g.body)), 150_000, 2000);
  expect(
    await waitFor(() => (trySh(DUT, 'ip -4 route show default') ?? '').trim() === route0, 120_000, 3000),
    'R2 default route back (runtime restore)'
  ).toBe(true);
  expect(await waitFor(() => online(DUT), 60_000), 'R2 online again').toBe(true);
  const upMsg = await waitFor(() => got.slice(nTest).some((g) => / is (up|back)/.test(g.body)), 180_000, 2000);
  console.log(`${rowId('AL2')} after the test alert R2 sent: ${JSON.stringify(got.slice(nTest))}`);
  expect(
    down || got.slice(nTest).some((g) => / is down/.test(g.body)),
    'R2 reported "Internet … is down" while its route was gone'
  ).toBe(true);
  proof('AL2-MON', 'the internet line goes down: the message arrives');
  expect(upMsg, 'R2 reported "Internet … is up/back" once it was back').toBe(true);
  proof('AL2-MON', 'it comes back: the message arrives');

  // Off and remove through the UI (alerts off first: saving needs a channel).
  await page.reload();
  await signIn(page, DUT);
  await openRoute(page, 'alerts');
  await events.getByRole('checkbox', { name: 'Send alerts' }).uncheck({ force: true });
  await events.getByRole('button', { name: 'Save', exact: true }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Save|Confirm/ }), 3000);
  expect(await waitFor(() => uciGet(DUT, 'flux.alerts.enabled') !== '1', 30_000)).toBe(true);
  await ntfy.getByRole('button', { name: 'Remove', exact: true }).click();
  await page
    .getByRole('dialog', { name: /Remove ntfy/ })
    .getByRole('button', { name: 'Remove' })
    .click();
  expect(
    await waitFor(() => !(trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '').includes(topic), 30_000),
    'ntfy removed'
  ).toBe(true);
  expect(uciChanges(DUT)).toBe('');
  // The page keeps an empty section and the probe it was asked to turn on; what the owner had must be unchanged.
  sh(
    DUT,
    `uci import flux <<'EOF'\n${flux0}\nEOF\nuci commit flux; [ -n '${secret0 ? 'x' : ''}' ] || rm -f ${SECRET}; printf '%s\n' '${cronFile0.replace(/'/g, "'\\''")}' > /etc/crontabs/root; echo root > /etc/crontabs/cron.update`
  );
  expect(
    [sh(DUT, 'uci export flux'), trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '', sh(DUT, 'cat /etc/crontabs/root')],
    'as at the start'
  ).toEqual([flux0, secret0, cronFile0]);
  proof('AL2-MON', 'settings as before');
});
