// System > Alerts on the Gateway, with a listener on the laptop as the ntfy server and as the Telegram server: nothing
// leaves the house. Settings are made in Flux; events go through the router's own sender (/usr/libexec/flux/notify).
// ALR-02 | ALR-03 | ALR-04 | ALR-05 | ALR-06 | ALR-07 | ALR-08 | ALR-09.
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn, rowId } from './lib/dut';
import { SSH_OPTS, configSnapshot, restoreConfigs, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, signIn, toasts } from './lib/ui';
import { proof } from './lib/proof';

test.skip(ON_AP, 'Gateway rows');
test.describe.configure({ mode: 'serial' });

const SECRET = '/etc/flux/alerts.secret';
const LAP = 'http://192.168.1.132:8098';
const TOPIC = 'hil-more';
const TG = { token: '123456789:HILfakeTokenNeverUsed_abcdefghijklmno', chat: '-1001234567890' };
const got: { to: 'ntfy' | 'telegram'; body: string; headers: Record<string, unknown> }[] = [];
let status = 200;
let srv: Server;
let before: Record<string, string> = {};
let cron0 = '';
let hadSecret = false;

test.beforeAll(async () => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
  cron0 = sh(DUT, 'cat /etc/crontabs/root');
  hadSecret = trySh(DUT, `[ -e ${SECRET} ] && echo y`) === 'y';
  expect(hadSecret, 'the owner has no alerts set up').toBe(false);
  srv = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      got.push({ to: req.url?.includes('/bot') ? 'telegram' : 'ntfy', body: b, headers: req.headers });
      res.writeHead(status);
      res.end('{}');
    });
  });
  await new Promise<void>((r) => srv.listen(8098, '0.0.0.0', r));
});
test.afterAll(async () => {
  await new Promise<void>((r) => srv.close(() => r()));
  restoreConfigs(DUT, before);
  if (!hadSecret) sh(DUT, `rm -f ${SECRET}`);
  if (sh(DUT, 'cat /etc/crontabs/root') !== cron0)
    shIn(
      DUT,
      'cat > /tmp/hil.cron && [ -s /tmp/hil.cron ] && cat /tmp/hil.cron > /etc/crontabs/root; rm -f /tmp/hil.cron; /etc/init.d/cron restart',
      `${cron0}\n`
    );
  sh(DUT, 'rm -rf /tmp/flux-alert-rl /tmp/flux-alert-mesh.json /tmp/hil-macs*; true');
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});
test.beforeEach(() => {
  status = 200;
  got.length = 0;
  sh(DUT, 'rm -rf /tmp/flux-alert-rl');
});

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** ssh without blocking this process: the listener lives in it and has to answer meanwhile. */
const shLive = (cmd: string) =>
  new Promise<string>((ok, bad) =>
    execFile('ssh', [...SSH_OPTS, `root@${DUT}`, cmd], { encoding: 'utf8', timeout: 90_000 }, (e, out) =>
      e ? bad(e) : ok(out)
    )
  );
/** One event through the router's own sender; Telegram goes to the laptop. Returns what the sender reports. */
const send = async (ev: string, msg: string) => {
  const out = await shLive(`FLUX_ALERTS_TG_API=${LAP}/tg /usr/libexec/flux/notify ${ev} ${q(msg)}; true`);
  return JSON.parse(out) as { ntfy: string; telegram: string };
};
/** Forget the 10-minute limit per event, so the next row does not wait. */
const again = () => sh(DUT, 'rm -rf /tmp/flux-alert-rl');
const arrived = (to: 'ntfy' | 'telegram') => got.filter((g) => g.to === to).map((g) => g.body);

const panel = (page: Page, title: string) =>
  page.locator('.main .panel').filter({ has: page.getByRole('heading', { name: title }) });
const chan = (page: Page, n: 'ntfy' | 'Telegram') => page.getByRole('checkbox', { name: `Send to ${n}` });
async function open(page: Page) {
  await signIn(page, DUT);
  await openRoute(page, 'alerts');
  await expect(panel(page, 'Alert events')).toBeVisible({ timeout: 30_000 });
}
async function saveEvents(page: Page, edit: () => Promise<void>) {
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });
  await edit();
  await panel(page, 'Alert events').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Alert settings saved' })).toBeVisible({ timeout: 30_000 });
  expect(uciChanges(DUT)).toBe('');
}

