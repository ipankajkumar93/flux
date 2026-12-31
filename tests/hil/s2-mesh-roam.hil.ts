// U-MESH-ROAM HIL: the roaming tuning set on the Gateway's Mesh page reaches R1's UCI and running usteer
// (`ubus call usteer get_config`), and is synced to the Adopted AP R2 (UCI + running usteer). Each parent toggle
// gates its knob; Custom is validated. Both routers end byte-exact (usteer, wireless, flux).
// Needs R1 = Gateway, R2 = Adopted AP. Run: npm run hil -- --project=desktop --grep @mroam
import { test, expect, type Page } from '@playwright/test';
import { AP, GW, sh, shIn, uciChanges, uciGet, waitFor } from './lib/router';
import { proofBoth } from './lib/proof';
import { clickIfShown, keepChanges, openRoute, signIn, toasts, useGatewayPassword } from './lib/ui';

const main = (page: Page) => page.locator('.main');
/** Before an action: the previous step's toasts are gone and the control is free (no save running). */
async function ready(page: Page, ctl: import('@playwright/test').Locator) {
  await expect(page.locator('.toast'), 'previous toasts gone').toHaveCount(0, { timeout: 60_000 });
  await expect(ctl).toBeEnabled({ timeout: 60_000 });
}
const FILES = ['usteer', 'wireless', 'flux'];
/** Exact file text: a trailing '.' keeps the final newlines that sh() would trim. */
const raw = (ip: string, f: string) => sh(ip, `cat /etc/config/${f}; echo .`).slice(0, -1);
const snap = (ip: string) => Object.fromEntries(FILES.map((f) => [f, raw(ip, f)]));
type Cfg = Record<string, unknown>;
// usteer restarts on each save/sync (its ubus object is briefly gone): read {} then and retry.
const running = (ip: string): Cfg => JSON.parse(sh(ip, 'ubus call usteer get_config 2>/dev/null || echo {}')) as Cfg;
const usteerOpt = (ip: string, opt: string) => uciGet(ip, `usteer.@usteer[0].${opt}`);

/** After a change on R1: wait for the save (Keep if Flux asks), then R1 UCI + running usteer, then R2 synced. */
/**
 * In a fresh browser tab R2 is not yet confirmed (S-10: only an AP the admin confirmed may receive the Gateway
 * password), so the first change leaves it Out of sync: sync it once from Beacons with "Use my Gateway password",
 * exactly as the user would (same steps as S2-R2). After that R2 follows every change by itself.
 */
async function trustAndSyncR2(page: Page) {
  await openRoute(page, 'beacons');
  const row = page.locator('.main tr').filter({ hasText: AP });
  await expect(row).toContainText('Out of sync', { timeout: 60_000 });
  await row.getByRole('button', { name: 'Sync now' }).click();
  expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
  // The sign-in goes on with the sync by itself; the button is only there when it did not.
  await clickIfShown(main(page).getByRole('button', { name: 'Sync Wi-Fi' }), 8000);
  await clickIfShown(
    page
      .getByRole('dialog')
      .getByRole('button', { name: /Sync|Continue|Confirm/ })
      .last(),
    5000
  );
  console.log('MR1 R2 confirmed in this tab and synced from Beacons (first change only)');
}

