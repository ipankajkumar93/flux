// A time or a choice changed in the page itself (developer tools) is still refused: named at once, and not saved even when
// the switched-off button is switched on by hand.
import { expect, test } from '@playwright/test';
import { force, pressAnyway } from '../tests/hil/lib/tamper';
import { signIn } from './helpers';
import { chooseTime, clock, forceClock } from '../tests/hil/lib/clock';

test('blocked hours of a device', async ({ page }) => {
  await signIn(page, '#parental-controls');
  await page.locator('.devrow2').first().click();
  const on = page.getByRole('checkbox', { name: 'Enable parental schedule' });
  if (!(await on.isChecked())) await on.locator('xpath=ancestor::label').click();
  const from = clock(page, 'Blocked from');
  const days = page.locator('.main button.day');
  if (!(await page.locator('.main button.day.on').count())) await days.first().click();
  const said = page.locator('.main p[role=alert]').filter({ hasText: 'start and end times' });
  await expect(said).toHaveCount(0);
  await forceClock(from, '');
  await expect(said, 'an emptied time').toBeVisible();
  await forceClock(from, '25:00');
  await expect(said, 'an impossible time').toBeVisible();
  await pressAnyway(page, page.getByRole('button', { name: 'Save schedule' }), /start and end times/);
});

test('blocked hours in the device panel', async ({ page }) => {
  await signIn(page, '#devices');
  await page.locator('.devtable tbody tr').filter({ hasText: 'Kitchen Echo Dot' }).locator('.hint').first().click();
  const from = clock(page, 'Blocked from');
  await expect(from).toBeAttached();
  const on = page.getByRole('checkbox', { name: 'Enable parental schedule' });
  if (!(await on.isChecked())) await on.locator('xpath=ancestor::label').click();
  if (!(await page.locator('.dr-day.on').count())) await page.locator('.dr-day').first().click();
  await forceClock(from, '25:00');
  const card = page.locator('.panel').filter({ has: from }).last();
  await expect(card.getByRole('alert')).toContainText('start and end times');
  await pressAnyway(page, card.getByRole('button', { name: 'Save', exact: true }), /start and end times/);
});

test('scheduled reboot: an emptied time is not midnight', async ({ page }) => {
  await signIn(page, '#administration');
  const on = page.getByRole('checkbox', { name: 'Reboot automatically' });
  await on.locator('xpath=ancestor::label').click();
  const time = clock(page, 'Time of the reboot');
  const save = page.getByRole('button', { name: 'Save schedule' });
  await expect(save).toBeEnabled();
  for (const bad of ['', '25:00']) {
    await forceClock(time, bad);
    await expect(page.locator('.main p[role=alert]').filter({ hasText: '00:00 and 23:59' })).toBeVisible();
    await expect(save).toBeDisabled();
  }
  if (process.env.SHOTS) {
    await time.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOTS}/reboot-${page.viewportSize()!.width}.png` });
  }
  await pressAnyway(page, save, /00:00 and 23:59/);
  await chooseTime(time, '05:30');
  await expect(save).toBeEnabled();
});

test('lease time of a segment comes from a list, and nothing else is taken', async ({ page }) => {
  await signIn(page, '#network-segments');
  await page
    .getByRole('button', { name: /Create|Add|New/ })
    .first()
    .click();
  const d = page.getByRole('dialog');
  await expect(d).toBeVisible();
  const lease = d.locator('label').filter({ hasText: 'Lease duration' }).locator('select');
  for (let i = 0; i < 4 && !(await lease.count()); i++) await d.locator('.btn.primary').last().click();
  await expect(lease).toHaveValue('12h');
  await expect(lease.locator('option')).toHaveText(['1h', '12h', '24h', '7 days']);
  const next = d.getByRole('button', { name: /^Next/ });
  await expect(d.getByText(/lease duration looks like/)).toHaveCount(0);
  await force(lease, '25x');
  await expect(d.getByText(/lease duration looks like/).first()).toBeVisible();
  await expect(next).toBeDisabled();
});
