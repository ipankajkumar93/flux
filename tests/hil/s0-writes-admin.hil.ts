// System > Administration on the Gateway (R1): every save checked in UCI, in the running service
// and from outside (curl / ssh), then put back. A1 hostname + time zone | A1b NTP servers | A2 HTTP
// redirect + default page | A11 SSH port (rollback-protected) | A12 scheduled reboot (crontab only:
// the schedule is removed seconds later, it never fires). Password change is covered by J3.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { sh, trySh, uciGet, uciChanges, waitFor, HIL_KEY } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';

test.beforeAll(expectColumn);

test.describe.configure({ mode: 'default' }); // independent rows; each puts its own change back

const SYS = 'system.@system[0]';
const main = (page: Page) => page.locator('.main');
const panel = (page: Page, title: string) => main(page).locator('.panel').filter({ has: page.getByRole('heading', { name: title }) });

async function openAdmin(page: Page) {
  await openRoute(page, 'administration');
  await expect(main(page).getByRole('button', { name: 'Save NTP' })).toBeVisible({ timeout: 30_000 });
}

/** HTTP status + Location of http://R1/ (no redirects followed). */
function httpHead(path = '/'): { code: string; location: string; body: string } {
  const out = execFileSync('curl', ['-s', '-w', '\n%{http_code} %{redirect_url}', '--max-time', '8', `http://${DUT}${path}`], { encoding: 'utf8' });
  const lines = out.trimEnd().split('\n');
  const [code = '', location = ''] = (lines.pop() ?? '').split(' ');
  return { code, location, body: lines.join('\n') };
}

/** Runs `cmd` over ssh on a given port with the lab key (stdout; throws on failure). */
function sshOnRun(port: number, cmd: string): string {
  return execFileSync('ssh', ['-i', HIL_KEY, '-p', String(port), '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'ConnectTimeout=5', `root@${DUT}`, cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}
/** True when ssh on that port answers. */
function sshOn(port: number): boolean {
  try {
    return sshOnRun(port, 'echo ok').trim() === 'ok';
  } catch {
    return false;
  }
}
const confirmKeep = (page: Page) => page.locator('[role="dialog"][aria-labelledby="ca-title"]').getByRole('button', { name: /^Keep/ });
/** If Flux opens its rollback countdown (within 8 s), wait out "Verifying link…" and press Keep changes. */
async function keepIfAsked(page: Page) {
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  if (!(await dlg.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false))) return;
  await expect(confirmKeep(page), 'Keep changes offered once the link is verified').toBeEnabled({ timeout: 110_000 });
  await confirmKeep(page).click();
  await expect(dlg).toBeHidden({ timeout: 30_000 });
}

/** The running ntpd's full command line (ps w truncates it). */
const ntpdArgs = () => sh(DUT, 'for p in $(pidof ntpd); do tr "\\0" " " < /proc/$p/cmdline; echo; done');

let start: Record<string, string>;
test.beforeAll(() => {
  start = {
    hostname: uciGet(DUT, `${SYS}.hostname`),
    zonename: uciGet(DUT, `${SYS}.zonename`),
    timezone: uciGet(DUT, `${SYS}.timezone`),
    ntp: sh(DUT, 'uci show system.ntp'),
    redirect: uciGet(DUT, 'uhttpd.main.redirect_https'),
    index: uciGet(DUT, 'uhttpd.main.index_page'),
    cron: trySh(DUT, 'crontab -l 2>/dev/null') ?? ''
  };
  expect(uciChanges(DUT), 'start clean').toBe('');
});

test(`@mutate @a ${rowId('A1')} Hostname + Time zone: UCI, the running kernel hostname and /tmp/TZ change, then back`, async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openAdmin(page);
  const gen = panel(page, 'General');
  await gen.getByRole('textbox', { name: 'Hostname' }).fill('FluxHIL-R1');
  await gen.getByRole('combobox', { name: 'Time zone' }).selectOption('Europe/Berlin');
  await gen.getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Keep|Confirm/ }), 5000);
  expect(await waitFor(() => uciGet(DUT, `${SYS}.hostname`) === 'FluxHIL-R1', 60_000)).toBe(true);
  expect(uciGet(DUT, `${SYS}.zonename`)).toBe('Europe/Berlin');
  expect(uciGet(DUT, `${SYS}.timezone`)).toBe('CET-1CEST,M3.5.0,M10.5.0/3');
  expect(await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname').trim() === 'FluxHIL-R1', 30_000), 'kernel hostname').toBe(true);
  expect(await waitFor(() => sh(DUT, 'cat /tmp/TZ').trim() === 'CET-1CEST,M3.5.0,M10.5.0/3', 30_000), '/tmp/TZ').toBe(true);
  expect(sh(DUT, 'date +%Z').trim(), 'router clock in CET/CEST').toMatch(/^CES?T$/);
  expect(uciChanges(DUT)).toBe('');
  await page.reload();
  await openAdmin(page);
  await expect(panel(page, 'General').getByRole('textbox', { name: 'Hostname' })).toHaveValue('FluxHIL-R1');
  await expect(panel(page, 'General').getByRole('combobox', { name: 'Time zone' })).toHaveValue('Europe/Berlin');
  // Back.
  await panel(page, 'General').getByRole('textbox', { name: 'Hostname' }).fill(start.hostname);
  await panel(page, 'General').getByRole('combobox', { name: 'Time zone' }).selectOption(start.zonename);
  await panel(page, 'General').getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Keep|Confirm/ }), 5000);
  expect(await waitFor(() => uciGet(DUT, `${SYS}.hostname`) === start.hostname && uciGet(DUT, `${SYS}.zonename`) === start.zonename, 60_000)).toBe(true);
  // UTC: firstboot writes POSIX "GMT0", Flux (like LuCI's zone table) writes "UTC": the same zone.
  const tz = uciGet(DUT, `${SYS}.timezone`);
  if (start.zonename === 'UTC') expect(['GMT0', 'UTC']).toContain(tz);
  else expect(tz).toBe(start.timezone);
  if (tz !== start.timezone) console.log(`A1 NOTE timezone ${start.timezone} -> ${tz} (same zone)`);
  expect(await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname').trim() === start.hostname, 30_000)).toBe(true);
});