async function expectBoth(page: Page, what: string, opt: string, want: string, firstSync = false, uciWant = want) {
  // From the click on: press Keep if Flux asks, and collect every toast until the Adopted-AP sync reports.
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  const seen = new Set<string>();
  let synced = false;
  for (const end = Date.now() + 150_000; !synced && Date.now() < end; await page.waitForTimeout(500)) {
    if (await dlg.isVisible().catch(() => false)) {
      seen.add('[Keep dialog]');
      await keepChanges(page, 120_000);
    }
    for (const t of await toasts(page)) seen.add(t.replace(/\s+/g, ' '));
    synced = [...seen].some((t) => /synced to|Out of sync/i.test(t));
  }
  console.log(`MR1 ${what}: ${[...seen].join(' | ') || 'no toast'}${synced ? '' : ' (NO SYNC TOAST)'}`);
  if (!firstSync)
    expect(
      [...seen].some((t) => /synced to 1 Adopted AP/.test(t)),
      `${what}: the save synced R2 by itself`
    ).toBe(true);
  expect(
    await waitFor(() => usteerOpt(GW, opt) === uciWant, 60_000),
    `${what}: R1 uci ${opt}='${uciWant}' (got ${usteerOpt(GW, opt)})`
  ).toBe(true);
  expect(await waitFor(() => String(running(GW)[opt]) === want, 60_000), `${what}: R1 running usteer ${opt}`).toBe(
    true
  );
  expect(uciChanges(GW), 'R1: nothing left staged').toBe('');
  if (firstSync) await trustAndSyncR2(page);
  expect(
    await waitFor(() => usteerOpt(AP, opt) === uciWant, 120_000, 5000),
    `${what}: R2 synced uci ${opt}='${uciWant}' (got ${usteerOpt(AP, opt)})`
  ).toBe(true);
  expect(await waitFor(() => String(running(AP)[opt]) === want, 60_000), `${what}: R2 running usteer ${opt}`).toBe(
    true
  );
  console.log(`MR1 ${what}: ${opt}=${want} on R1 + R2 (uci and running usteer)`);
}