test(`@mutate @alrmore ${rowId('ALR-08')} An access token over plain http is refused; the secret is only in a file for root`, async ({
  page
}) => {
  test.setTimeout(200_000);
  await open(page);
  const card = panel(page, 'ntfy');
  await card.getByRole('textbox', { name: /^Server/ }).fill(LAP);
  await card.getByRole('textbox', { name: /^Topic/ }).fill(TOPIC);
  await card.getByRole('textbox', { name: /^Access token/ }).fill('tk_hil_token_0123456789');
  const save = card.getByRole('button', { name: 'Save', exact: true });
  if (await save.isEnabled()) await save.click();
  await page.waitForTimeout(2500);
  const said = `${(await toasts(page)).join(' ')} ${(await card.innerText()).replace(/\s+/g, ' ')}`;
  console.log(`ALR-08 http + token: ${said.slice(0, 220)}`);
  expect(said, 'the reason is shown').toMatch(/https/i);
  expect(trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '', 'token not stored').not.toContain('tk_hil');
  proof('ALR-08', 'a token with an http server is refused');

  await card.getByRole('textbox', { name: /^Access token/ }).fill('');
  await save.click();
  expect(
    await waitFor(() => (trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TOPIC), 30_000),
    'saved without it'
  ).toBe(true);
  const tg = panel(page, 'Telegram');
  await tg.locator('#al-tt').fill(TG.token);
  await tg.locator('#al-tc').fill(TG.chat);
  await tg.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await waitFor(() => (trySh(DUT, `cat ${SECRET}`) ?? '').includes(TG.chat), 30_000)).toBe(true);
  expect(sh(DUT, `ls -l ${SECRET}`)).toMatch(/^-rw------- +1 root /);
  proof('ALR-08', 'the file is readable by root only');
  expect(sh(DUT, 'uci show flux'), 'not in UCI').not.toContain(TG.token);
  expect(sh(DUT, `logread | grep -cF '${TG.token}' || true`), 'not in the log').toBe('0');
  proof('ALR-08', 'not in the settings, not in the log');
});

test(`@mutate @alrmore ${rowId('ALR-02')} "Send alerts" off with both channels on: nothing is sent, the switches keep their state and are locked; on again works`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await open(page);
  await saveEvents(page, async () => {
    await page.getByRole('checkbox', { name: 'Send alerts' }).check({ force: true });
  });
  await expect(chan(page, 'ntfy')).toBeChecked();
  await expect(chan(page, 'Telegram')).toBeChecked();
  const details = sh(DUT, `cat ${SECRET}`);
  expect(await send('wan_down', 'hil one')).toEqual({ ntfy: 'ok', telegram: 'ok' });
  expect([arrived('ntfy').length, arrived('telegram').length], 'both channels').toEqual([1, 1]);
  again();
  got.length = 0;

  await saveEvents(page, async () => {
    await page.getByRole('checkbox', { name: 'Send alerts' }).uncheck({ force: true });
  });
  for (const n of ['ntfy', 'Telegram'] as const) await expect(chan(page, n), `${n} locked`).toBeDisabled();
  expect(
    [uciGet(DUT, 'flux.alerts.ntfy_enabled'), uciGet(DUT, 'flux.alerts.tg_enabled')],
    'channels not switched off'
  ).not.toContain('0');
  proof('ALR-02', 'both channels keep their state and are locked');
  expect(await send('wan_down', 'hil two')).toEqual({ ntfy: 'off', telegram: 'off' });
  expect(got, 'nothing sent').toEqual([]);
  proof('ALR-02', 'off: an event sends nothing');
  expect(sh(DUT, `cat ${SECRET}`), 'the details').toBe(details);
  proof('ALR-02', 'the details stay saved');

  await saveEvents(page, async () => {
    await page.getByRole('checkbox', { name: 'Send alerts' }).check({ force: true });
  });
  await expect(chan(page, 'ntfy')).toBeChecked();
  await send('wan_down', 'hil three');
  expect(arrived('ntfy')).toEqual(['hil three']);
  proof('ALR-02', 'on again: an event arrives');
});

