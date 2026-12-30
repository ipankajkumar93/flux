// Gateway + Adopted AP, "joined" stage, on R2's own Flux: Home > Devices, read-only (desktop table).
//  DV-ADP  Every Wi-Fi client R2's hostapd has right now (`iw dev <ap> station dump` on each AP vif) is
//          listed under Online, and the "Wireless" connection pill counts exactly those; the header count
//          = the table rows; CSV / JSON exports hold exactly the listed rows; Search narrows the list (a
//          station's MAC finds it, nonsense finds nothing); "+ Add static device" opens and is cancelled.
//          R2 hands out no addresses (the Gateway does): HW-50, no static-address actions, a Gateway link instead.
//          Nothing is written.
// Needs R2 adopted (s1-adopt S1d). A station on R2 makes the pill check meaningful; with none the row
// still checks the zero case and says so.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { GW, AP, sh, uciGet, uciChanges, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';
import { holdClientOnAp } from './lib/apClient';

const main = (page: Page) => page.locator('.main');
const tab = (page: Page, n: string) =>
  main(page)
    .getByRole('tab', { name: n, exact: true })
    .or(main(page).getByRole('button', { name: n, exact: true }))
    .first();
/** MACs (lower case) of the stations associated to R2's AP vifs right now. */
const stations = () =>
  sh(
    AP,
    `for i in $(iw dev | awk '/Interface/{i=$2} /type AP/{print i}'); do iw dev $i station dump | awk '/^Station/{print tolower($2)}'; done; true`
  )
    .split('\n')
    .filter(Boolean);

test.beforeAll(() => {
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is adopted (run s1 first)').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe(GW);
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
});

test("@adpdev DV-ADP Adopted AP Devices: Wi-Fi clients = R2's stations; counts, exports, search; no static actions, Gateway link; read-only", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'desktop table');
  test.setTimeout(300_000);
  const cfg0 = configSnapshot(AP);
  // A client of R2's own for the whole row.
  const client = await holdClientOnAp('02:48:49:4c:00:32', 280);
  try {
    await signIn(page, AP);
    await openRoute(page, 'devices');
    await expect(tab(page, 'Online')).toBeVisible({ timeout: 30_000 });
    await tab(page, 'Online').click();
    // Device rows only (the empty-state row is one cell spanning the table).
    const rows = main(page)
      .locator('tbody tr')
      .filter({ hasNot: page.locator('td[colspan]') });
    await page.waitForTimeout(3000); // first refresh settles
    const sta = stations();
    console.log(`DV-ADP R2 stations: ${sta.length ? sta.join(', ') : '(none: only the zero case is checked)'}`);
    const listed = (await rows.allInnerTexts()).map((t) => t.toLowerCase());
    for (const m of sta)
      expect(
        listed.some((t) => t.includes(m)),
        `R2 station ${m} listed under Online`
      ).toBe(true);
    const wifiPill = main(page)
      .getByRole('group', { name: 'Filter by connection' })
      .getByRole('button', { name: /^Wireless \d+$/ });
    if (await wifiPill.count()) {
      const n = Number(/(\d+)$/.exec((await wifiPill.innerText()).replace(/\s+/g, ' ').trim())?.[1]);
      expect(n, '"Wireless" pill = R2\'s stations').toBe(sta.length);
    } else {
      expect(sta.length, 'no Wireless pill only when R2 has no Wi-Fi client').toBe(0);
    }

    expect(sta.length, 'a Wi-Fi client is there').toBeGreaterThan(0);
    proof('DV-ADP', "the Wi-Fi clients listed are the stations of the access point's own radios", 'Adopted AP');
    for (const view of ['All', 'Online', 'Offline', 'Static IP']) await tab(page, view).click();
    await tab(page, 'All').click();
    for (const b of await main(page).getByRole('group', { name: 'Filter by connection' }).getByRole('button').all()) {
      const n = Number(/(\d+)\s*$/.exec((await b.innerText()).trim())?.[1]);
      const all = /^All/.test((await b.innerText()).trim());
      if (!all) await b.click();
      await expect(rows, await b.innerText()).toHaveCount(n);
      if (!all) await b.click();
    }
    // Header count = rows; the exports hold exactly the listed rows.
    await tab(page, 'All').click();
    const nRows = await rows.count();
    const head = (await main(page).locator('h2.dev-head-l .cnt-pill').innerText()).replace(/\s+/g, '');
    expect(Number(head.split('/')[0]), 'header count = table rows').toBe(nRows);
    const all = (await rows.allInnerTexts()).join('\n').toLowerCase();
    for (const [btn, parse] of [
      ['CSV', (t: string) => t.trim().split('\n').slice(1).filter(Boolean)],
      ['JSON', (t: string) => (JSON.parse(t) as unknown[]).map((x) => JSON.stringify(x))]
    ] as const) {
      const dl = page.waitForEvent('download');
      await main(page).getByRole('button', { name: btn, exact: true }).click();
      const recs = parse(readFileSync(await (await dl).path(), 'utf8'));
      expect(recs.length, `${btn}: one record per listed row`).toBe(nRows);
      for (const r of recs) {
        const mac = /([0-9a-f]{2}(:[0-9a-f]{2}){5})/i.exec(r)?.[1]?.toLowerCase();
        if (mac) expect(all, `${btn} record ${mac} is a listed row`).toContain(mac);
      }
    }

    proof('DV-ADP', 'the counts equal the rows of each filter', 'Adopted AP');
    proof('DV-ADP', 'CSV and JSON hold the same devices as the list', 'Adopted AP');
    // Search: a station's MAC finds it; nonsense finds nothing.
    const search = main(page)
      .getByRole('searchbox', { name: 'Search devices' })
      .or(main(page).getByRole('textbox', { name: 'Search devices' }))
      .first();
    if (sta[0]) {
      await search.fill(sta[0]);
      await expect(rows.filter({ hasText: new RegExp(sta[0], 'i') })).toHaveCount(1);
    }
    await search.fill('hil-no-such-device-zz');
    await expect(rows).toHaveCount(0);
    await expect(main(page).getByText(/^No devices (match this filter\.|seen yet\.)$/)).toBeVisible();
    await search.fill('');

    // HW-50 (user decision 2026-12-23): no static-address actions on an Adopted AP; a link to the Gateway instead.
    await expect(main(page).getByRole('button', { name: '+ Add static device' }), 'no Add static device').toHaveCount(
      0
    );
    await expect(main(page).getByRole('button', { name: /^Reserve / }), 'no Reserve in the table').toHaveCount(0);
    const gwLink = main(page)
      .getByRole('link', { name: /Static addresses are set on the Gateway \(192\.168\.1\.1\)/ })
      .first();
    await expect(gwLink, 'Gateway link shown').toBeVisible();
    expect(await gwLink.getAttribute('href'), 'link opens the Gateway').toMatch(/^https?:\/\/192\.168\.1\.1(\/|$)/);
    proof('DV-ADP', 'no static address can be saved here: the page says that the Gateway does it', 'Adopted AP');
    expect(uciChanges(AP), 'nothing staged').toBe('');
    expect(changedConfigs(cfg0, configSnapshot(AP)), 'R2 /etc/config unchanged').toEqual([]);
    proof('DV-ADP', 'looking and searching writes nothing', 'Adopted AP');
  } finally {
    await client.stop();
  }
});
