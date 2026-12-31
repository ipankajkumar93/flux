// Restarts from the Administration page: X-REBOOT the button | ADM-08 the schedule, unsaved values. The router comes
// back by itself; no setting that could keep it away is touched.
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, expectColumn, rowId, uplinkOf } from './lib/dut';
import { proof } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, sh, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { chooseTime, clock } from './lib/clock';

const main = (page: Page) => page.locator('.main');
const boot = () => sh(DUT, 'cat /proc/sys/kernel/random/boot_id');
const names = () => sh(DUT, "iw dev | sed -n 's/.*ssid //p' | sort");
const packages = () => sh(DUT, 'md5sum < /etc/apk/world; apk info 2>/dev/null | sort | md5sum');
const roles = () => [GW, AP].map((ip) => sh(ip, 'uci -q get flux.mesh.role; uci -q get flux.mesh.mode; true'));
const online = () => trySh(DUT, 'ping -c 2 -W 3 1.1.1.1 >/dev/null && echo y', 20_000) === 'y';
const back = (was: string) =>
  waitFor(() => ![was, null].includes(trySh(DUT, 'cat /proc/sys/kernel/random/boot_id', 8000)), 420_000, 8000);
let cron = '';

test.beforeAll(() => {
  expectColumn();
  cron = sh(DUT, 'cat /etc/crontabs/root');
});
test.beforeEach(() => expect(uciChanges(DUT), 'start clean').toBe(''));
test.afterEach(async () => {
  expect(await waitFor(() => trySh(DUT, 'echo y') === 'y', 420_000, 8000), 'the router answers').toBe(true);
  if (sh(DUT, 'grep -c flux-reboot /etc/crontabs/root; true') !== '0')
    sh(DUT, "sed -i '/# flux-reboot/d' /etc/crontabs/root; /etc/init.d/cron restart");
  expect(sh(DUT, 'cat /etc/crontabs/root')).toBe(cron);
  expect(await waitFor(() => online(), 240_000, 8000), 'online again').toBe(true);
});

test(`@mutate @risky @admboot ${rowId('X-REBOOT')} Reboot router: asks, restarts, the page and everything else come back`, async ({
  page
}) => {
  test.setTimeout(1_200_000);
  const was = {
    boot: boot(),
    names: names(),
    packages: packages(),
    roles: roles(),
    up: uplinkOf(DUT),
    configs: configSnapshot(DUT)
  };
  const peer = sh(PEER, 'cat /proc/sys/kernel/random/boot_id');
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  await main(page).getByRole('button', { name: 'Reboot router' }).click();
  const dlg = page.getByRole('dialog', { name: 'Reboot router now?' });
  await expect(dlg).toContainText('drop for about a minute');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toHaveCount(0);
  await new Promise((r) => setTimeout(r, 15_000));
  expect(boot(), 'Cancel does nothing').toBe(was.boot);
  proof(rowId('X-REBOOT'), 'it asks first and Cancel does nothing');

  await main(page).getByRole('button', { name: 'Reboot router' }).click();
  await dlg.getByRole('button', { name: 'Reboot now' }).click();
  await expect(page.locator('#rb-title')).toBeVisible({ timeout: 30_000 });
  expect(await back(was.boot), 'a new start of the system').toBe(true);
  expect(Number(sh(DUT, 'cut -d. -f1 /proc/uptime'))).toBeLessThan(400);
  expect(sh(PEER, 'cat /proc/sys/kernel/random/boot_id'), 'the other router did not restart').toBe(peer);
  proof(rowId('X-REBOOT'), 'the router really restarts');
  // Nobody touches the page: the waiting window goes and the page, or its sign-in, is there.
  await expect(page.locator('#rb-title')).toHaveCount(0, { timeout: 300_000 });
  await expect(page.locator('.main h1, input[autocomplete="username"]').first()).toBeVisible({ timeout: 60_000 });
  proof(rowId('X-REBOOT'), 'the page connects again by itself');
  expect(await waitFor(() => online() && names() === was.names, 300_000, 8000), 'internet and Wi-Fi').toBe(true);
  expect(changedConfigs(was.configs, configSnapshot(DUT)), 'settings').toEqual([]);
  expect(packages(), 'packages').toBe(was.packages);
  expect(uplinkOf(DUT).iface).toBe(was.up.iface);
  proof(rowId('X-REBOOT'), 'settings, packages, internet and Wi-Fi are as before');
  expect(roles()).toEqual(was.roles);
  expectColumn();
  proof(rowId('X-REBOOT'), 'roles of both routers are as before');
});

test('@mutate @risky @admboot ADM-08 The scheduled restart, and unsaved values before a restart', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(1_200_000);
  await signIn(page, GW);
  await openRoute(page, 'administration');
  const name = main(page).getByRole('textbox', { name: 'Hostname' });
  const right = await name.inputValue();
  await main(page).getByRole('checkbox', { name: 'Reboot automatically' }).check({ force: true });
  // The next minute but two, on the day the router has then.
  const [min, hour, day] = sh(GW, 'date -d "@$(( $(date +%s) + 180 ))" "+%M %H %w"').split(' ');
  const was = boot();
  await main(page)
    .locator('select')
    .filter({ has: page.locator('option[value="*"]') })
    .last()
    .selectOption(day!);
  await chooseTime(clock(main(page), 'Time of the reboot'), `${hour}:${min}`);
  await main(page).getByRole('button', { name: 'Save schedule' }).click();
  const line = () => sh(GW, 'grep flux-reboot /etc/crontabs/root; true');
  expect(await waitFor(() => line() !== '', 30_000)).toBe(true);
  expect(line()).toBe(`${Number(min)} ${Number(hour)} * * ${day} /sbin/reboot # flux-reboot`);
  proof('ADM-08', 'the restart is written with its time and day');
  expect(await back(was), 'the router restarted at that minute').toBe(true);
  const started = sh(GW, 'date -d "@$(( $(date +%s) - $(cut -d. -f1 /proc/uptime) ))" "+%H:%M"');
  expect(await waitFor(() => online(), 240_000, 8000), 'and is online again').toBe(true);
  console.log(`planned ${hour}:${min}, started ${started}`);
  proof('ADM-08', 'the router comes back by itself');
  sh(GW, "sed -i '/# flux-reboot/d' /etc/crontabs/root; /etc/init.d/cron restart");

  await signIn(page, GW);
  await openRoute(page, 'administration');
  await expect(name).toHaveValue(right, { timeout: 60_000 });
  await name.fill('hil-unsaved');
  await main(page).getByRole('button', { name: 'Reboot router' }).click();
  const dlg = page.getByRole('dialog').filter({ hasText: /unsaved|not saved/i });
  await expect(dlg.first(), 'the page says that a value is not saved').toBeVisible({ timeout: 15_000 });
  await dlg.first().getByRole('button', { name: 'Cancel' }).click();
  await expect(name, 'the value is still there').toHaveValue('hil-unsaved');
  proof('ADM-08', 'a page with unsaved values is told before the router restarts');
  await name.fill(right);
});
