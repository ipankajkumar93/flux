// O1: edits made outside Flux (SSH / LuCI) are shown as they are, and a Flux change to something else
// neither reverts them (committed) nor silently commits them (staged by another session).
import { test, expect } from '@playwright/test';
import { GW, sh, uciGet, uciChanges, waitFor, runningAps } from './lib/router';
import { signIn, openBand, keepChanges, clickIfShown } from './lib/ui';

test.describe.configure({ mode: 'serial' });

async function renameMain24(page: import('@playwright/test').Page, name: string) {
  const main = page.locator('.main');
  await main.getByRole('textbox', { name: 'Network name (SSID)' }).fill(name);
  await main.getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }));
  await keepChanges(page, 120_000);
}

test('@mutate @o1 O1a committed SSH edit (hide SSID) is shown, and a Flux rename keeps it', async ({ page }) => {
  test.setTimeout(420_000);
  expect(uciChanges(GW)).toBe('');
  sh(GW, "uci set wireless.default_radio0.hidden='1'; uci commit wireless; wifi reload radio0");
  await signIn(page, GW);
  await openBand(page, '2.4 GHz');
  await expect(page.locator('.main').getByRole('checkbox', { name: 'Hide SSID' }), 'UI shows the outside edit').toBeChecked();
  await renameMain24(page, 'FluxHIL-24o');
  expect(uciGet(GW, 'wireless.default_radio0.ssid')).toBe('FluxHIL-24o');
  expect(uciGet(GW, 'wireless.default_radio0.hidden'), 'outside edit kept').toBe('1');
  expect(await waitFor(() => sh(GW, 'grep -c "^ignore_broadcast_ssid=1" /var/run/hostapd-phy0.conf || true') === '1', 60_000), 'hostapd still hides it').toBe(true);
  // Back to the lab state (in Flux, so it also syncs; the AP follows anyway on the next sync).
  await page.locator('.main').getByRole('checkbox', { name: 'Hide SSID' }).uncheck({ force: true });
  await renameMain24(page, 'FluxHIL-24');
  expect(uciGet(GW, 'wireless.default_radio0.hidden')).toBe('0');
  expect(await waitFor(() => runningAps(GW).includes('FluxHIL-24'), 60_000)).toBe(true);
});

test('@mutate @o1 O1b staged (uncommitted) SSH edit is not committed by a Flux apply', async ({ page }) => {
  test.setTimeout(420_000);
  expect(uciChanges(GW)).toBe('');
  const lease0 = uciGet(GW, 'dhcp.lan.leasetime');
  // Another session's pending change: CLI uci stages in /tmp/.uci (the shared savedir), like a half-done edit.
  sh(GW, "uci set dhcp.lan.leasetime='7h'");
  expect(sh(GW, 'uci changes dhcp')).toContain("leasetime='7h'");
  await signIn(page, GW);
  await openBand(page, '2.4 GHz');
  const shown = await page.locator('body').innerText();
  console.log('O1b pending-change notice:', /pending|uncommitted|unsaved|staged/i.exec(shown)?.[0] ?? 'none');
  await renameMain24(page, 'FluxHIL-24p');
  try {
    expect(uciGet(GW, 'wireless.default_radio0.ssid')).toBe('FluxHIL-24p');
    expect(sh(GW, "awk '/config dhcp .lan./,/^$/' /etc/config/dhcp | grep leasetime"), 'foreign staged edit not committed').toContain(`'${lease0}'`);
  } finally {
    sh(GW, 'uci revert dhcp.lan.leasetime || true');
  }
  expect(uciChanges(GW)).toBe('');
  await openBand(page, '2.4 GHz');
  await renameMain24(page, 'FluxHIL-24');
});
