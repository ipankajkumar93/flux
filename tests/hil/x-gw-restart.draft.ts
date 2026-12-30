// What a restart of the Gateway must leave as it is, one restart for all: ROUTE-01 a static route | LED-01 an LED rule
// | STEER-02 packet steering on all cores (first a network restart) | SPD-05 a speed test that the restart cuts off.
// The settings are packed first (lib/wayBack.ts).
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { bootId, hasInternet, nextBoot } from './lib/rescue';
import { reachable, sh, trySh, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { packRouter, unpackRouter } from './lib/wayBack';

test.skip(ON_AP, 'Gateway rows');
const FAR = '10.20.0.1';
const LOCK = '/var/lock/flux-speedtest.lock';
const LED = 'blue:status';
const main = (page: Page) => page.locator('.main');
test.beforeAll(() => expectColumn());
test.beforeEach(async () => {
  test.setTimeout(1_800_000);
  await packRouter(DUT, 28);
  sh(PEER, `ip addr replace ${FAR}/32 dev lo`);
});
test.afterEach(async () => {
  test.setTimeout(1_800_000);
  trySh(PEER, `ip addr del ${FAR}/32 dev lo`);
  await unpackRouter(DUT);
  sh(
    DUT,
    '/etc/init.d/packet_steering restart; /etc/init.d/led restart >/dev/null 2>&1; /etc/init.d/flux-netled restart; true',
    60_000
  );
});

const box = (page: Page) => main(page).getByRole('combobox', { name: 'Packet Steering' });
/** Receive queues of the real network ports that every core serves. */
const allCores = () => {
  const mask = (2 ** Number(sh(DUT, "grep -c '^cpu[0-9]' /proc/stat")) - 1).toString(16);
  return (trySh(DUT, 'cat /sys/class/net/*/queues/rx-*/rps_cpus') ?? '')
    .split('\n')
    .filter((l) => l.replace(/^[0,]+/, '') === mask).length;
};
const farAnswers = () => trySh(DUT, `ping -c1 -W2 -I br-lan ${FAR} >/dev/null && echo ok`) === 'ok';
const blinks = () => {
  const d = `/sys/class/leds/${LED}`;
  return trySh(DUT, `grep -q '\\[timer\\]' ${d}/trigger && cat ${d}/delay_on ${d}/delay_off | tr '\\n' ' '`)?.trim();
};

test('@mutate @risky @gwrestart ROUTE-01 LED-01 STEER-02 SPD-05 Still there after a restart of the router', async ({
  page
}) => {
  await signIn(page, DUT);
  await openRoute(page, 'local-network/ports-routes');
  await main(page).getByRole('combobox', { name: 'Route interface' }).selectOption('lan');
  await main(page).getByRole('textbox', { name: 'Target network' }).fill('10.20.0.0');
  await main(page).getByRole('textbox', { name: 'Subnet mask' }).fill('255.255.255.0');
  await main(page).getByRole('textbox', { name: 'Gateway', exact: true }).fill(PEER);
  await main(page).getByRole('button', { name: 'Add route', exact: true }).click();
  await keepChanges(page, 120_000);
  expect(await waitFor(farAnswers, 30_000), 'the route works').toBe(true);

  await openRoute(page, 'packet-steering');
  await box(page).selectOption('all');
  await expect(page.locator('.toast').filter({ hasText: 'Packet steering: All cores' }).first()).toBeVisible({
    timeout: 90_000
  });
  expect(await waitFor(() => allCores() >= 2, 20_000), 'all cores').toBe(true);
  const queues = allCores();
  trySh(DUT, '(/etc/init.d/network restart >/dev/null 2>&1 &)');
  await page.waitForTimeout(20_000);
  expect(await waitFor(() => reachable(DUT) && allCores() === queues, 90_000), 'after a network restart').toBe(true);
  proof('STEER-02', 'All cores: still in the kernel after a network restart');
  const shown = async () => {
    await page.goto('about:blank');
    await signIn(page, DUT);
    await openRoute(page, 'packet-steering');
    await expect(box(page)).toHaveValue('all', { timeout: 40_000 });
  };
  await shown();
  expect(await waitFor(() => hasInternet(DUT), 120_000, 5000), 'internet for the speed test').toBe(true);

  // The internet status light uses this LED too: off, as the page does it.
  await openRoute(page, 'led-config');
  await main(page)
    .locator('.net-led')
    .getByRole('checkbox', { name: 'Internet status light' })
    .setChecked(false, { force: true });
  expect(await waitFor(() => trySh(DUT, 'pgrep -f "net-led.uc run"') === null, 30_000)).toBe(true);
  sh(
    DUT,
    `s=$(uci add system led); uci set system.$s.name='HIL blink'; uci set system.$s.sysfs='${LED}'; uci set system.$s.trigger=timer; uci set system.$s.delayon=300; uci set system.$s.delayoff=900; uci commit system; /etc/init.d/led restart >/dev/null 2>&1`,
    30_000
  );
  expect(blinks()).toBe('300 900');
  sh(DUT, '/etc/init.d/led restart >/dev/null 2>&1', 30_000);
  expect(blinks(), 'after a restart of the service').toBe('300 900');

  await openRoute(page, 'speed-uptime');
  await main(page).getByRole('button', { name: 'Run speed test' }).click();
  expect(await waitFor(() => trySh(DUT, `test -e ${LOCK} && echo y`) === 'y', 20_000, 300), 'the test runs').toBe(true);
  const boot = bootId(DUT);
  trySh(DUT, 'sync; reboot', 10_000);
  await nextBoot(DUT, boot);
  expect(trySh(DUT, `test -e ${LOCK} && echo y; true`), 'no lock').toBe('');
  const job = JSON.parse(sh(DUT, 'ubus call flux.monitor speed_job')) as { running?: boolean };
  expect(job.running ?? false).toBe(false);
  await page.goto('about:blank');
  await signIn(page, DUT);
  await openRoute(page, 'speed-uptime');
  await expect(main(page).getByRole('button', { name: 'Run speed test' })).toBeEnabled({ timeout: 40_000 });
  proof('SPD-05', 'a test that a restart cuts off is not shown as still running afterwards');

  expect(await waitFor(farAnswers, 120_000, 4000), 'the route').toBe(true);
  expect(sh(DUT, `ip route get ${FAR}`)).toContain(`via ${PEER}`);
  proof('ROUTE-01', 'still there after a restart of the router');
  expect(await waitFor(() => allCores() === queues, 90_000, 4000), `queues with all cores: ${allCores()}`).toBe(true);
  expect(uciGet(DUT, 'network.globals.packet_steering')).toBe('2');
  proof('STEER-02', 'All cores: still in the kernel after a restart of the router');
  await shown();
  proof('STEER-02', 'the page shows the same setting after both');
  expect(await waitFor(() => blinks() === '300 900', 60_000), `the LED: ${blinks()}`).toBe(true);
  proof('LED-01', 'a rule still works after the LED service starts again and after a restart');
});
