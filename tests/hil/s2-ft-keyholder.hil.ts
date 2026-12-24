// U-FT-KEYHOLDER HIL (RH2): upgrade path for routers set up by an older Flux, which wrote ft_psk_generate_local '1'
// (breaks FT-SAE between routers: Invalid PMKID, ~5 s reconnect; found by the real roaming test 2026-12-24).
// Roaming health on the Gateway flags each main network, Fix all removes the option on R1, the Adopted AP sync
// removes it on R2; hostapd then runs ft_psk_generate_local=0 with shared R0KH/R1KH key holders on both.
// Wireless on R1 and R2 ends equal to the start minus those lines (the fixed state is the intended end state;
// the old bytes are put back only if the test fails part-way).
// Needs R1 = Gateway, R2 = Adopted AP, both carrying the old '1'. Run: npm run hil -- --project=desktop --grep @ftkey
import { test, expect, type Page } from '@playwright/test';
import { AP, GW, sh, shIn, uciChanges, waitFor } from './lib/router';
import { clickIfShown, keepChanges, openRoute, signIn, toasts } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const card = (page: Page) => main(page).locator('.mx-health');
const raw = (ip: string) => sh(ip, 'cat /etc/config/wireless; echo .').slice(0, -1);
const OLD = "\toption ft_psk_generate_local '1'";
const withoutOld = (t: string) => t.split('\n').filter((l) => l !== OLD).join('\n');
const hostapdFt = (ip: string) => sh(ip, "cat /var/run/hostapd-phy*.conf | grep -cE '^ft_psk_generate_local=0$'; cat /var/run/hostapd-phy*.conf | grep -cE '^r0kh=ff:ff:ff:ff:ff:ff \\*'").split('\n').map(Number);

test('@mutate @ftkey RH2 old ft_psk_generate_local 1 found by Roaming health, Fix all + sync removes it on R1 and R2; hostapd shares FT keys', async ({ page }) => {
  test.setTimeout(900_000);
  const r1 = raw(GW);
  const r2 = raw(AP);
  const n1 = r1.split('\n').filter((l) => l === OLD).length;
  const n2 = r2.split('\n').filter((l) => l === OLD).length;
  console.log(`RH2 start: old option on ${n1} R1 / ${n2} R2 networks`);
  test.skip(n1 === 0, 'R1 has no old ft_psk_generate_local 1');
  expect(uciChanges(GW)).toBe('');
  expect(uciChanges(AP)).toBe('');
  let done = false;
  try {
    await signIn(page, GW);
    await openRoute(page, 'mesh');
    await expect(card(page)).toContainText('Fast roaming keys are not shared on', { timeout: 90_000 });
    console.log(`RH2 Mesh card: ${(await card(page).innerText()).replace(/\s+/g, ' ')}`);
    await card(page).getByRole('button', { name: /^Fix( all)?$/ }).first().click();
    const ask = page.getByRole('dialog').filter({ hasText: /roaming setting/ });
    await ask.getByRole('button', { name: 'Fix', exact: true }).click();
    const seen = new Set<string>();
    for (const end = Date.now() + 180_000; Date.now() < end; await page.waitForTimeout(500)) {
      if (await page.locator('[role="dialog"][aria-labelledby="ca-title"]').isVisible().catch(() => false)) await keepChanges(page, 120_000);
      for (const t of await toasts(page)) seen.add(t.replace(/\s+/g, ' '));
      if ([...seen].some((t) => /Roaming fix(ed| failed)/.test(t))) break;
    }
    console.log(`RH2 fix: ${[...seen].join(' | ')}`);
    expect([...seen].some((t) => /^Roaming fixed/.test(t))).toBe(true);
    expect(await waitFor(() => raw(GW) === withoutOld(r1), 60_000), 'R1: only the old lines removed').toBe(true);
    expect(await waitFor(() => { const [a, b] = hostapdFt(GW); return a >= n1 && b >= n1; }, 120_000, 3000), 'R1 hostapd: shared FT key holders').toBe(true);

    // R2 follows with the Wi-Fi sync (confirm it in this fresh tab first, S-10).
    if (n2) {
      await openRoute(page, 'beacons');
      const row = page.locator('.main tr').filter({ hasText: AP });
      // isVisible() does not wait: wait for the row's state first.
      await expect(row).toContainText('Out of sync', { timeout: 60_000 });
      await row.getByRole('button', { name: 'Sync now' }).click();
      await page.getByRole('button', { name: 'Use my Gateway password' }).click();
      await clickIfShown(main(page).getByRole('button', { name: 'Connect', exact: true }), 5000);
      await main(page).getByRole('button', { name: 'Sync Wi-Fi' }).click({ timeout: 30_000 });
      await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Sync|Continue|Confirm/ }).last(), 5000);
      expect(await waitFor(() => !raw(AP).includes(OLD), 180_000, 5000), 'R2: old option removed by the sync').toBe(true);
      const now2 = raw(AP);
      if (now2 !== withoutOld(r2)) console.log(`RH2 R2 wireless differs beyond the removed lines:\n${now2}`);
      expect(now2, 'R2: only the old lines removed').toBe(withoutOld(r2));
      expect(await waitFor(() => { const [a, b] = hostapdFt(AP); return a >= n2 && b >= n2; }, 120_000, 3000), 'R2 hostapd: shared FT key holders').toBe(true);
    }
    expect(await waitFor(() => uciChanges(GW) === '' && uciChanges(AP) === '', 60_000), 'nothing staged').toBe(true);

    await openRoute(page, 'mesh');
    let good = false;
    for (const end = Date.now() + 120_000; !good && Date.now() < end; await page.waitForTimeout(5000)) {
      await card(page).getByRole('button', { name: 'Refresh' }).click();
      await expect(card(page)).not.toContainText('Checking', { timeout: 60_000 });
      good = /All good/.test(await card(page).innerText());
    }
    expect(good, 'Mesh card: All good').toBe(true);
    console.log(`RH2 done: R1 hostapd ft0/r0kh ${hostapdFt(GW).join('/')}, R2 ${hostapdFt(AP).join('/')}`);
    done = true;
  } finally {
    if (!done) {
      for (const [ip, s] of [[GW, r1], [AP, r2]] as const) {
        if (raw(ip) !== s) { console.log(`RH2 failed: restoring wireless on ${ip}`); shIn(ip, 'cat > /etc/config/wireless; wifi reload', s); }
      }
    }
  }
});
