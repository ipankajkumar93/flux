// PAR-09: a pause with an end over a restart of the Gateway. The restart is the only risk; nothing of the network
// settings is changed, and the pause ends by itself even when the test does not come back.
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { joinLan, type LanDevice } from './lib/lanDevice';
import { proof } from './lib/proof';
import { endOldClock, setClock, startOldClock } from './lib/routerClock';
import { sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, pickTab, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway row');

const MAC = '02:00:5e:44:55:68';
const main = (page: Page) => page.locator('.main');
let before: Both;
let dev: LanDevice | undefined;
let clockMoved = false;

test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
});
test.afterEach(async () => {
  test.setTimeout(900_000);
  await waitFor(() => trySh(DUT, 'true') !== null, 300_000, 5000);
  if (clockMoved) endOldClock(DUT);
  clockMoved = false;
  await dev?.stop();
  dev = undefined;
  putBoth(before);
});

const now = () => Number(sh(DUT, 'date +%s'));
const uptime = () => Number(trySh(DUT, 'cut -d. -f1 /proc/uptime', 8000) ?? -1);
const shown = async (page: Page) => {
  await openRoute(page, 'parental-controls');
  await pickTab(main(page), 'People').click();
  const chip = main(page).getByText(/Paused until \d/);
  await expect(chip).toBeVisible({ timeout: 60_000 });
  return (await chip.innerText()).trim();
};

test('@mutate @risky @parboot PAR-09 A pause of an hour holds over a restart and ends on time without the page', async ({
  page
}) => {
  test.setTimeout(1_800_000);
  dev = await joinLan(MAC);
  await signIn(page, DUT);
  await expect(async () => {
    await page.reload();
    await signIn(page, DUT);
    await openRoute(page, 'parental-controls');
    await pickTab(main(page), 'People').click();
    await main(page).getByRole('button', { name: 'Add person', exact: true }).click({ timeout: 10_000 });
    await expect(
      main(page)
        .locator('.pp-form label.pp-check')
        .filter({ hasText: new RegExp(MAC, 'i') })
    ).toHaveCount(1, {
      timeout: 8000
    });
  }).toPass({ timeout: 120_000 });
  await main(page).getByPlaceholder('e.g. Maya').fill('Hil Restart');
  await main(page)
    .locator('.pp-form label.pp-check')
    .filter({ hasText: new RegExp(MAC, 'i') })
    .locator('input')
    .check();
  await main(page).locator('.pp-form').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Person saved.' }).first()).toBeVisible({ timeout: 90_000 });

  // Pressed on a router whose clock is 52 minutes behind: the hour then ends eight minutes from now.
  clockMoved = true;
  startOldClock(DUT);
  setClock(DUT, new Date(Date.now() - 52 * 60_000).toISOString().slice(0, 19));
  await main(page).getByRole('button', { name: 'Pause 1h', exact: true }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /paused/i })
      .first()
  ).toBeVisible({ timeout: 90_000 });
  endOldClock(DUT);
  clockMoved = false;
  const id = sh(DUT, `uci show flux | sed -n "s/^flux\\.\\([^.]*\\)\\.name='Hil Restart'$/\\1/p"`);
  const until = Number(uciGet(DUT, `flux.pause_${id}.until`));
  expect(until - now(), 'seconds until the end').toBeGreaterThan(360);
  expect(until - now()).toBeLessThan(500);
  expect(sh(DUT, 'nft list table inet flux'), 'the live rule has an end').toContain('meta time <');
  proof('PAR-09', 'the end time is on the router, not in the browser');
  expect(await waitFor(() => !dev!.online(), 20_000), 'paused').toBe(true);
  const label = await shown(page);
  await dev.stop();
  dev = undefined;

  const was = uptime();
  sh(DUT, '(sleep 2; reboot) >/dev/null 2>&1 &');
  expect(
    await waitFor(
      () => {
        const u = uptime();
        return u >= 0 && u < was;
      },
      300_000,
      5000
    ),
    'the router restarted'
  ).toBe(true);
  expect(
    await waitFor(
      () => trySh(DUT, 'ping -c 1 -W 3 1.1.1.1 >/dev/null && pidof ntpd >/dev/null && echo ok') === 'ok',
      180_000,
      5000
    ),
    'online again'
  ).toBe(true);
  expect(await waitFor(() => Math.abs(now() - Date.now() / 1000) < 30, 90_000), 'it knows the time').toBe(true);
  expect(now(), 'the pause has not ended yet').toBeLessThan(until - 90);
  // It joins and gets an address; that it has no internet is what this helper reports as an error.
  await expect(joinLan(MAC), 'the device after the restart').rejects.toThrow(/has no internet through/);
  expect(now(), 'still before the end').toBeLessThan(until);
  proof('PAR-09', 'after a restart the device is still paused');
  await signIn(page, DUT);
  expect(await shown(page), 'the end on the card').toBe(label);
  proof('PAR-09', 'the page shows the same end time before and after');
  await page.close();

  expect(await waitFor(() => now() >= until + 2, 600_000, 5000)).toBe(true);
  dev = await joinLan(MAC);
  expect(dev.online(), 'free after the end').toBe(true);
  expect(uciGet(DUT, `flux.pause_${id}.until`), 'nobody pressed Resume').toBe(String(until));
  proof('PAR-09', 'the pause ends at its time without the page open');
});
