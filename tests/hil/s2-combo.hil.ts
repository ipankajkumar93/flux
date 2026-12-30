// COMBO-04: a Wi-Fi change, a change of the access point and a fix of Config Health started in the same moment from three
// tabs | COMBO-07: a change of the main Wi-Fi that nobody keeps, while the access point follows its Gateway.
import { expect, test, type Page, type Response } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { putBoth, takeBoth, type Both } from './lib/both';
import { diffFlat, uciFlat } from './lib/diff';
import { ON_AP, apBssidOf, expectColumn } from './lib/dut';
import { main, manageBand, needMode, openManage, rollbackDialog } from './lib/manage';
import { proofBoth } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, mainWifi, sh, ubus, uciChanges, uciGet, waitFor } from './lib/router';
import { clickIfShown, openBand, openRoute, signIn, toasts, useGatewayPassword } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';

test.beforeAll(expectColumn);
test.skip(ON_AP, 'driven from the Gateway');
const NAME = 'FluxHIL-combo';
let before: Both;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const revOf = (ip: string) => ubus<{ profile_rev: string }>(ip, 'flux.mesh', 'status').profile_rev;

test.beforeEach(() => {
  needMode('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
  before = takeBoth();
});
test.afterEach(() => {
  test.setTimeout(900_000);
  for (const ip of [GW, AP]) cleanupProbe(ip);
  putBoth(before);
  sh(GW, '/etc/init.d/firewall reload >/dev/null 2>&1; /etc/init.d/dnsmasq restart; true');
});

interface Step {
  host: string;
  what: 'timer' | 'end';
}
/** Notes on every router when a countdown starts and when it is confirmed, from the answers the page gets. */
function watchTimers(page: Page, steps: Step[]): void {
  page.on('response', async (r: Response) => {
    if (r.request().method() !== 'POST' || !new URL(r.url()).pathname.endsWith('/ubus')) return;
    type Call = { id: number; params?: [string, string, string, { rollback?: boolean }?] };
    const asked = r.request().postDataJSON() as Call | Call[];
    const got = (await r.json().catch(() => [])) as
      { id: number; result?: [number] } | { id: number; result?: [number] }[];
    const answers = [got].flat();
    for (const c of [asked].flat()) {
      const [, object, method, args] = c.params ?? [];
      const ok = answers.find((a) => a.id === c.id)?.result?.[0] === 0;
      if (object !== 'uci' || !ok) continue;
      const host = new URL(r.url()).hostname;
      if (method === 'apply' && args?.rollback) steps.push({ host, what: 'timer' });
      if (method === 'confirm' || method === 'rollback') steps.push({ host, what: 'end' });
    }
  });
}

test('@mutate @combotabs COMBO-04 three tabs at once', async ({ page }) => {
  test.setTimeout(1_500_000);
  const ping = /^firewall\.([^.]+)\.name='Allow-Ping'/m.exec(sh(GW, 'uci show firewall'))![1]!;
  sh(GW, `uci set firewall.${ping}.enabled=0; uci commit firewall; /etc/init.d/firewall reload >/dev/null 2>&1; true`);
  const wifi = mainWifi(GW, 'radio0');
  const old = uciGet(GW, `${wifi}.ssid`);
  const key = uciGet(GW, `${wifi}.key`);
  const start = uciFlat(AP, ['wireless']);

  const steps: Step[] = [];
  const [wifiTab, apTab, healthTab] = [page, await page.context().newPage(), await page.context().newPage()];
  const tabs = [wifiTab, apTab, healthTab];
  for (const t of tabs) {
    watchTimers(t, steps);
    await signIn(t, GW);
    await signInToAp(t);
  }
  await openBand(wifiTab, '2.4 GHz');
  await main(wifiTab).getByRole('textbox', { name: 'Network name (SSID)' }).fill(NAME);
  await openManage(apTab, 'wi-fi');
  await manageBand(apTab, '2.4 GHz');
  await main(apTab)
    .locator('details.adv')
    .evaluateAll((ds) => ds.forEach((d) => ((d as HTMLDetailsElement).open = true)));
  const power = main(apTab).locator('#ap-wifi-tx');
  const now = await power.inputValue();
  const values = await power.locator('option').evaluateAll((l) => l.map((o) => (o as HTMLOptionElement).value));
  const other = values.filter((v) => /^\d+$/.test(v) && v !== now).at(-1);
  expect(other, 'another transmit power').toBeTruthy();
  await power.selectOption(other!);
  await openRoute(healthTab, 'config-health');
  await expect(main(healthTab)).toContainText('Stock WAN rule "Allow-Ping" is disabled', { timeout: 120_000 });
  await main(healthTab).getByRole('button', { name: 'Fix All' }).click();
  const plan = healthTab.getByRole('dialog', { name: /^Apply \d+ fix/ });
  await expect(plan).toBeVisible();

  const said: string[][] = [[], [], []];
  await Promise.all([
    main(wifiTab).getByRole('button', { name: 'Apply', exact: true }).click(),
    main(apTab).getByRole('button', { name: 'Apply', exact: true }).click(),
    plan.getByRole('button', { name: 'Apply fixes' }).click()
  ]);
  // Every window that asks to go on or to keep is answered as a person would, until all is quiet for 20 s.
  let quiet = Date.now();
  for (const end = Date.now() + 420_000; Date.now() < end && Date.now() - quiet < 20_000;) {
    for (const [i, t] of tabs.entries()) {
      for (const line of await toasts(t)) if (!said[i]!.includes(line)) said[i]!.push(line);
      const go = t.getByRole('button', { name: 'Apply with rollback timer' });
      const keep = rollbackDialog(t).getByRole('button', { name: /^Keep/ });
      if (await rollbackDialog(t).isVisible()) quiet = Date.now();
      const next = (await go.isVisible()) ? go : (await keep.isVisible()) && (await keep.isEnabled()) ? keep : null;
      if (next) {
        await next.click();
        quiet = Date.now();
      }
    }
    if (uciChanges(GW) || uciChanges(AP)) quiet = Date.now();
    await pause(500);
  }
  await pause(5000);
  for (const ip of [GW, AP]) expect(uciChanges(ip), `nothing staged on ${ip}`).toBe('');
  console.log(`COMBO-04 the tabs said ${JSON.stringify(said)}; timers ${JSON.stringify(steps)}`);
  const done = [
    uciGet(GW, `${wifi}.ssid`) === NAME,
    uciGet(AP, 'wireless.radio0.txpower') === other,
    /^(1|)$/.test(uciGet(GW, `firewall.${ping}.enabled`))
  ];
  const refused =
    /another|other (tab|change|session)|busy|wait|pending|in progress|try again|not (saved|applied|changed)|undone|reverted/i;
  for (const [i, what] of ['Wi-Fi change', 'access point change', 'fix'].entries())
    expect(
      done[i] || said[i]!.some((t) => refused.test(t)),
      `${what}: done, or refused with a reason: ${said[i]!.join(' | ')}`
    ).toBe(true);
  expect(done.some(Boolean), 'at least one of them went through').toBe(true);
  proofBoth(
    'COMBO-04',
    'Wi-Fi change, access point change and Config Health fix from three tabs run one after the other or are refused with a reason'
  );

  // Whatever went through, the access point ends with the networks of its Gateway and nothing else changed.
  expect(await waitFor(() => revOf(AP) === revOf(GW), 240_000, 5000), 'in sync').toBe(true);
  const d = diffFlat(start, uciFlat(AP, ['wireless']));
  const touched = [...d.added, ...d.removed, ...d.changed].map((l) => l.split(/[=:]/)[0]!.trim());
  expect(
    touched.filter((n) => !/^wireless\.(radio0\.txpower|[^.]+\.ssid)$/.test(n)),
    'other options of the access point'
  ).toEqual([]);
  const mine = mainWifi(AP, 'radio0');
  expect([uciGet(AP, `${mine}.ssid`), uciGet(AP, `${mine}.key`) === key]).toEqual([done[0] ? NAME : old, true]);
  proofBoth('COMBO-04', 'the access point has one complete set of settings, never a mix');

  expect(steps.filter((s) => s.what === 'timer').length, 'countdowns seen').toBeGreaterThan(0);
  for (const host of [GW, AP]) {
    let open = 0;
    for (const s of steps.filter((x) => x.host === host)) {
      open = s.what === 'timer' ? open + 1 : 0;
      expect(open, `countdowns at once on ${host}`).toBeLessThanOrEqual(1);
    }
  }
  proofBoth('COMBO-04', 'one rollback timer at a time on each router');
});

test('@mutate @combosync COMBO-07 the Gateway goes back while its access point follows', async ({ page }) => {
  test.setTimeout(1_200_000);
  const wifi = mainWifi(GW, 'radio0');
  const old = uciGet(GW, `${wifi}.ssid`);
  const key = uciGet(GW, `${wifi}.key`);
  const rev = revOf(GW);
  expect(revOf(AP), 'in sync before').toBe(rev);
  await signIn(page, GW);
  await signInToAp(page);
  // A second page is what lets the access point follow while the first one still counts.
  const second = await page.context().newPage();
  await signIn(second, GW);
  await openRoute(second, 'beacons');
  const row = second.locator('.main tr').filter({ hasText: AP });
  await row.getByRole('button', { name: 'Manage' }).click();
  await useGatewayPassword(second, 10_000);
  await openRoute(second, 'beacons');

  await openBand(page, '2.4 GHz');
  await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).fill(NAME);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 8000);
  await expect(rollbackDialog(page)).toBeVisible({ timeout: 60_000 });
  expect(uciGet(GW, `${wifi}.ssid`), 'active while it counts').toBe(NAME);
  const seen = new Set<string>();
  const names = (): void =>
    void sh(
      AP,
      "uci show wireless | sed -n \"s/.*\\.ssid='\\(.*\\)'$/\\1/p\"; iw dev | sed -n 's/^[[:space:]]*ssid //p'"
    )
      .split('\n')
      .forEach((n) => seen.add(n));
  // Whoever looks at the list may send the settings along: nobody presses Keep.
  const sync = row.getByRole('button', { name: 'Sync now' });
  let pressed = false;
  const back = () => changedConfigs(before[GW]!, configSnapshot(GW)).length === 0;
  for (const end = Date.now() + 240_000; Date.now() < end && !back();) {
    names();
    if (!pressed && (await sync.isVisible())) {
      await sync.click();
      pressed = true;
    }
    await pause(1500);
  }
  expect(back(), 'the Gateway went back by itself').toBe(true);
  expect(uciChanges(GW)).toBe('');
  expect(await waitFor(() => apBssidOf(GW, old) !== '' && apBssidOf(GW, NAME) === '', 60_000), 'on the air').toBe(true);
  proofBoth('COMBO-07', 'not kept: the Gateway has its old network again');

  for (const end = Date.now() + 90_000; Date.now() < end;) {
    names();
    await pause(3000);
  }
  console.log(`COMBO-07 "Sync now" was ${pressed ? 'pressed during the countdown' : 'not offered'}`);
  expect([...seen], 'names the access point had at any time').not.toContain(NAME);
  expect(changedConfigs(before[AP]!, configSnapshot(AP)), 'the access point').toEqual([]);
  expect(revOf(AP)).toBe(revOf(GW));
  expect(revOf(GW)).toBe(rev);
  proofBoth('COMBO-07', 'the access point has the same old network, in sync, never the dropped name');

  for (const [at, from] of [
    [GW, AP],
    [AP, GW]
  ] as const) {
    const p = probeWifi(from, 'phy0', old, key, 'psk', true, apBssidOf(at, old), '02:48:49:4c:07:01');
    expect(p.joined, `joins ${at}`).toBe(true);
    expect(p.lease, `address at ${at}`).toMatch(/^192\.168\.1\./);
  }
  proofBoth('COMBO-07', 'a client joins both routers with the old password');
});
