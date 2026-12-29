// Probe (not a matrix row): VPN > Create WireGuard server on a router WITHOUT wireguard-tools. Restores
// network + firewall from a snapshot afterwards.
import { test } from '@playwright/test';
import { GW, sh, trySh, uciChanges } from '../lib/router';
import { signIn, openRoute } from '../lib/ui';

test('@dbg-vpn-nowg probe', async ({ page }) => {
  test.setTimeout(400_000);
  const net0 = sh(GW, 'uci export network'); const fw0 = sh(GW, 'uci export firewall');
  try {
    await signIn(page, GW);
    await openRoute(page, 'wireguard-openvpn');
    const m = page.locator('.main');
    console.log('screen text:', (await m.innerText()).replace(/\s+/g, ' ').slice(0, 900));
    await m.getByRole('button', { name: 'Create WireGuard server' }).click();
    await page.waitForTimeout(3000);
    for (let i = 0; i < 30; i++) {
      const d = page.getByRole('dialog');
      if (await d.count()) { console.log('dialog:', (await d.first().innerText()).replace(/\s+/g, ' ').slice(0, 400)); break; }
      await page.waitForTimeout(2000);
    }
    await page.waitForTimeout(100_000);
    console.log('toasts:', await page.locator('.toast').allInnerTexts());
    console.log('after text:', (await m.innerText()).replace(/\s+/g, ' ').slice(0, 900));
    console.log('router wg0:', trySh(GW, 'uci -q show network.wg0; ifstatus wg0 | head -30; logread | grep -i "wg0\\|wireguard" | tail -5'));
    console.log('changes:', uciChanges(GW));
  } finally {
    if (sh(GW, 'uci export network') !== net0 || sh(GW, 'uci export firewall') !== fw0) {
      console.log('restoring network + firewall');
      sh(GW, `uci import network <<'EOF'\n${net0}\nEOF\nuci import firewall <<'EOF'\n${fw0}\nEOF\nuci commit network; uci commit firewall; /etc/init.d/network reload; fw4 reload >/dev/null 2>&1; true`);
    }
  }
});
