// Debug probe (not a matrix row): Dual WAN Apply right after the HW-46 inert mwan3 install. Cleans up.
import { test } from '@playwright/test';
import { GW, sh, trySh } from '../lib/router';
import { signIn, openRoute } from '../lib/ui';

test.beforeAll(() => {
  sh(GW, "printf \"config globals 'globals'\\n\\toption mmx_mask '0x3F00'\\n\" > /etc/config/mwan3; apk add mwan3 >/dev/null 2>&1; true", 180_000);
});
test.afterAll(() => {
  trySh(GW, '/etc/init.d/mwan3 stop; apk del mwan3; rm -f /etc/config/mwan3 /etc/config/mwan3.apk-new; true', 180_000);
  console.log(`probe cleanup: world ${sh(GW, 'md5sum /etc/apk/world | cut -c1-8')}`);
});

test('@dbg-dwapply probe Dual WAN Apply', async ({ page }) => {
  test.setTimeout(300_000);
  const t0 = Date.now();
  const ts = () => `+${Math.round((Date.now() - t0) / 1000)}s`;
  page.on('console', (m) => console.log(`${ts()} console.${m.type()}: ${m.text().slice(0, 200)}`));
  page.on('pageerror', (e) => console.log(`${ts()} PAGEERROR ${e.message.slice(0, 300)}`));
  await signIn(page, GW);
  await openRoute(page, 'dual-wan');
  await page.waitForTimeout(3000);
  page.on('request', (r) => { if (r.url().endsWith('/ubus')) console.log(`${ts()} req ${(r.postData() ?? '').replace(/"[0-9a-f]{32}",?/g, '').slice(0, 200)}`); });
  page.on('response', async (r) => { if (r.url().endsWith('/ubus')) console.log(`${ts()} res ${(await r.text().catch(() => '?')).slice(0, 160)}`); });
  console.log(`${ts()} CLICK Apply (enabled=${await page.locator('.main').getByRole('button', { name: 'Apply' }).isEnabled()})`);
  await page.locator('.main').getByRole('button', { name: 'Apply' }).click();
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(5000);
    console.log(`${ts()} toasts=[${(await page.locator('.toast').allInnerTexts()).join(' | ')}] dialogs=[${(await page.getByRole('dialog').allInnerTexts()).join(' | ').replace(/\s+/g, ' ').slice(0, 200)}] btn=${await page.locator('.main .form-actions button').innerText()}`);
  }
  console.log(`router mwan3: ${trySh(GW, 'uci show mwan3 | tr "\\n" " "')} changes=${trySh(GW, 'uci changes | wc -l')}`);
});
