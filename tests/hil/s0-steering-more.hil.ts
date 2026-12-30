// Packet Steering on a router with one core, or with a steering script of its model (STEER-01), and an LED Config page
// for a router without LEDs or with an LED of several colours (LED-03). One core and "no LED" cannot be had here: there
// the router's answer is changed on its way to the page. The model script is a real file on the router.
import { expect, test, type Page } from '@playwright/test';
import { changeReply } from './lib/changeReply';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import {
  changedConfigs,
  configSnapshot,
  restoreConfigs,
  sh,
  shIn,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { openRoute, signIn } from './lib/ui';

const SCRIPT = '/usr/libexec/platform/packet-steering.sh';
const main = (page: Page) => page.locator('.main');
const box = (page: Page) => main(page).getByRole('combobox', { name: 'Packet Steering' });
const rps = () => sh(DUT, 'cat /sys/class/net/*/queues/rx-*/rps_cpus');
let before: Record<string, string> = {};
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(() => {
  restoreConfigs(DUT, before);
  expect(changedConfigs(before, configSnapshot(DUT))).toEqual([]);
});

test('@steermore STEER-01 One core: nothing to share', async ({ page }) => {
  await signIn(page, DUT);
  const changed = await changeReply(page, 'file', 'read', (args, data) =>
    args.path === '/proc/stat' ? { data: (data as { data: string }).data.replace(/^cpu[1-9]\d* .*\n/gm, '') } : data
  );
  await openRoute(page, 'packet-steering');
  await expect(main(page).locator('.steer')).toContainText('1 core', { timeout: 30_000 });
  expect(changed(), 'the page read the changed answer').toBeGreaterThan(0);
  await expect(main(page).locator('.steer')).toContainText('nothing to share out');
  await expect(box(page)).toBeDisabled();
  expect(await box(page).locator('option').allTextContents()).toEqual(['Off']);
  proof('STEER-01', 'one core: the page says that there is nothing to share, no choice offered');
});

test('@steermore STEER-01 The real cores and choices', async ({ page }) => {
  await signIn(page, DUT);
  await openRoute(page, 'packet-steering');
  const cores = Number(sh(DUT, "grep -c '^cpu[0-9]' /proc/stat"));
  expect(cores).toBeGreaterThan(1);
  await expect(main(page).locator('.steer')).toContainText(`${cores} cores`, { timeout: 30_000 });
  expect(await box(page).locator('option').allTextContents()).toEqual(['Automatic (recommended)', 'All cores', 'Off']);
  const value = uciGet(DUT, 'network.globals.packet_steering');
  await expect(box(page)).toHaveValue(value === '2' ? 'all' : value === '0' ? 'off' : 'auto');
  proof('STEER-01', 'on this router the number of cores and the choices are the real ones');
});

test('@mutate @steermore STEER-01 The model has a script of its own', async ({ page }) => {
  test.setTimeout(400_000);
  expect(trySh(DUT, `ls ${SCRIPT}`), 'this router has none').toBeNull();
  const dir = trySh(DUT, `ls -d ${SCRIPT.replace(/\/[^/]*$/, '')}`) !== null;
  const start = rps();
  try {
    shIn(
      DUT,
      `mkdir -p ${SCRIPT.replace(/\/[^/]*$/, '')}; cat > ${SCRIPT}; chmod 755 ${SCRIPT}`,
      '#!/bin/sh\ndate +%s >> /tmp/hil-own-steer\n'
    );
    const sum = sh(DUT, `md5sum ${SCRIPT}; ls -l ${SCRIPT}`);
    await signIn(page, DUT);
    await openRoute(page, 'packet-steering');
    await expect(box(page)).toBeVisible({ timeout: 30_000 });
    expect(await box(page).locator('option').allTextContents()).toEqual(['Automatic (recommended)', 'Off']);
    for (const [mode, label, value] of [
      ['off', 'Off', '0'],
      ['auto', 'Automatic (recommended)', '1']
    ] as const) {
      sh(DUT, 'rm -f /tmp/hil-own-steer');
      await box(page).selectOption(mode);
      await expect(
        page
          .locator('.toast')
          .filter({ hasText: `Packet steering: ${label}` })
          .first()
      ).toBeVisible({
        timeout: 90_000
      });
      expect(uciGet(DUT, 'network.globals.packet_steering')).toBe(value);
      if (mode === 'auto')
        expect(await waitFor(() => trySh(DUT, 'ls /tmp/hil-own-steer') !== null, 20_000), 'OpenWrt ran it').toBe(true);
    }
    expect(sh(DUT, `md5sum ${SCRIPT}; ls -l ${SCRIPT}`)).toBe(sum);
    proof('STEER-01', 'own script of the model: only Automatic and Off are offered and the script stays as it is');
  } finally {
    sh(DUT, `rm -f ${SCRIPT} /tmp/hil-own-steer; ${dir ? 'true' : `rmdir ${SCRIPT.replace(/\/[^/]*$/, '')}`}`);
    restoreConfigs(DUT, before);
    sh(DUT, '/etc/init.d/packet_steering restart; true');
  }
  expect(await waitFor(() => rps() === start, 20_000), 'the cores as at the start').toBe(true);
});

test('@steermore LED-03 A router without LEDs', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  await signIn(page, DUT);
  const changed = await changeReply(page, 'luci', 'getLEDs', () => ({}));
  await openRoute(page, 'led-config');
  await expect(main(page).locator('.net-led, .panel').first()).toBeVisible({ timeout: 30_000 });
  expect(changed()).toBeGreaterThan(0);
  await expect(main(page)).toContainText(/has no (light|LED)/i);
  await expect(main(page).getByRole('button', { name: '+ Add LED rule' }), 'no form that cannot work').toHaveCount(0);
  proof('LED-03', 'no LED at all: the page says so and offers no form that cannot work');
});

