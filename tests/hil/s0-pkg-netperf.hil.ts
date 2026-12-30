// PK-NETPERF (Gateway R1): Speed & Uptime without speedtest-netperf → Engine has no netperf choice →
// Software Install → the choice appears (router reports the tool) → a netperf run either records a
// netperf result on the router (backend "netperf" in its speed log, same numbers as Flux shows) or, if
// the public bufferbloat.net servers are down, Flux says so honestly and nothing fake is recorded →
// Software Remove → world back, the choice is gone. The speed log is restored afterwards.
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const SPEED = '/tmp/flux-speedtest.jsonl';
const world = () => sh(GW, 'cat /etc/apk/world');
const lastLine = () => (trySh(GW, `tail -n 1 ${SPEED} 2>/dev/null`) ?? '').trim();
let world0 = '';
let speed0: string | null = null;

test.beforeAll(() => {
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  speed0 = trySh(GW, `cat ${SPEED}`);
  expect(sh(GW, 'apk info -e speedtest-netperf; true').trim(), 'starts without speedtest-netperf').toBe('');
});
test.afterAll(() => {
  if (sh(GW, 'apk info -e speedtest-netperf; true').trim()) {
    console.log('PK-NETPERF afterAll: removing speedtest-netperf');
    trySh(GW, 'apk del speedtest-netperf', 120_000);
  }
  if (speed0 === null) trySh(GW, `rm -f ${SPEED}`);
  else sh(GW, `cat > ${SPEED} <<'EOF'\n${speed0.replace(/\n$/, '')}\nEOF`);
});

const engineOptions = async (page: Page) =>
  main(page)
    .locator('.sp-ctl')
    .filter({ hasText: 'Engine' })
    .locator('option')
    .evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));

test('@mutate @pknetperf PK-NETPERF speedtest-netperf: install, engine offered, a real netperf run (or an honest failure), uninstall', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await signIn(page, GW);
  await openRoute(page, 'speed-uptime');
  await expect(main(page).locator('.sp-ctl').filter({ hasText: 'Engine' })).toBeVisible({ timeout: 30_000 });
  expect(await engineOptions(page), 'no netperf engine before install').not.toContain('netperf');

  await openRoute(page, 'software');
  await main(page).getByRole('button', { name: 'Install speedtest-netperf', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed speedtest-netperf' }).first()).toBeVisible({
    timeout: 300_000
  });
  console.log(
    `PK-NETPERF files: ${sh(GW, 'apk info -L speedtest-netperf | grep bin/').replace(/\n/g, ' ')}; deps added: ${sh(GW, 'apk info -R speedtest-netperf 2>/dev/null | tail -n +2').replace(/\n/g, ' ')}`
  );

  await openRoute(page, 'speed-uptime');
  await expect.poll(() => engineOptions(page), { timeout: 30_000 }).toContain('netperf');
  proof('PK-NETPERF', 'installed from Software: the engine is offered');
  const engine = main(page).locator('.sp-ctl').filter({ hasText: 'Engine' }).locator('select');
  const engine0 = await engine.inputValue();
  await engine.selectOption('netperf');
  const before = lastLine();
  await main(page).getByRole('button', { name: 'Run speed test' }).click();
  const ok = page
    .locator('.toast')
    .filter({ hasText: /Speed test: ↓ [\d.]+ Mbps/ })
    .first();
  const fail = page
    .locator('.toast')
    .filter({ hasText: /speedtest-netperf could not complete|could not|failed/i })
    .first();
  await expect(ok.or(fail)).toBeVisible({ timeout: 600_000 });
  const after = lastLine();
  if (await ok.isVisible()) {
    const shown = Number(/↓ ([\d.]+)/.exec(await ok.innerText())?.[1]);
    console.log(`PK-NETPERF result: Flux ↓ ${shown} Mbps; router record: ${after}`);
    expect(after, 'a new record').not.toBe(before);
    const rec = JSON.parse(after) as { backend?: string; downMbps?: number; server?: string };
    expect(rec.backend, 'recorded as a netperf run').toBe('netperf');
    expect(Math.abs((rec.downMbps ?? -1) - shown), "Flux shows the router's number").toBeLessThan(0.15);
    proof('PK-NETPERF', "a test with it ends with a result in the router's log and on the page");
  } else {
    console.log(
      `PK-NETPERF honest failure: "${await fail.innerText()}"; servers: ${trySh(GW, 'for h in netperf.bufferbloat.net netperf-east.bufferbloat.net netperf-west.bufferbloat.net netperf-eu.bufferbloat.net; do printf "%s " $h; nslookup $h 2>/dev/null | grep -c Address; done', 30_000)}`
    );
    expect(after, 'no fake record written').toBe(before);
  }

  await engine.selectOption(engine0); // the Engine is a monitoring setting: leave nothing unsaved
  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('speedtest-netperf');
  const row = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^speedtest-netperf$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await row.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed speedtest-netperf' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  await openRoute(page, 'speed-uptime');
  await expect.poll(() => engineOptions(page), { timeout: 30_000 }).not.toContain('netperf');
  proof('PK-NETPERF', 'removed: the engine is gone, package list as before');
});
