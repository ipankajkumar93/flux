// System > Administration on the Gateway (R1): every save checked in UCI, in the running service
// and from outside (curl / ssh), then put back. A1 hostname + time zone | A1b NTP servers | A2 HTTP
// redirect + default page | A11 SSH port (rollback-protected) | A12 scheduled reboot (crontab only:
// the schedule is removed seconds later, it never fires). Password change is covered by J3.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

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

test(`@mutate @a ${rowId('A1')} Hostname + Time zone: UCI, the running kernel hostname and /tmp/TZ change, then back`, async ({
  page
}) => {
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
  expect(
    await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname').trim() === 'FluxHIL-R1', 30_000),
    'kernel hostname'
  ).toBe(true);
  proof(rowId('A1'), 'the name is in the settings and in the running system');
  expect(await waitFor(() => sh(DUT, 'cat /tmp/TZ').trim() === 'CET-1CEST,M3.5.0,M10.5.0/3', 30_000), '/tmp/TZ').toBe(
    true
  );
  expect(sh(DUT, 'date +%Z').trim(), 'router clock in CET/CEST').toMatch(/^CES?T$/);
  proof(rowId('A1'), 'the time zone too, and the clock follows');
  expect(uciChanges(DUT)).toBe('');
  await page.reload();
  await openAdmin(page);
  await expect(panel(page, 'General').getByRole('textbox', { name: 'Hostname' })).toHaveValue('FluxHIL-R1');
  await expect(panel(page, 'General').getByRole('combobox', { name: 'Time zone' })).toHaveValue('Europe/Berlin');
  await expect(page.locator('header').first(), 'the title bar shows the new name').toContainText('FluxHIL-R1');
  proof(rowId('A1'), 'the title bar shows the new name');
  // Back.
  await panel(page, 'General').getByRole('textbox', { name: 'Hostname' }).fill(start.hostname);
  await panel(page, 'General').getByRole('combobox', { name: 'Time zone' }).selectOption(start.zonename);
  await panel(page, 'General').getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Keep|Confirm/ }), 5000);
  expect(
    await waitFor(
      () => uciGet(DUT, `${SYS}.hostname`) === start.hostname && uciGet(DUT, `${SYS}.zonename`) === start.zonename,
      60_000
    )
  ).toBe(true);
  // UTC: firstboot writes POSIX "GMT0", Flux (like LuCI's zone table) writes "UTC": the same zone.
  const tz = uciGet(DUT, `${SYS}.timezone`);
  if (start.zonename === 'UTC') expect(['GMT0', 'UTC']).toContain(tz);
  else expect(tz).toBe(start.timezone);
  if (tz !== start.timezone) console.log(`A1 NOTE timezone ${start.timezone} -> ${tz} (same zone)`);
  expect(await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname').trim() === start.hostname, 30_000)).toBe(true);
  proof(rowId('A1'), 'settings as before');
});

test(`@mutate @a ${rowId('A1b')} NTP servers: remove one, add one, Save NTP -> UCI + the running ntpd peers; then back`, async ({
  page
}) => {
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
  proof(rowId('A1b'), 'a removed and an added server are in the settings');
  expect(
    await waitFor(() => /time\.cloudflare\.com/.test(ntpdArgs()) && !/3\.openwrt/.test(ntpdArgs()), 60_000),
    'ntpd runs with the new peers'
  ).toBe(true);
  proof(rowId('A1b'), 'the running time service asks exactly these');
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
  expect(now.replace(/system\.\S+\.server=.*/, ''), 'the servers are as before').toBe(
    start.ntp.replace(/system\.\S+\.server=.*/, '')
  );
  proof(rowId('A1b'), 'settings as before');
});

test(`@mutate @a ${rowId('A12')} Scheduled reboot: crontab line appears (cron reloaded) and is removed again`, async ({
  page
}) => {
  test.setTimeout(240_000);
  await signIn(page, DUT);
  await openAdmin(page);
  const box = main(page).getByRole('checkbox', { name: 'Reboot automatically' });
  await box.check({ force: true });
  const day = String((new Date().getDay() + 3) % 7); // never today: it cannot fire during the test
  await main(page)
    .locator('select')
    .filter({ has: page.locator(`option[value="${day}"]`) })
    .last()
    .selectOption(day);
  await main(page).getByRole('button', { name: 'Save schedule' }).click();
  try {
    expect(
      await waitFor(
        () => new RegExp(`^\\d+ \\d+ \\* \\* ${day} /sbin/reboot`, 'm').test(sh(DUT, 'crontab -l 2>/dev/null || true')),
        30_000
      ),
      'crontab line'
    ).toBe(true);
    await page.reload();
    await openAdmin(page);
    await expect(box, 'the switch is on').toBeChecked();
    const at = await main(page).locator('input[type="time"]').last().inputValue();
    await expect(
      main(page)
        .locator('select')
        .filter({ has: page.locator(`option[value="${day}"]`) })
        .last(),
      'a reload shows the time'
    ).toHaveValue(day);
    proof(rowId('A12'), 'a reload shows the time');
    const [h, m] = at.split(':').map(Number);
    expect(sh(DUT, 'crontab -l'), 'the line as it was set').toMatch(
      new RegExp(`^0?${m} 0?${h} \\* \\* ${day} /sbin/reboot`, 'm')
    );
    proof(rowId('A12'), 'the line is in the crontab with its time and day');
  } finally {
    await box.uncheck({ force: true });
    await main(page).getByRole('button', { name: 'Save schedule' }).click();
    expect(
      await waitFor(() => !/\/sbin\/reboot/.test(sh(DUT, 'crontab -l 2>/dev/null || true')), 30_000),
      'schedule removed'
    ).toBe(true);
  }
  expect((trySh(DUT, 'crontab -l 2>/dev/null') ?? '').trim()).toBe(start.cron.trim());
  proof(rowId('A12'), 'off removes only this line');
});
