// Router data is attacker-controlled (DHCP hostnames, neighbour SSIDs, log lines). With the demo's
// hostile switch on, every such string is a script payload: it must show as text and never run.
import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('flux-mock-hostile', '1'));
});

for (const id of ['overview', 'devices', 'channel-scanner', 'system-log', 'diagnostics']) {
  test(`#${id}: hostile router data is shown as text and never runs`, async ({ page }) => {
    page.on('dialog', (d) => {
      throw new Error(`a dialog opened: ${d.message()}`);
    });
    await signIn(page, `#${id}`);
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as unknown as { __fluxXss?: number }).__fluxXss)).toBeUndefined();
    await expect(page.locator('img[src="x"], svg[onload]')).toHaveCount(0);
  });
}

test('#devices shows the hostile hostname literally', async ({ page }) => {
  await signIn(page, '#devices');
  await expect(page.getByText('<img src=x onerror="window.__fluxXss=1">').first()).toBeVisible();
});
