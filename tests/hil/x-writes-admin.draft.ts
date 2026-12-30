// System > Administration on the Gateway (R1): every save checked in UCI, in the running service
// and from outside (curl / ssh), then put back. A1 hostname + time zone | A1b NTP servers | A2 HTTP
// redirect + default page | A11 SSH port (rollback-protected) | A12 scheduled reboot (crontab only:
// the schedule is removed seconds later, it never fires). Password change is covered by J3.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { sh, trySh, uciGet, uciChanges, waitFor, HIL_KEY } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { armWayBack, callOffWayBack } from './lib/timedRestore';

test.beforeAll(expectColumn);
// Without this computer the router puts its web and SSH settings back after 20 minutes.
test.beforeEach(() =>
  armWayBack(DUT, ['/etc/config/uhttpd', '/etc/config/dropbear', '/etc/dropbear/authorized_keys'], 1200)
);
test.afterEach(() => expect(callOffWayBack(DUT), 'the way back was not needed').toBe(true));

test.describe.configure({ mode: 'default' }); // independent rows; each puts its own change back

const SYS = 'system.@system[0]';
const main = (page: Page) => page.locator('.main');
const panel = (page: Page, title: string) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: title }) });

async function openAdmin(page: Page) {
  await openRoute(page, 'administration');
  await expect(main(page).getByRole('button', { name: 'Save NTP' })).toBeVisible({ timeout: 30_000 });
}

/** HTTP status + Location of http://R1/ (no redirects followed). */
function httpHead(path = '/'): { code: string; location: string; body: string } {
  const out = execFileSync(
    'curl',
    ['-s', '-w', '\n%{http_code} %{redirect_url}', '--max-time', '8', `http://${DUT}${path}`],
    { encoding: 'utf8' }
  );
  const lines = out.trimEnd().split('\n');
  const [code = '', location = ''] = (lines.pop() ?? '').split(' ');
  return { code, location, body: lines.join('\n') };
}

