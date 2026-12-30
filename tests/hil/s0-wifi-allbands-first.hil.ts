// WL-ALLFIRST (Gateway R1, read-only): Wi-Fi & Mesh opens on Unified Wi-Fi, listed before the per-band tabs
// (user request 2026-12-23: the unified network is the simple choice). Nothing is changed.
import { test, expect } from '@playwright/test';
import { GW, sh, uciChanges } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openRoute } from './lib/ui';

test('@wl-allfirst WL-ALLFIRST Wi-Fi & Mesh: Unified Wi-Fi first and selected on a router with 2+ radios', async ({
  page
}) => {
  const before = sh(GW, 'uci export wireless');
  await signIn(page, GW);
  await openRoute(page, 'main-wi-fi');
  const strip = page.locator('.main .seg[role=tablist]').filter({ hasText: 'Unified Wi-Fi' }).first();
  await expect(strip).toBeVisible({ timeout: 60_000 });
  const tabs = await strip.locator('button').allInnerTexts();
  const radios = sh(GW, "uci show wireless | grep -c '=wifi-device'").trim();
  console.log(`WL-ALLFIRST R1 radios=${radios} tabs=[${tabs.join(' | ')}]`);
  expect(tabs[0]).toBe('Unified Wi-Fi');
  expect(tabs.length).toBe(Number(radios) + 1);
  proof('WL-ALLFIRST', 'one tab per radio follows');
  await expect(strip.locator('button.active')).toHaveText('Unified Wi-Fi');
  proof('WL-ALLFIRST', 'Unified Wi-Fi is the first tab and selected');
  await expect(page.locator('.main').getByRole('heading', { name: /^Add Unified Wi-Fi/ })).toBeVisible();
  expect(sh(GW, 'uci export wireless'), 'read-only').toBe(before);
  expect(uciChanges(GW)).toBe('');
  proof('WL-ALLFIRST', 'opening the page writes nothing');
});
