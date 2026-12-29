// Alerts: ntfy and Telegram each have their own switch; turning one off keeps its saved details.
import { expect, test } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

test('turn ntfy off, keep Telegram on; the events card does not undo it', async ({ page }) => {
  await signIn(page, '#alerts');
  const card = (name: string) =>
    page.locator('.main .panel').filter({ has: page.getByRole('heading', { level: 2, name }) });
  const [ntfy, tg, events] = [card('ntfy'), card('Telegram'), card('Alert events')];
  const ntfySwitch = ntfy.getByRole('checkbox', { name: 'Send to ntfy' });
  const save = (c: typeof ntfy) => c.getByRole('button', { name: 'Save', exact: true });

  // "Send alerts" is off: the switch is locked as it was, the details can still be edited.
  await expect(ntfySwitch).toBeDisabled();
  await expect(ntfySwitch).toBeChecked();
  await expect(ntfy.getByLabel(/^Server/)).toBeEnabled();

  await expect(tg.getByRole('checkbox'), 'no switch before it is set up').toHaveCount(0);
  await tg.getByLabel(/^Bot token/).fill('123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  await tg.getByLabel(/^Chat ID/).fill('-100123');
  await save(tg).click();
  await expect(tg.getByRole('checkbox', { name: 'Send to Telegram' })).toBeChecked();

  await events.getByRole('checkbox', { name: 'Send alerts' }).press('Space');
  await expect(ntfySwitch, 'follows the main switch before Save').toBeEnabled();
  await ntfy.getByLabel(/^Server/).fill('https://push.example.com');
  await ntfySwitch.press('Space'); // a forced click can land on the sticky top bar
  await expect(ntfy.locator('.statechip')).toHaveText('Off');
  await expect(tg.locator('.statechip')).toHaveText('On');
  await expect(ntfy.getByLabel(/^Server/), 'typed text survives the switch').toHaveValue('https://push.example.com');
  await ntfy.getByLabel(/^Server/).fill('');
  await expect(ntfy.getByRole('button', { name: 'Send test' })).toBeDisabled();
  await tg.getByRole('button', { name: 'Send test' }).click();
  await expect(page.getByText('Test alert sent to Telegram.')).toBeVisible();

  await events.getByRole('checkbox', { name: 'A new device joins' }).click({ force: true });
  await save(events).click();
  await expect(save(events)).toBeDisabled();
  await page.locator('.page-head').getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('.page-head').getByRole('button', { name: 'Refresh' })).toBeEnabled(); // reading is done
  await expect(ntfySwitch).not.toBeChecked();
  await expect(ntfy.locator('.statechip')).toHaveText('Off');
  await expect(ntfy.getByRole('button', { name: 'Remove', exact: true }), 'details kept').toBeVisible();

  await events.getByRole('checkbox', { name: 'Send alerts' }).press('Space');
  await save(events).click();
  for (const [c, on] of [
    [ntfy, false],
    [tg, true]
  ] as const) {
    await expect(c.getByRole('checkbox')).toBeDisabled();
    await expect(c.getByRole('checkbox'), 'last state kept').toBeChecked({ checked: on });
  }
});

test('a change cannot be made, and then lost, while Refresh is reading', async ({ page }) => {
  await page.clock.install();
  await signIn(page, '#alerts');
  const main = page.getByRole('checkbox', { name: 'Send alerts' });
  const refresh = page.locator('.page-head').getByRole('button', { name: 'Refresh' });
  await expect(main).not.toBeChecked();
  await page.clock.pauseAt(Date.now() + 60_000); // the router's answer waits
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await main.press('Space');
  await expect(main, 'locked while reading').not.toBeChecked();
  await page.clock.resume();
  await expect(refresh).toBeEnabled();
  await main.press('Space');
  await expect(main).toBeChecked();
});

for (const theme of ['light', 'dark'])
  test(`the switch sits at the right of the card header, ${theme}`, async ({ page }, info) => {
    await page.addInitScript((t) => localStorage.setItem('flux-theme', t), theme);
    await signIn(page, '#alerts');
    const head = page.locator('.panel-h').filter({ has: page.getByRole('heading', { level: 2, name: 'ntfy' }) });
    await expect(head.locator('.toggle')).toBeVisible();
    const [h, t, title] = await Promise.all(
      [head, head.locator('.toggle'), head.locator('h2')].map((l) => l.boundingBox())
    );
    expect(h!.x + h!.width - (t!.x + t!.width)).toBeLessThanOrEqual(24);
    expect(Math.abs(t!.y + t!.height / 2 - (title!.y + title!.height / 2)), 'one line').toBeLessThanOrEqual(3);
    expect(await cardOverflow(page)).toEqual([]);
    await expect(head.locator('.statechip')).toHaveCSS('opacity', '0.45');
    if (process.env.SHOT_DIR)
      await page
        .locator('.panel')
        .filter({ has: head })
        .screenshot({ path: `${process.env.SHOT_DIR}/${theme}-${info.project.name}.png` });
  });