/** Runs `cmd` over ssh on a given port with the lab key (stdout; throws on failure). */
function sshOnRun(port: number, cmd: string): string {
  return execFileSync(
    'ssh',
    [
      '-i',
      HIL_KEY,
      '-p',
      String(port),
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      'UserKnownHostsFile=/dev/null',
      '-o',
      'ConnectTimeout=5',
      `root@${DUT}`,
      cmd
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  );
}
/** True when ssh on that port answers. */
function sshOn(port: number): boolean {
  try {
    return sshOnRun(port, 'echo ok').trim() === 'ok';
  } catch {
    return false;
  }
}
const confirmKeep = (page: Page) =>
  page.locator('[role="dialog"][aria-labelledby="ca-title"]').getByRole('button', { name: /^Keep/ });
/** If Flux opens its rollback countdown (within 8 s), wait out "Verifying link…" and press Keep changes. */
async function keepIfAsked(page: Page) {
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  if (
    !(await dlg.waitFor({ state: 'visible', timeout: 8000 }).then(
      () => true,
      () => false
    ))
  )
    return;
  await expect(confirmKeep(page), 'Keep changes offered once the link is verified').toBeEnabled({ timeout: 110_000 });
  await confirmKeep(page).click();
  await expect(dlg).toBeHidden({ timeout: 30_000 });
}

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

test(`@mutate @risky @admweb ${rowId('A2')} HTTP redirect off/on + "Open Flux at http://router/": curl sees each change`, async ({
  page
}) => {
  test.setTimeout(420_000);
  expect(start.redirect, 'lab starts with the redirect on').toBe('1');
  await signIn(page, DUT);
  await openAdmin(page);
  const access = panel(page, 'Web Access & Default page');
  const web0 = sh(DUT, 'uci export uhttpd');
  expect(httpHead().code, 'redirect on: http answers with a redirect').toMatch(/^30[1278]$/);
  await access.getByRole('checkbox', { name: 'Redirect HTTP to HTTPS' }).uncheck({ force: true });
  await keepIfAsked(page);
  expect(await waitFor(() => uciGet(DUT, 'uhttpd.main.redirect_https') === '0', 60_000)).toBe(true);
  expect(await waitFor(() => httpHead().code === '200', 30_000), 'http served directly').toBe(true);
  proof(rowId('A2'), 'off: http shows the page');
  // The countdown of a change of the address runs out without an answer: the router takes it back alone.
  const ask = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  await access.getByRole('checkbox', { name: 'Redirect HTTP to HTTPS' }).check({ force: true });
  await expect(ask, 'a countdown is shown').toBeVisible({ timeout: 60_000 });
  expect(await waitFor(() => httpHead().code.startsWith('30'), 30_000), 'the redirect is on while it counts').toBe(
    true
  );
  await page.goto('about:blank');
  expect(
    await waitFor(() => uciGet(DUT, 'uhttpd.main.redirect_https') === '0' && httpHead().code === '200', 200_000, 5000),
    'taken back by the router'
  ).toBe(true);
  proof(rowId('A2'), 'not confirmed: taken back by the router');
  expect(uciChanges(DUT)).toBe('');
  await signIn(page, DUT);
  await openAdmin(page);
  // Default page on: http://router/ opens Flux.
  await access.getByRole('checkbox', { name: 'Open Flux at http://router/' }).check({ force: true });
  await keepIfAsked(page);
  expect(await waitFor(() => uciGet(DUT, 'uhttpd.main.index_page').includes('flux-home.html'), 60_000)).toBe(true);
  expect(await waitFor(() => /\/flux\//.test(httpHead().body), 30_000), 'http://router/ leads to /flux/').toBe(true);
  await access.getByRole('checkbox', { name: 'Open Flux at http://router/' }).uncheck({ force: true });
  await keepIfAsked(page);
  expect(await waitFor(() => uciGet(DUT, 'uhttpd.main.index_page') === start.index, 60_000), 'index_page back').toBe(
    true
  );
  proof(rowId('A2'), 'Open Flux at the address: the root opens Flux, off opens the page of before');
  // Redirect back on.
  await access.getByRole('checkbox', { name: 'Redirect HTTP to HTTPS' }).check({ force: true });
  await keepIfAsked(page);
  expect(await waitFor(() => uciGet(DUT, 'uhttpd.main.redirect_https') === '1', 60_000)).toBe(true);
  expect(
    await waitFor(() => /^30[1278]$/.test(httpHead().code) && httpHead().location.startsWith('https://'), 30_000),
    'redirect to https again'
  ).toBe(true);
  proof(rowId('A2'), 'redirect on: http leads to https');
  expect(sh(DUT, 'uci export uhttpd'), 'the web server settings as before').toBe(web0);
  proof(rowId('A2'), 'settings as before');
  expect(uciChanges(DUT)).toBe('');
});

test(`@mutate @risky @admweb ${rowId('A11')} SSH port 2222 (verified apply, no dialog: the web UI still answers): dropbear moves, port 22 closes; then back to 22`, async ({
  page
}) => {
  test.setTimeout(420_000);
  await signIn(page, DUT);
  await openAdmin(page);
  const ssh0 = sh(DUT, 'uci export dropbear');
  const save = async (p: string) => {
    await main(page).getByRole('textbox', { name: 'SSH Port' }).fill(p);
    await main(page).getByRole('button', { name: 'Save SSH' }).click();
    await keepIfAsked(page); // only if a dialog does appear
    await expect(page.locator('.toast').filter({ hasText: 'SSH settings saved' }).first()).toBeVisible({
      timeout: 120_000
    });
  };
  try {
    await save('2222');
    expect(await waitFor(() => sshOn(2222), 90_000, 3000), 'ssh on 2222').toBe(true);
    expect(sshOn(22), 'port 22 closed').toBe(false);
    proof(rowId('A11'), 'SSH answers on the new port only');
    await page.reload();
    await openAdmin(page);
    await expect(main(page).getByRole('textbox', { name: 'SSH Port' }), 'UI reads the new port back').toHaveValue(
      '2222'
    );
    proof(rowId('A11'), 'the page says the new port');
    await save('22');
    expect(await waitFor(() => sshOn(22), 90_000, 3000), 'ssh back on 22').toBe(true);
  } finally {
    if (!sshOn(22) && sshOn(2222)) {
      console.log('A11 restoring port 22 over ssh :2222');
      sshOnRun(
        2222,
        'uci set dropbear.main.Port=22; uci commit dropbear; (sleep 1; /etc/init.d/dropbear restart) >/dev/null 2>&1 &'
      );
      expect(await waitFor(() => sshOn(22), 60_000, 3000)).toBe(true);
    }
  }
  expect(uciGet(DUT, 'dropbear.main.Port')).toBe('22');
  expect(sh(DUT, 'uci export dropbear'), 'dropbear as before').toBe(ssh0);
  proof(rowId('A11'), 'port 22 again: settings as before');
  expect(sh(DUT, 'cat /etc/dropbear/authorized_keys'), 'lab key kept').toContain('flux');
  expect(uciChanges(DUT)).toBe('');
});
