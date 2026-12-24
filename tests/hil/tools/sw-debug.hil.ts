// Debug trace (not a matrix row): /ubus calls behind Software's fleet "Sign in" and "Install curl".
import { test } from '@playwright/test';
import { GW, AP, trySh } from '../lib/router';
import { signIn, openRoute } from '../lib/ui';

test('@dbg-software trace', async ({ page }) => {
  test.setTimeout(400_000);
  const t0 = Date.now();
  page.on('request', (r) => { if (r.url().includes('/ubus')) { const b = r.postData() ?? ''; if (!/"(board|info|status|getWirelessDevices|get_status)"/.test(b)) console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s > ${r.url().replace(/^https?:\/\//, '').split('/')[0]} ${b.replace(/"ubus_rpc_session":"[^"]*"/, '').slice(0, 260)}`); } });
  page.on('response', async (r) => { if (r.url().includes('/ubus') && /exec|session|login|apk|file/.test(r.request().postData() ?? '')) console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s < ${r.status()} ${(await r.text().catch(() => '')).slice(0, 300)}`); });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('console', m.type(), m.text().slice(0, 200)); });
  await signIn(page, GW);
  await openRoute(page, 'software');
  const m = page.locator('.main');
  console.log('=== fleet Sign in');
  await m.locator('tr').filter({ hasText: AP }).getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign in & Continue' }).click();
  await page.waitForTimeout(8000);
  console.log('dialog still open:', await page.getByRole('dialog').count(), (await page.getByRole('dialog').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300));
  console.log('=== Install curl');
  await page.keyboard.press('Escape');
  await m.getByRole('button', { name: 'Install curl', exact: true }).click();
  await page.waitForTimeout(90_000);
  console.log('toasts:', await page.locator('.toast').allInnerTexts());
  console.log('router:', trySh(GW, 'apk info -e curl; logread | tail -n 5'));
});
