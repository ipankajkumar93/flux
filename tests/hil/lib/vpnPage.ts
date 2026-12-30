// The WireGuard server page of Flux, for the rows that need a server but do not test the page itself (VPN1, VPN2 do).
import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { DUT } from './dut';
import { trySh, uciChanges, waitFor } from './router';
import { openRoute } from './ui';
import { readWgConf, type WgConf } from './wgPeer';

const main = (page: Page) => page.locator('.main');
const said = (page: Page, text: string | RegExp) => page.locator('.toast').filter({ hasText: text }).first();
export const serverCard = (page: Page) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'wg0', exact: true }) });

/** Creates the server with the values the form offers, or a port of its own. Returns the UDP port. */
export async function createWgServer(page: Page, port = ''): Promise<number> {
  await openRoute(page, 'wireguard-openvpn');
  const box = main(page).locator('.form-row').filter({ hasText: 'Listen port (UDP)' }).getByRole('textbox');
  await expect(box, 'the form for a new server').toBeVisible({ timeout: 60_000 });
  if (port) await box.fill(port);
  const used = Number(await box.inputValue());
  await main(page).getByRole('button', { name: 'Create WireGuard server' }).click();
  await expect(said(page, 'WireGuard server created')).toBeVisible({ timeout: 180_000 });
  expect(await waitFor(() => trySh(DUT, 'wg show wg0 listen-port') === String(used), 60_000), 'wg0 listens').toBe(true);
  expect(uciChanges(DUT)).toBe('');
  return used;
}

export async function addWgDevice(page: Page, name: string): Promise<{ conf: WgConf; text: string }> {
  const card = serverCard(page);
  await card.getByRole('button', { name: '+ Add device' }).click();
  await card.getByPlaceholder('My phone').fill(name);
  await card.getByRole('button', { name: 'Add device & get QR' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('button', { name: 'Download .conf file' })).toBeVisible({ timeout: 120_000 });
  const file = page.waitForEvent('download');
  await dlg.getByRole('button', { name: 'Download .conf file' }).click();
  const text = readFileSync(await (await file).path(), 'utf8');
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(dlg).toBeHidden();
  return { conf: readWgConf(text), text };
}

export async function removeWgDevice(page: Page, name: string, nth = 0): Promise<void> {
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await serverCard(page)
    .locator('.devrow2')
    .filter({ hasText: name })
    .nth(nth)
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(said(page, 'Removed')).toBeVisible({ timeout: 120_000 });
}

export async function removeWgServer(page: Page): Promise<void> {
  await serverCard(page).getByRole('button', { name: 'Remove server' }).click();
  await page
    .getByRole('dialog', { name: 'Remove WireGuard server?' })
    .getByRole('button', { name: 'Remove server' })
    .click();
  await expect(said(page, 'WireGuard server removed')).toBeVisible({ timeout: 180_000 });
  expect(await waitFor(() => trySh(DUT, 'ip link show wg0') === null, 30_000), 'wg0 is gone').toBe(true);
}