test('@mutate @mroam MR1 Mesh roaming tuning: presets + Custom reach R1 usteer and sync to the Adopted AP; parents gate; byte-exact after', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  expect(uciGet(GW, 'flux.mesh.role'), 'R1 is the Gateway').toBe('controller');
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is in the mesh').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode'), 'R2 is an Adopted AP').toBe('adopt');
  expect(uciChanges(GW) + uciChanges(AP)).toBe('');
  const gw0 = snap(GW);
  const ap0 = snap(AP);
  const aggr0 = String(running(GW).aggressiveness);
  console.log(
    `MR1 before: R1 running aggressiveness ${aggr0}, signal_diff ${running(GW).signal_diff_threshold}, band_steering_min_snr ${running(GW).band_steering_min_snr}`
  );

  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning')
      console.log(`MR1 console ${m.type()}: ${m.text().slice(0, 200)}`);
  });
  try {
    await signIn(page, GW);
    await openRoute(page, 'mesh-wi-fi');
    const knob = (k: string) => main(page).locator(`.mx-knob[data-knob="${k}"]`);
    await expect(knob('diff')).toBeVisible({ timeout: 30_000 });
    // The page shows the running firmness (unset = usteer's own default 3, "Firm").
    await expect(
      knob('aggr').locator(`button.mx-knob-opt[data-val="${aggr0}"]`),
      'shown firmness = running'
    ).toHaveAttribute('aria-pressed', 'true');

    // 1. Seamless roaming: move to a router stronger by 12 dB (preset).
    await expect(main(page).locator('input.mx-roam')).toBeChecked();
    await ready(page, knob('diff').locator('button[data-val="12"]'));
    await knob('diff').locator('button[data-val="12"]').click();
    await expectBoth(page, 'diff preset 12 dB', 'signal_diff_threshold', '12', true);
    await openRoute(page, 'mesh-wi-fi');
    await expect(knob('diff').locator('button[data-val="12"]'), 'the page reads 12 dB back').toHaveAttribute(
      'aria-pressed',
      'true',
      { timeout: 30_000 }
    );

    // 2. Band Steering level: Custom -62 dBm (invalid first: refused, nothing written).
    await expect(main(page).locator('input.mx-bandsteer')).toBeChecked();
    const before = sh(GW, 'md5sum /etc/config/usteer');
    await ready(page, knob('band').locator('button.mx-knob-custom'));
    await knob('band').locator('button.mx-knob-custom').click();
    const num = knob('band').locator('input.mx-knob-num');
    await num.fill('-20');
    await knob('band').locator('button.mx-knob-set').click();
    await expect(knob('band').locator('.mx-knob-err')).toHaveText('Enter a whole number from -85 to -40 dBm.');
    await page.waitForTimeout(3000);
    expect(sh(GW, 'md5sum /etc/config/usteer'), 'invalid Custom writes nothing').toBe(before);
    proofBoth('MR1', 'an invalid value is refused, nothing written');
    await num.fill('-62');
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 60_000 });
    await num.press('Enter');
    await expectBoth(page, 'band Custom -62 dBm', 'band_steering_min_snr', '-62');
    await expect(knob('band').locator('button.mx-knob-custom')).toHaveText('Custom: -62 dBm');

    // 3. Roaming assistant -80 dBm (preset) -> the limits from which devices are asked to move; nobody is thrown out.
    await expect(main(page).locator('input.mx-roamassist-toggle')).toBeChecked();
    await ready(page, knob('assist').locator('button[data-val="-80"]'));
    await knob('assist').locator('button[data-val="-80"]').click();
    await expectBoth(page, 'assist -80 dBm', 'roam_trigger_snr', '-75');
    expect([String(running(GW).min_snr), String(running(GW).roam_scan_snr)]).toEqual(['0', '-70']);

    // 4. How firmly: Ask only (1).
    await ready(page, knob('aggr').locator('button[data-val="1"]'));
    await knob('aggr').locator('button[data-val="1"]').click();
    await expectBoth(page, 'firmness Ask only', 'aggressiveness', '1');
    proofBoth('MR1', 'presets and custom values run on both routers');

    // 5. Band Steering off: usteer band steering really off (interval 0) on both; its level is greyed out.
    await ready(page, main(page).locator('input.mx-bandsteer'));
    await main(page).locator('input.mx-bandsteer').click({ force: true });
    await expectBoth(page, 'Band Steering off', 'band_steering_interval', '0');
    await expect(knob('band').locator('button[data-val="-65"]')).toBeDisabled();
    expect(usteerOpt(GW, 'band_steering_min_snr'), 'the -62 level is kept for next time').toBe('-62');

    // 6. Band Steering on again: 30 s check back.
    await ready(page, main(page).locator('input.mx-bandsteer'));
    await main(page).locator('input.mx-bandsteer').click({ force: true });
    // usteer's own default (30 s) runs; the option is removed, never written at its default.
    await expectBoth(page, 'Band Steering on', 'band_steering_interval', '30000', false, '');

    // 7. Seamless roaming off: no signal-based move (0) on both; its margin is greyed out. 8. On: the 12 dB margin back.
    await ready(page, main(page).locator('input.mx-roam'));
    await main(page).locator('input.mx-roam').click({ force: true });
    await expectBoth(page, 'Seamless roaming off', 'signal_diff_threshold', '0');
    await expect(knob('diff').locator('button[data-val="12"]')).toBeDisabled();
    proofBoth('MR1', 'a switch that is off locks its setting');
    await ready(page, main(page).locator('input.mx-roam'));
    await main(page).locator('input.mx-roam').click({ force: true });
    await expectBoth(page, 'Seamless roaming on', 'signal_diff_threshold', '12');
    proofBoth('MR1', 'off and on again: the value from before is back');
  } finally {
    // Restore both routers byte-exact (files + running services).
    for (const [ip, s0] of [
      [GW, gw0],
      [AP, ap0]
    ] as const) {
      const now = snap(ip);
      for (const f of FILES) if (now[f] !== s0[f]) shIn(ip, `cat > /etc/config/${f}`, s0[f]!);
      sh(ip, '/etc/init.d/usteer restart >/dev/null 2>&1; true');
      if (now.wireless !== s0.wireless)
        sh(ip, 'wifi reload; ucode /usr/libexec/flux/ap-revive.uc watch; true', 120_000);
    }
  }
  for (const [ip, s0, name] of [
    [GW, gw0, 'R1'],
    [AP, ap0, 'R2']
  ] as const) {
    const now = snap(ip);
    for (const f of FILES) expect(now[f], `${name} ${f} byte-exact`).toBe(s0[f]);
    expect(
      await waitFor(() => String(running(ip).aggressiveness) === aggr0, 30_000),
      `${name} running usteer back`
    ).toBe(true);
    expect(uciChanges(ip)).toBe('');
  }
  proofBoth('MR1', 'settings as before at the end');
});
