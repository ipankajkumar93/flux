// Debug probe (not a matrix row): VPN Routing → Turn on policy routing on R1 with stock pbr. Cleans up.
import { test } from '@playwright/test';
import { GW, sh, trySh } from '../lib/router';
import { signIn, openRoute, pickTab } from '../lib/ui';

test.beforeAll(() => { sh(GW, 'apk add pbr >/dev/null 2>&1; true', 180_000); });
test.afterAll(() => {
  trySh(GW, '/etc/init.d/pbr stop; apk del pbr; rm -f /etc/config/pbr; true', 180_000);
  console.log(`probe cleanup: world ${sh(GW, 'md5sum /etc/apk/world | cut -c1-8')}`);
});

test('@dbg-pbron probe Turn on policy routing', async ({ page }) => {
  test.setTimeout(400_000);
  const t0 = Date.now();
  const ts = () => `+${Math.round((Date.now() - t0) / 1000)}s`;
  page.on('pageerror', (e) => console.log(`${ts()} PAGEERROR ${e.message.slice(0, 300)}`));
  await signIn(page, GW);
  await openRoute(page, 'wireguard-openvpn');
  await pickTab(page, 'VPN Routing').click();
  await page.waitForTimeout(3000);
  page.on('request', (r) => { if (r.url().endsWith('/ubus')) { const b = (r.postData() ?? '').replace(/"[0-9a-f]{32}",?/g, ''); if (!/"session","access"|network.interface","dump/.test(b)) console.log(`${ts()} req ${b.slice(0, 200)}`); } });
  page.on('response', async (r) => { if (r.url().endsWith('/ubus')) { const t = await r.text().catch(() => '?'); if (!/"interface":\[/.test(t)) console.log(`${ts()} res ${t.slice(0, 200)}`); } });
  await page.locator('.main').getByRole('button', { name: 'Turn on policy routing' }).click();
  await page.getByRole('dialog', { name: 'Turn on policy routing?' }).getByRole('button', { name: 'Turn on' }).click();
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(3000);
    const toasts = (await page.locator('.toast').allInnerTexts()).join(' | ');
    const dlg = (await page.getByRole('dialog').allInnerTexts()).join(' | ').replace(/\s+/g, ' ').slice(0, 200);
    if (toasts || dlg) console.log(`${ts()} toasts=[${toasts}] dialogs=[${dlg}]`);
    if (/Policy routing is on|Could not|did not/.test(toasts)) break;
  }
  console.log(`router: enabled=${trySh(GW, 'uci -q get pbr.config.enabled')} uplink=${trySh(GW, 'uci -q get pbr.config.uplink_interface')} changes=${trySh(GW, 'uci changes | wc -l')} svc=${trySh(GW, "ubus call service list '{\"name\":\"pbr\"}' | tr -s ' \\n' ' ' | cut -c1-300")}`);
});