test(`@mutate @a ${rowId('A1b')} NTP servers: remove one, add one, Save NTP -> UCI + the running ntpd peers; then back`, async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openAdmin(page);
  const ntp0 = uciGet(DUT, 'system.ntp.server'); // an Adopted AP has the Gateway first (set at join)
  await main(page).getByRole('button', { name: 'Remove 3.openwrt.pool.ntp.org' }).click();
  const field = main(page).getByRole('textbox', { name: 'NTP servers' });
  await field.fill('time.cloudflare.com');
  await field.press('Enter');
  await main(page).getByRole('button', { name: 'Save NTP' }).click();
  const want = [...ntp0.split(' ').filter((x) => x !== '3.openwrt.pool.ntp.org'), 'time.cloudflare.com'].join(' ');
  expect(await waitFor(() => uciGet(DUT, 'system.ntp.server') === want, 60_000), 'uci servers').toBe(true);
  expect(await waitFor(() => /time\.cloudflare\.com/.test(ntpdArgs()) && !/3\.openwrt/.test(ntpdArgs()), 60_000), 'ntpd runs with the new peers').toBe(true);
  console.log('A1b ntpd:', ntpdArgs().trim());
  expect(uciChanges(DUT)).toBe('');
  // Back: drop the new one, add 3. again.
  await page.reload();
  await openAdmin(page);
  await main(page).getByRole('button', { name: 'Remove time.cloudflare.com' }).click();
  await field.fill('3.openwrt.pool.ntp.org');
  await field.press('Enter');
  await main(page).getByRole('button', { name: 'Save NTP' }).click();
  expect(await waitFor(() => uciGet(DUT, 'system.ntp.server') === ntp0, 60_000), 'servers back').toBe(true);
  const now = sh(DUT, 'uci show system.ntp');
  if (now !== start.ntp) console.log('A1b NOTE system.ntp differs from the start only by:\n', now, '\nvs\n', start.ntp);
});

