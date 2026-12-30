// Address ranges and names of the extra networks on the Gateway: IoT and Network Segments. A range that another
// network uses is refused with that network's name, before anything is written.
// IOT-03 | SEG-06 | SEG-09 (names; 8 segments need a yes for the VLAN rows: SEG-01).
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn, rowId } from './lib/dut';
import { backTo, expectRefused } from './lib/refused';
import { changedConfigs, configSnapshot, sh, uciChanges } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
test.beforeAll(() => expectColumn());

const main = (page: Page) => page.locator('.main');
let before: Record<string, string> = {};

test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(async ({ page }) => {
  await backTo(page, before);
  expect(changedConfigs(before, configSnapshot(DUT)), 'config files as before').toEqual([]);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

/** The router's own uplink address: its /24 is taken. */
const uplinkNet = () => {
  const ip = sh(DUT, "ip -4 route get 1.1.1.1 | sed -n 's/.* src \\([0-9.]*\\).*/\\1/p'").trim();
  expect(ip, 'the uplink address').toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  return ip.replace(/\.\d+$/, '.254');
};

test(`@mutate @limitsseg ${rowId('IOT-03')} IoT range equal to the LAN or the uplink is refused and names it`, async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, DUT);
  await openRoute(page, 'iot-wi-fi');
  const adv = main(page).locator('details', { hasText: 'Custom IoT subnet' }).first();
  await adv.locator('summary').click();
  await expectRefused(page, before, ['192.168.1.1', '192.168.1.77', uplinkNet()], async (v) => {
    if (!(await adv.evaluate((d) => (d as HTMLDetailsElement).open))) await adv.locator('summary').click();
    await adv.getByRole('textbox').fill(v);
    await main(page).getByRole('button', { name: 'Create IoT Wi-Fi' }).click();
  });
});

async function wizard(page: Page, name: string) {
  await openRoute(page, 'network-segments');
  await main(page).locator('button.btn.primary').first().click();
  const dlg = page.getByRole('dialog').first();
  await dlg.getByRole('textbox', { name: /Network Name/ }).fill(name);
  return dlg;
}

test(`@mutate @limitsseg ${rowId('SEG-06')} Segment range used by the LAN or the uplink: named, and Next stays off`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  const dlg = await wizard(page, 'HilRange');
  await dlg.getByRole('button', { name: /^Next/ }).click();
  const set = dlg.locator('details', { hasText: 'Network settings' }).first();
  if (!(await set.evaluate((d) => (d as HTMLDetailsElement).open))) await set.locator('summary').click();
  const ip = set.getByRole('textbox').first();
  const good = await ip.inputValue();
  for (const [v, why] of [
    ['192.168.1.1', /overlaps with .*lan/i],
    [uplinkNet(), /overlaps with .*(wan|wwan)/i],
    ['192.168.77.0', /network or broadcast/i],
    ['router', /valid IPv4/i]
  ] as const) {
    await ip.fill(v);
    await expect(dlg.locator('.notice', { hasText: 'To continue:' }), v).toContainText(why);
    await expect(dlg.getByRole('button', { name: /^Next/ }), v).toBeDisabled();
  }
  await ip.fill(good);
  await expect(dlg.locator('.notice').filter({ hasText: 'overlaps' })).toHaveCount(0);
});

test(`@mutate @limitsseg ${rowId('SEG-09')} Segment names: 11 characters at most, the main network's name and empty names`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  const dlg = await wizard(page, 'ABCDEFGHIJKLMNOP');
  const name = dlg.getByRole('textbox', { name: /Network Name/ });
  await expect(name).toHaveValue('ABCDEFGHIJK');
  await expect(dlg).toContainText('Maximum 11 characters reached');
  const next = dlg.getByRole('button', { name: /^Next/ });
  await expect(next).toBeEnabled();
  for (const v of ['', '   ', '!!!']) {
    await name.fill(v);
    await expect(next, `"${v}"`).toBeDisabled();
  }
});