test('@mutate @steermore LED-03 The status light: one light, three colours', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(500_000);
  const COLOURS = ['red', 'green', 'blue'];
  const lit = () =>
    sh(DUT, `for c in ${COLOURS.join(' ')}; do [ $(cat /sys/class/leds/$c:status/brightness) = 0 ] || echo $c; done`)
      .split('\n')
      .filter(Boolean);
  try {
    await signIn(page, DUT);
    await openRoute(page, 'led-config');
    const light = main(page).locator('.net-led').getByRole('checkbox', { name: 'Internet status light' });
    await light.setChecked(false, { force: true });
    expect(await waitFor(() => trySh(DUT, 'pgrep -f "net-led.uc run"') === null, 30_000)).toBe(true);
    const form = main(page)
      .locator('.panel')
      .filter({ has: page.getByRole('heading', { name: 'Add LED Configuration Rule' }) });
    const want: string[] = [];
    // green alone, then green and blue = cyan; red is told to be dark, or OpenWrt would leave it lit.
    for (const [colour, trigger] of [
      ['red', 'none'],
      ['green', 'default-on'],
      ['blue', 'default-on']
    ] as const) {
      if (!(await form.isVisible())) await main(page).getByRole('button', { name: '+ Add LED rule' }).click();
      await form.getByRole('textbox', { name: 'Name' }).fill(`HIL ${colour}`);
      await form.getByRole('combobox', { name: 'LED Name' }).selectOption(`${colour}:status`);
      await form.getByRole('combobox', { name: 'Trigger', exact: true }).selectOption(trigger);
      if (trigger === 'none') await form.getByRole('checkbox').first().setChecked(false, { force: true });
      await form.getByRole('button', { name: 'Add LED rule', exact: true }).click();
      await expect(
        page
          .locator('.toast')
          .filter({ hasText: `LED rule "HIL ${colour}" added` })
          .first()
      ).toBeVisible({ timeout: 60_000 });
      if (trigger !== 'none') want.push(colour);
      expect(
        await waitFor(() => JSON.stringify(lit()) === JSON.stringify(want), 20_000),
        `lit: ${lit().join(' ')}`
      ).toBe(true);
    }
    proof('LED-03', 'an LED with several colours works');
  } finally {
    restoreConfigs(DUT, before);
    sh(DUT, '/etc/init.d/led restart >/dev/null 2>&1; /etc/init.d/flux-netled restart; true', 60_000);
  }
});
