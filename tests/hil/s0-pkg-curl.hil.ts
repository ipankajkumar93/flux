// PK-CURL (Gateway R1): Speed & Uptime "Install curl ›" opens Software; Install curl → apk has it; the
// speed test then measures upload too (the router's record has upMbps > 0, the UI shows the router's
// numbers); Remove → back to download-only, /etc/apk/world and /etc/config byte-exact.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';

test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const SPEED = '/tmp/flux-speedtest.jsonl';
const lines = () => (trySh(DUT, `cat ${SPEED} 2>/dev/null; true`) ?? '').split('\n').filter(Boolean);
const state = () => sh(DUT, 'cat /etc/apk/world; ls /etc/config');
let s0 = '';
let speed0: string | null = null;
test.beforeAll(() => {
  s0 = state();
  speed0 = trySh(DUT, `cat ${SPEED}`);
  expect(sh(DUT, 'apk info -e curl; true').trim(), 'curl not installed at the start').toBe('');
});
test.afterAll(() => {
  if (sh(DUT, 'apk info -e curl; true').trim()) { console.log('PK-CURL afterAll: removing curl'); trySh(DUT, 'apk del curl', 90_000); }
  if (speed0 === null) trySh(DUT, `rm -f ${SPEED}`);
  else sh(DUT, `cat > ${SPEED} <<'EOF'\n${speed0.replace(/\n$/, '')}\nEOF`);
});

async function speed(page: Page) {
  const n = lines().length;
  await main(page).getByRole('button', { name: 'Run speed test' }).click();
  const res = page.locator('.toast').filter({ hasText: /Speed test: ↓ [\d.]+ Mbps · ↑ [\d.]+ Mbps/ }).first();
  await expect(res).toBeVisible({ timeout: 240_000 });
  const t = await res.innerText();
  const rec = JSON.parse(lines().at(-1) ?? '{}') as Record<string, unknown>;
  expect(lines().length).toBe(n + 1);
  return { down: Number(/↓ ([\d.]+)/.exec(t)?.[1]), up: Number(/↑ ([\d.]+)/.exec(t)?.[1]), rec };
}

test(`@mutate @pkcurl ${rowId('PK-CURL')} Install curl from Speed & Uptime → upload measured; Remove → download-only, byte-exact`, async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  await openRoute(page, 'speed-uptime');
  await expect(main(page)).toContainText('Download-only mode');
  await main(page).getByRole('button', { name: 'Install curl ›' }).click();
  await expect(page).toHaveURL(/#system-admin\/software$/);
  await main(page).getByRole('button', { name: 'Install curl', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed curl' }).first()).toBeVisible({ timeout: 180_000 });
  expect(sh(DUT, 'apk info -e curl; true').trim()).toBe('curl');

  await openRoute(page, 'speed-uptime');
  await expect(main(page)).not.toContainText('Download-only mode', { timeout: 30_000 });
  const r = await speed(page);
  console.log(`PK-CURL with curl: UI ↓${r.down} ↑${r.up}; router ${JSON.stringify(r.rec).slice(0, 220)}`);
  expect(r.up, 'upload measured with curl').toBeGreaterThan(0.5);
  expect(r.up).toBeCloseTo(Number(r.rec.upMbps), 1);
  expect(r.down).toBeCloseTo(Number(r.rec.downMbps), 1);

  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('curl');
  const row = main(page).locator('tr').filter({ has: page.locator('b', { hasText: /^curl$/ }) }).filter({ has: page.getByRole('button', { name: 'Remove' }) }).first();
  await row.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed curl' }).first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => sh(DUT, 'apk info -e curl; true').trim() === '', 30_000)).toBe(true);
  expect(state(), '/etc/apk/world + /etc/config as before').toBe(s0);
  await openRoute(page, 'speed-uptime');
  await expect(main(page)).toContainText('Download-only mode', { timeout: 30_000 });
});
