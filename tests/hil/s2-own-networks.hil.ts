// Every Wi-Fi page lists only its own networks (WIFI-24, WIFI-25; user 2026-12-30). Guest and IoT networks of the Gateway on
// its Main Wi-Fi page and at its Adopted AP; a guest network of a Monitored AP under Beacons > Manage > Wi-Fi.
import { test, expect, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { ON_AP } from './lib/dut';
import { main, manageBand, needMode, openManage, putLab, takeLab, type Lab } from './lib/manage';
import { KINDS, makeNet, onAirAt, type Kind, type OwnNet } from './lib/ownNet';
import { proofBoth } from './lib/proof';
import { AP, GW, sh, uciGet, waitFor } from './lib/router';
import { keepChanges, openBand, openRoute, pickTab, signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let lab: Lab | undefined;
test.afterEach(() => {
  test.setTimeout(900_000);
  if (lab) putLab(lab);
  lab = undefined;
});

const BANDS = ['2.4 GHz', '5 GHz'] as const;
const tabs = (page: Page) => main(page).getByRole('tablist', { name: 'Wi-Fi networks (SSIDs)' }).getByRole('tab');
/** Names of the main networks in the settings, router links left out. */
const mainNames = (ip: string): string[] => [
  ...new Set(
    sh(
      ip,
      `for s in $(uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p"); do case $s in flux_bh_*) continue;; esac; [ "$(uci -q get wireless.$s.network)" = lan ] && uci -q get wireless.$s.ssid; done; true`
    )
      .split('\n')
      .filter(Boolean)
  )
];
/** Main Wi-Fi: Unified Wi-Fi, separate per band, and every band, without these names. */
async function mainPageWithout(page: Page, ip: string, hidden: string[]): Promise<void> {
  await openRoute(page, 'main-wi-fi');
  const names = mainNames(ip);
  expect(names.length).toBeGreaterThan(0);
  await expect(main(page)).toContainText(names[0]!, { timeout: 30_000 });
  for (const n of hidden) await expect(main(page)).not.toContainText(n);
  for (const band of BANDS) {
    await openBand(page, band);
    await expect(tabs(page).first()).toBeVisible({ timeout: 30_000 });
    const shown = (await tabs(page).allInnerTexts()).map((t) => t.trim());
    for (const t of shown) expect(names, `${band}: ${t} is a main network`).toContain(t);
    for (const n of hidden) expect(shown).not.toContain(n);
  }
}

test('@mutate @netsap WIFI-24 Main, Guest and IoT pages list only their own networks, on both routers', async ({
  page,
  browser
}) => {
  test.setTimeout(1_200_000);
  needMode('adopt');
  lab = takeLab();
  await signIn(page, GW);
  await signInToAp(page); // or the new networks never get there
  const nets = {} as Record<Kind, OwnNet>;
  for (const kind of ['guest', 'iot'] as Kind[]) nets[kind] = await makeNet(page, kind);
  const names = [nets.guest.ssid, nets.iot.ssid];

  await mainPageWithout(page, GW, names);
  proofBoth(
    'WIFI-24',
    'Gateway: a guest and an IoT network are not in Unified Wi-Fi, not per band and not in the tabs of a band'
  );
  for (const kind of ['guest', 'iot'] as Kind[]) {
    await openRoute(page, KINDS[kind].route);
    await expect(main(page).getByRole('textbox', { name: 'Network name (SSID)' }).first()).toHaveValue(nets[kind].ssid);
  }
  proofBoth('WIFI-24', 'Gateway: each of them is on its own page');

  // A save on Main Wi-Fi keeps the networks that the page does not show.
  const others = () =>
    sh(
      GW,
      `for s in $(uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='\\(guest\\|iot\\)'$/\\1/p"); do uci show wireless.$s; done | sort`
    );
  const before = others();
  expect(before).not.toBe('');
  await openBand(page, '2.4 GHz');
  const adv = main(page).locator('details', { hasText: 'Advanced radio & access settings' }).first();
  if (!(await adv.evaluate((d) => (d as HTMLDetailsElement).open))) await adv.locator('summary').click();
  const iso = main(page).getByRole('checkbox', { name: 'Client isolation' });
  await iso.setChecked(!(await iso.isChecked()), { force: true });
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await keepChanges(page, 180_000);
  expect(others(), 'guest and IoT networks as before').toBe(before);
  for (const kind of ['guest', 'iot'] as Kind[]) expect(await onAirAt(GW, nets[kind])).not.toBe('');
  proofBoth('WIFI-24', 'a change saved on Main Wi-Fi leaves the guest and IoT networks as they are');

  const ap = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  try {
    for (const kind of ['guest', 'iot'] as Kind[])
      expect(await onAirAt(AP, nets[kind]), `${kind} at the access point`).not.toBe('');
    await signIn(ap, AP);
    await mainPageWithout(ap, AP, names);
    proofBoth('WIFI-24', 'access point: Main Wi-Fi lists only the main networks');
    for (const kind of ['guest', 'iot'] as Kind[]) {
      await openRoute(ap, KINDS[kind].route);
      await expect(main(ap)).toContainText('Managed by Gateway');
      const card = main(ap).locator('.gw-nets');
      await expect(card).toContainText(nets[kind].ssid, { timeout: 30_000 });
      await expect(card).not.toContainText(nets[kind === 'guest' ? 'iot' : 'guest'].ssid);
      for (const [i, band] of BANDS.entries())
        if (uciGet(AP, `wireless.flux_net_${kind}_radio${i}.ssid`)) await expect(card).toContainText(band);
      await expect(async () => {
        await card.getByRole('button', { name: 'Refresh' }).click();
        await expect(card).toContainText('On the air', { timeout: 5000 });
      }).toPass({ timeout: 90_000 });
      await expect(main(ap).locator('input, select, textarea'), 'nothing to change').toHaveCount(0);
      await expect(card, 'no password on the page').not.toContainText(nets[kind].key);
    }
    proofBoth(
      'WIFI-24',
      'access point: the Guest and IoT pages show their network read-only with bands and state under Managed by Gateway'
    );
  } finally {
    await ap.context().close();
  }
});

test('@mutate @netsmon WIFI-25 Beacons: the Main Wi-Fi tab of a Monitored AP without its guest network', async ({
  page,
  browser
}) => {
  test.setTimeout(900_000);
  needMode('monitor');
  lab = takeLab();
  const ap = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  try {
    await signIn(ap, AP);
    const net = await makeNet(ap, 'guest', AP);
    await openManage(page, 'wi-fi');
    for (const band of BANDS) {
      await manageBand(page, band);
      const shown = (await tabs(page).allInnerTexts()).map((t) => t.trim());
      expect(shown.length).toBeGreaterThan(0);
      expect(shown).not.toContain(net.ssid);
    }
    proofBoth('WIFI-25', 'the band tabs list only the main networks of the access point');
    await pickTab(page, 'Guest Wi-Fi')
      .or(main(page).getByRole('button', { name: /^Guest Wi-Fi/ }))
      .first()
      .click();
    const field = main(page).getByRole('textbox', { name: 'Network name (SSID)' }).first();
    expect(await waitFor(async () => (await field.inputValue().catch(() => '')) === net.ssid, 60_000)).toBe(true);
    proofBoth('WIFI-25', 'its guest network is under Guest Wi-Fi');
    await mainPageWithout(ap, AP, [net.ssid]);
    proofBoth('WIFI-25', 'the same on its own Main Wi-Fi page');
  } finally {
    await ap.context().close();
  }
});
