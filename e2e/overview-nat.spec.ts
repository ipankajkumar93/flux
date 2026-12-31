import { expect, test } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

// HW-145: a private WAN address means either the provider's shared range or another router in front. Overview must name
// the right one (the demo takes the WAN address from ?wan=).
for (const [wan, says, not] of [
  ['192.168.0.210', 'behind another router (double NAT)', 'carrier-grade NAT'],
  ['100.70.1.2', 'carrier-grade NAT', 'double NAT']
] as const) {
  test(`Overview names what is in front of this router: ${wan}`, async ({ page }) => {
    await signIn(page, `?wan=${wan}`);
    await page.locator('.main svg.topo g.node').filter({ hasText: 'Internet' }).click();
    const detail = page.locator('.main .panel.detail');
    await expect(detail).toContainText(wan);
    await expect(detail).toContainText(says);
    await expect(detail).not.toContainText(not);
    expect(await cardOverflow(page)).toEqual([]);
  });
}
