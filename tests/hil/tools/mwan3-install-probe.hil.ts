// Debug probe (not a matrix row): what the Software page shows while installing mwan3. Cleans up after.
import { test } from '@playwright/test';
import { GW, sh, trySh } from '../lib/router';
import { signIn, openRoute } from '../lib/ui';

test.afterAll(() => {
  trySh(GW, '/etc/init.d/mwan3 stop; apk del mwan3; rm -f /etc/config/mwan3; true', 180_000);
  console.log(`probe cleanup: world ${sh(GW, 'md5sum /etc/apk/world | cut -c1-8')}`);
});

test('@dbg-mwan3 probe mwan3 install from Software', async ({ page }) => {
  test.setTimeout(400_000);
  page.on('console', (m) => { if (m.type() === 'error') console.log(`console: ${m.text().slice(0, 200)}`); });
  const t0 = Date.now();
  page.on('request', (r) => { if (r.url().endsWith('/ubus')) console.log(`+${Math.round((Date.now() - t0) / 1000)}s req ${(r.postData() ?? '').replace(/"ubus_rpc_session":"[0-9a-f]+"/, '').slice(0, 160)}`); });
  page.on('response', async (r) => { if (r.url().endsWith('/ubus')) console.log(`+${Math.round((Date.now() - t0) / 1000)}s res ${r.status()} ${(await r.text().catch(() => '?')).slice(0, 120)}`); });
  page.on('requestfailed', (r) => console.log(`reqfailed: ${r.url().slice(0, 80)} ${r.failure()?.errorText}`));
  await signIn(page, GW);
  await openRoute(page, 'software');
  await page.locator('.main').getByRole('button', { name: 'Install mwan3', exact: true }).click();
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(15_000);
    const toasts = (await page.locator('.toast').allInnerTexts()).join(' | ');
    const log = (await page.locator('.main pre, .main .log, .main [class*=log]').allInnerTexts().catch(() => [])).join(' ').slice(0, 300);
    console.log(`t+${(i + 1) * 15}s toasts=[${toasts}] log=[${log.replace(/\s+/g, ' ')}] router: apk-has=${trySh(GW, 'apk info -e mwan3')?.trim() || '-'} boot=${trySh(GW, '/etc/init.d/mwan3 enabled && echo on || echo off')?.trim()} ps=${trySh(GW, 'pgrep -f "apk add" | head -1')?.trim() || '-'}`);
    if (/Installed mwan3|Install failed/.test(toasts)) break;
  }
});