test(`@mutate @a ${rowId('A2')} HTTP redirect off/on + "Open Flux at http://router/": curl sees each change`, async ({ page }) => {
  test.setTimeout(420_000);
  expect(start.redirect, 'lab starts with the redirect on').toBe('1');
  await signIn(page, DUT);
  await openAdmin(page);
  const access = panel(page, 'Web Access & Default page');
  expect(httpHead().code, 'redirect on: http answers with a redirect').toMatch(/^30[1278]$/);
  await access.getByRole('checkbox', { name: 'Redirect HTTP to HTTPS' }).uncheck({ force: true });
  await keepIfAsked(page);
  expect(await waitFor(() => uciGet(DUT, 'uhttpd.main.redirect_https') === '0', 60_000)).toBe(true);
  expect(await waitFor(() => httpHead().code === '200', 30_000), 'http served directly').toBe(true);
  // Default page on: http://router/ opens Flux.
  await access.getByRole('checkbox', { name: 'Open Flux at http://router/' }).check({ force: true });
  await keepIfAsked(page);
  expect(await waitFor(() => uciGet(DUT, 'uhttpd.main.index_page').includes('flux-home.html'), 60_000)).toBe(true);
  expect(await waitFor(() => /\/flux\//.test(httpHead().body), 30_000), 'http://router/ leads to /flux/').toBe(true);
  await access.getByRole('checkbox', { name: 'Open Flux at http://router/' }).uncheck({ force: true });
  await keepIfAsked(page);
  expect(await waitFor(() => uciGet(DUT, 'uhttpd.main.index_page') === start.index, 60_000), 'index_page back').toBe(true);
  // Redirect back on.
  await access.getByRole('checkbox', { name: 'Redirect HTTP to HTTPS' }).check({ force: true });
  await keepIfAsked(page);
  expect(await waitFor(() => uciGet(DUT, 'uhttpd.main.redirect_https') === '1', 60_000)).toBe(true);
  expect(await waitFor(() => /^30[1278]$/.test(httpHead().code) && httpHead().location.startsWith('https://'), 30_000), 'redirect to https again').toBe(true);
  expect(uciChanges(DUT)).toBe('');
});

test(`@mutate @a ${rowId('A11')} SSH port 2222 (verified apply, no dialog: the web UI still answers): dropbear moves, port 22 closes; then back to 22`, async ({ page }) => {
  test.setTimeout(420_000);
  await signIn(page, DUT);
  await openAdmin(page);
  const save = async (p: string) => {
    await main(page).getByRole('textbox', { name: 'SSH Port' }).fill(p);
    await main(page).getByRole('button', { name: 'Save SSH' }).click();
    await keepIfAsked(page); // only if a dialog does appear
    await expect(page.locator('.toast').filter({ hasText: 'SSH settings saved' }).first()).toBeVisible({ timeout: 120_000 });
  };
  try {
    await save('2222');
    expect(await waitFor(() => sshOn(2222), 90_000, 3000), 'ssh on 2222').toBe(true);
    expect(sshOn(22), 'port 22 closed').toBe(false);
    await page.reload();
    await openAdmin(page);
    await expect(main(page).getByRole('textbox', { name: 'SSH Port' }), 'UI reads the new port back').toHaveValue('2222');
    await save('22');
    expect(await waitFor(() => sshOn(22), 90_000, 3000), 'ssh back on 22').toBe(true);
  } finally {
    if (!sshOn(22) && sshOn(2222)) {
      console.log('A11 restoring port 22 over ssh :2222');
      sshOnRun(2222, 'uci set dropbear.main.Port=22; uci commit dropbear; (sleep 1; /etc/init.d/dropbear restart) >/dev/null 2>&1 &');
      expect(await waitFor(() => sshOn(22), 60_000, 3000)).toBe(true);
    }
  }
  expect(uciGet(DUT, 'dropbear.main.Port')).toBe('22');
  expect(sh(DUT, 'cat /etc/dropbear/authorized_keys'), 'lab key kept').toContain('flux');
  expect(uciChanges(DUT)).toBe('');
});

test(`@mutate @a ${rowId('A12')} Scheduled reboot: crontab line appears (cron reloaded) and is removed again`, async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, DUT);
  await openAdmin(page);
  const box = main(page).getByRole('checkbox', { name: 'Reboot automatically' });
  await box.check({ force: true });
  const day = String((new Date().getDay() + 3) % 7); // never today: it cannot fire during the test
  await main(page).locator('select').filter({ has: page.locator(`option[value="${day}"]`) }).last().selectOption(day);
  await main(page).getByRole('button', { name: 'Save schedule' }).click();
  try {
    expect(await waitFor(() => new RegExp(`^\\d+ \\d+ \\* \\* ${day} /sbin/reboot`, 'm').test(sh(DUT, 'crontab -l 2>/dev/null || true')), 30_000), 'crontab line').toBe(true);
    console.log('A12 crontab:', sh(DUT, 'crontab -l').trim());
  } finally {
    await box.uncheck({ force: true });
    await main(page).getByRole('button', { name: 'Save schedule' }).click();
    expect(await waitFor(() => !/\/sbin\/reboot/.test(sh(DUT, 'crontab -l 2>/dev/null || true')), 30_000), 'schedule removed').toBe(true);
  }
  expect((trySh(DUT, 'crontab -l 2>/dev/null') ?? '').trim()).toBe(start.cron.trim());
});