test(`@mutate @alrmore ${rowId('ALR-03')} Only one channel on: only that one gets the message, the other keeps its details`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await open(page);
  const secret = sh(DUT, `cat ${SECRET}`);
  for (const [off, on, opt] of [
    ['ntfy', 'telegram', 'ntfy_enabled'],
    ['Telegram', 'ntfy', 'tg_enabled']
  ] as const) {
    await chan(page, off).uncheck({ force: true });
    expect(await waitFor(() => uciGet(DUT, `flux.alerts.${opt}`) === '0', 30_000)).toBe(true);
    again();
    got.length = 0;
    await send('wan_down', `only ${on}`);
    expect(
      got.map((g) => g.to),
      `${off} off`
    ).toEqual([on]);
    proof('ALR-03', off === 'ntfy' ? 'ntfy off: only Telegram gets the message' : 'Telegram off: only ntfy gets it');
    await chan(page, off).check({ force: true });
    expect(await waitFor(() => uciGet(DUT, `flux.alerts.${opt}`) !== '0', 30_000)).toBe(true);
  }
  expect(sh(DUT, `cat ${SECRET}`), 'details unchanged').toBe(secret);
  proof('ALR-03', 'the saved details are unchanged');
});

test(`@mutate @alrmore ${rowId('ALR-04')} Quiet hours: over midnight, a window that is over, equal times`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await open(page);
  const h = Number(sh(DUT, 'date +%H'));
  const at = (n: number) => `${String((h + n + 24) % 24).padStart(2, '0')}:00`;
  const set = (a: string, b: string) =>
    saveEvents(page, async () => {
      await page.getByRole('textbox', { name: 'Quiet from' }).or(page.getByLabel('Quiet from')).first().fill(a);
      await page.getByRole('textbox', { name: 'Quiet until' }).or(page.getByLabel('Quiet until')).first().fill(b);
    });
  const cases: [string, string, boolean][] = [
    [at(-1), at(-2), true], // 23 hours, so it runs over midnight at any time of day
    [at(2), at(4), false]
  ];
  for (const [a, b, quiet] of cases) {
    await set(a, b);
    again();
    got.length = 0;
    await send('wan_down', `quiet ${a}-${b}`);
    console.log(`ALR-04 ${a}-${b} at ${sh(DUT, 'date +%H:%M')}: ${got.length} messages`);
    expect(got.length > 0, `${a} to ${b}`).toBe(!quiet);
  }
  expect(got.length, 'after a window that is over').toBeGreaterThan(0);
  proof('ALR-04', 'inside the hours nothing is sent, also over midnight');
  proof('ALR-04', 'outside it is sent');
  // Equal times could mean "never" or "all day": refused with the reason.
  await page.getByLabel('Quiet from').first().fill('09:00');
  await page.getByLabel('Quiet until').first().fill('09:00');
  await expect(panel(page, 'Alert events').getByText('Start and end must differ.')).toBeVisible();
  await expect(panel(page, 'Alert events').getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  proof('ALR-04', 'equal times are refused');
  await set('', '');
  got.length = 0;
  again();
  await send('wan_down', 'after');
  expect(arrived('ntfy'), 'no flood of old messages afterwards').toEqual(['after']);
  proof('ALR-04', 'no flood when the hours end');
});

test(`@mutate @alrmore ${rowId('ALR-05')} Server refuses or is down: the reason after Send test; an outage message is sent later with "back"`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await open(page);
  await chan(page, 'Telegram').uncheck({ force: true });
  expect(await waitFor(() => uciGet(DUT, 'flux.alerts.tg_enabled') === '0', 30_000)).toBe(true);
  await page.reload();
  await open(page);
  const card = panel(page, 'ntfy');
  const testBtn = card.getByRole('button', { name: /test/i });
  await testBtn.click();
  await expect.poll(() => got.length, { timeout: 20_000 }).toBe(1);
  await expect(page.locator('.toast').first()).toBeVisible();
  console.log(`ALR-05 test, server fine: ${(await toasts(page)).join(' | ')}`);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });

  status = 403;
  await expect(testBtn).toBeEnabled({ timeout: 30_000 });
  await testBtn.click();
  await expect(page.locator('.toast.toast-error').first()).toBeVisible({ timeout: 30_000 });
  console.log(`ALR-05 test, server refuses: ${(await toasts(page)).join(' | ')}`);

  got.length = 0;
  expect((await send('wan_down', 'line is down')).ntfy).toBe('failed');
  status = 200;
  got.length = 0;
  await send('wan_up', 'line is up');
  console.log(`ALR-05 later: ${JSON.stringify(arrived('ntfy'))}`);
  expect(arrived('ntfy')).toHaveLength(1);
  expect(arrived('ntfy')[0]).toMatch(/^line is down \(since \d\d:\d\d\)\nline is up$/);
  proof('ALR-05', 'the message of a lost internet is sent when it is back');
  await chan(page, 'Telegram').check({ force: true });
  expect(await waitFor(() => uciGet(DUT, 'flux.alerts.tg_enabled') !== '0', 30_000)).toBe(true);
});
