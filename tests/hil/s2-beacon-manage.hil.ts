// Beacons > Manage on the Gateway, driven for R2 in the mode it has: every tab against R2's own values (BCN-06), the
// same radio changed from Manage and on R2's own page (BCN-07), unsaved changes and Open LuCI (BCN-23).
// Run it once with R2 as an Adopted AP and once as a Monitored AP. The radio changed is R2's 2.4 GHz one: the laptop's
// way to R2 is a cable and R2's internet is on 5 GHz.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { freeAddress, holdClientOnAp, listOfflineAp, stationsOf, unlistAp } from './lib/apClient';
import { diffFlat, uciFlat } from './lib/diff';
import {
  apMode,
  apName,
  letItExpire,
  main,
  manageBand,
  manageTab,
  onAir,
  openManage,
  putLab,
  takeLab,
  type Lab
} from './lib/manage';
import { proofBoth } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, sh, uciGet, waitFor } from './lib/router';
import { keepChanges, clickIfShown, openBand, openRoute, signIn } from './lib/ui';

let lab: Lab;
test.beforeEach(() => {
  lab = takeLab();
});
test.afterEach(() => {
  test.setTimeout(test.info().timeout + 180_000);
  putLab(lab);
});

const adopted = () => apMode() === 'adopt';
const tile = (page: Page, name: string) =>
  main(page)
    .locator('.tile')
    .filter({ has: page.locator('.k', { hasText: name }) })
    .locator('.v');
const lines = (s: string) => s.split('\n').filter(Boolean);

/** Seconds of "3d 0h 0m". */
function seconds(text: string): number {
  const of = (unit: string) => Number(new RegExp(`(\\d+)${unit}`).exec(text)?.[1] ?? 0);
  expect(text, 'an uptime').toMatch(/\d+m/);
  return of('d') * 86400 + of('h') * 3600 + of('m') * 60;
}
const otherChannel = (now: string) => (now === '6' ? '11' : '6');

async function applyRadio(page: Page): Promise<void> {
  const apply = main(page).getByRole('button', { name: 'Apply', exact: true });
  await expect(apply).toBeEnabled();
  await apply.click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
}

test('@mutate @bcnman BCN-06 every tab of Manage shows the access point itself; a change lands there only', async ({
  page
}) => {
  test.setTimeout(900_000);
  const client = await holdClientOnAp();
  try {
    await openManage(page, 'overview');
    const board = JSON.parse(sh(AP, 'ubus call system board')) as { model: string; release: { version: string } };
    await expect(tile(page, 'Model')).toHaveText(board.model);
    await expect(tile(page, 'Firmware')).toContainText(board.release.version);
    const up = Number(sh(AP, 'cut -d. -f1 /proc/uptime'));
    expect(Math.abs(seconds(await tile(page, 'Uptime').innerText()) - up), 'uptime of R2').toBeLessThan(180);
    // The Gateway has another uptime, or the check above says nothing about whose it is.
    expect(Math.abs(Number(sh(GW, 'cut -d. -f1 /proc/uptime')) - up)).toBeGreaterThan(400);
    const used = Number(
      sh(AP, `awk '/^MemTotal/{t=$2} /^MemAvailable/{a=$2} END{printf "%d", (t-a)*100/t}' /proc/meminfo`)
    );
    const shown = Number(/\/ (\d+)%/.exec(await tile(page, 'CPU / RAM').innerText())?.[1]);
    expect(Math.abs(shown - used), 'memory of R2').toBeLessThanOrEqual(5);
    const ports = lines(sh(AP, 'ls -d /sys/class/net/lan* /sys/class/net/wan* 2>/dev/null | sed "s|.*/||"'));
    for (const p of ports) {
      const linked = sh(AP, `cat /sys/class/net/${p}/carrier 2>/dev/null || echo 0`) === '1';
      const title = p.startsWith('wan') ? 'WAN' : p.replace(/^lan(\d+)$/, 'LAN $1');
      const label = new RegExp(`^${title}: ${linked ? 'Connected' : 'Disconnected'}`);
      await expect(main(page).getByRole('button', { name: label }), `${p} ${linked ? 'linked' : 'free'}`).toHaveCount(
        1
      );
    }
    proofBoth('BCN-06', "Overview: model, firmware, uptime, memory and ports are the access point's own");

    await manageTab(page, 'clients');
    await expect(async () => {
      await main(page).getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(main(page).locator('table.clients')).toContainText(client.mac, { timeout: 5000 });
      const kick = main(page).locator('table.clients tbody tr', { has: page.locator('button.kick') });
      const listed = (await kick.allInnerTexts()).map((t) => /([0-9A-F]{2}:){5}[0-9A-F]{2}/i.exec(t)![0].toUpperCase());
      expect(listed.sort()).toEqual(stationsOf(AP).sort());
    }).toPass({ timeout: 90_000 });
    proofBoth('BCN-06', 'Clients: the list equals the stations of its radios');

    for (const [band, radio, phy] of [
      ['2.4 GHz', 'radio0', 'phy0'],
      ['5 GHz', 'radio1', 'phy1']
    ] as const) {
      await manageBand(page, band);
      expect(await main(page).locator('#ap-wifi-ch').inputValue(), `channel of ${band}`).toBe(
        uciGet(AP, `wireless.${radio}.channel`) || 'auto'
      );
      const width = /(\d+)$/.exec(uciGet(AP, `wireless.${radio}.htmode`))![1]!;
      await expect(main(page).getByLabel('Channel width').locator('option:checked')).toContainText(width);
      expect(await main(page).locator('#ap-wifi-tx').inputValue(), `power of ${band}`).toBe(
        uciGet(AP, `wireless.${radio}.txpower`)
      );
      expect(onAir(AP, phy), `${band} is on air`).not.toBeNull();
      const names = lines(
        sh(
          AP,
          `for s in $(uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p'); do [ "$(uci -q get wireless.$s.device)" = ${radio} ] && [ "$(uci -q get wireless.$s.mode)" = ap ] && uci get wireless.$s.ssid; done; true`
        )
      );
      expect(names.length, `R2 has a network on ${band}`).toBeGreaterThan(0);
      const listed = adopted()
        ? main(page).locator('dl dt')
        : main(page).getByRole('tablist', { name: 'Wi-Fi networks (SSIDs)' }).getByRole('tab');
      expect((await listed.allInnerTexts()).map((t) => t.trim()).sort()).toEqual([...names].sort());
    }
    proofBoth('BCN-06', 'Wi-Fi tab: networks, channel, width and power equal its own wireless settings');

    const tabs = main(page).getByRole('tablist', { name: 'Beacon management tabs' });
    if (adopted()) {
      await expect(tabs.getByRole('tab', { name: 'LAN & WAN' })).toHaveCount(0);
      await openRoute(page, `beacons/${AP}/lan-wan`);
      await expect(tabs.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
      await expect(main(page).locator('#ap-lan-ip')).toHaveCount(0);
    } else {
      await manageTab(page, 'lan-wan');
      await expect(main(page).locator('#ap-lan-ip')).toHaveValue(AP);
      const lan = JSON.parse(sh(AP, 'ubus call network.interface.lan status')) as {
        'ipv4-address': { mask: number }[];
      };
      const bits = lan['ipv4-address'][0]!.mask;
      const mask = [0, 8, 16, 24].map((o) => 256 - 2 ** (8 - Math.min(8, Math.max(0, bits - o)))).join('.');
      await expect(main(page).locator('#ap-lan-mask')).toHaveValue(mask);
    }
    proofBoth('BCN-06', 'LAN & WAN is there on a Monitored AP only and shows its own address and mask');

    if (adopted()) {
      for (const name of ['Firewall', 'VPN'])
        await expect(tabs.getByRole('tab', { name, exact: true }), name).toHaveCount(0);
    } else {
      await manageTab(page, 'firewall');
      expect(
        await main(page).getByRole('checkbox', { name: 'Software Flow Offloading' }).isChecked(),
        "offloading as in R2's firewall"
      ).toBe(uciGet(AP, 'firewall.@defaults[0].flow_offloading') === '1');
      for (const zone of lines(
        sh(AP, `uci show firewall | sed -n "s/^firewall\\.@zone\\[[0-9]*\\]\\.name='\\(.*\\)'$/\\1/p"`)
      ))
        await expect(main(page).locator('table, .mcard-list').first(), `zone ${zone}`).toContainText(zone);
      await manageTab(page, 'vpn');
      const wg = sh(AP, 'command -v wg >/dev/null && wg show interfaces; true').trim();
      if (wg) for (const i of wg.split(/\s+/)) await expect(main(page)).toContainText(i);
      else await expect(main(page)).toContainText('No WireGuard or OpenVPN tunnels configured');
    }
    proofBoth('BCN-06', 'Firewall and VPN tabs are there on a Monitored AP only and show its own values');

    await manageTab(page, 'software');
    const installed = lines(sh(AP, 'apk list --installed 2>/dev/null'));
    const all = main(page).getByRole('heading', { name: /^All Packages/ });
    await expect(all).toContainText(String(installed.length), { timeout: 60_000 });
    for (const name of ['flux', 'busybox', 'netifd']) {
      const version = new RegExp(`^${name}-(\\d\\S*) `, 'm').exec(installed.join('\n'))![1]!;
      await main(page).locator('#ap-pkg-search').fill(name);
      const row = main(page)
        .locator('.tbl-desktop tbody tr')
        .filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
      await expect(row, name).toContainText(version);
    }
    proofBoth('BCN-06', 'Software: the package list equals apk on the access point');

    await manageTab(page, 'admin');
    await expect(main(page).locator('#ap-admin-host')).toHaveValue(apName());
    expect(apName(), 'both routers have their own name').not.toBe(uciGet(GW, 'system.@system[0].hostname'));
    const mark = `hil-manage-${Date.now()}`;
    sh(AP, `logger -t hil '${mark}'`);
    await manageTab(page, 'logs-clock');
    await expect(main(page).locator('.logbox')).toContainText(mark);
    expect(sh(GW, `logread | grep -c '${mark}'; true`), 'the line is not in the log of the Gateway').toBe('0');
    const drift = Number(/(\d+)s drift from browser/.exec(await main(page).innerText())?.[1]);
    const real = Math.abs(Number(sh(AP, 'date +%s')) - Date.now() / 1000);
    expect(Math.abs(drift - real), 'clock of R2').toBeLessThanOrEqual(3);
    proofBoth('BCN-06', 'Admin and Logs & Clock: name, clock and log lines are its own');

    await manageBand(page, '2.4 GHz');
    const to = otherChannel(uciGet(AP, 'wireless.radio0.channel'));
    await main(page).locator('#ap-wifi-ch').selectOption(to);
    await applyRadio(page);
    await expect(page.locator('[role="dialog"][aria-labelledby="ca-title"]')).toBeVisible({ timeout: 60_000 });
    expect(await waitFor(() => onAir(AP, 'phy0')?.channel === to, 60_000), `channel ${to} on air`).toBe(true);
    expect(changedConfigs(lab.ap, configSnapshot(AP))).toEqual(['wireless']);
    const d = diffFlat(new Map(), uciFlat(AP, ['wireless']));
    expect(d.added.filter((l) => l.startsWith('wireless.radio0.channel='))).toEqual([
      `wireless.radio0.channel='${to}'`
    ]);
    expect(changedConfigs(lab.gw, configSnapshot(GW)), 'nothing written on the Gateway').toEqual([]);
    proofBoth(
      'BCN-06',
      "a change made there is written on the access point only; the Gateway's settings stay byte-identical"
    );
    await letItExpire(page, lab.ap);
    const old = uciGet(AP, 'wireless.radio0.channel');
    if (old !== 'auto')
      expect(await waitFor(() => onAir(AP, 'phy0')?.channel === old, 60_000), 'old channel on air').toBe(true);
    proofBoth('BCN-06', 'not kept in time: the access point goes back by itself');
  } finally {
    await client.stop();
  }
});

test('@mutate @bcnman BCN-23 Open LuCI, and leaving Manage with an unsaved change', async ({ page, context }) => {
  test.setTimeout(400_000);
  const other = freeAddress();
  const name = 'hil-second-ap';
  listOfflineAp(name, other, apMode() as 'adopt' | 'monitor');
  try {
    await openManage(page, 'admin');
    const side = main(page).getByRole('complementary', { name: 'Beacons list' });
    await expect(side.getByRole('button', { name: other }), 'a second access point in the list').toBeVisible();

    const link = main(page).getByRole('link', { name: 'Open LuCI' });
    const popup = context.waitForEvent('page');
    await link.click();
    const luci = await popup;
    await luci.waitForLoadState('domcontentloaded');
    expect(new URL(luci.url()).hostname).toBe(AP);
    expect(new URL(luci.url()).pathname).toMatch(/^\/cgi-bin\/luci/);
    await expect(luci, "LuCI's own page of R2").toHaveTitle(new RegExp(apName()));
    await luci.close();
    proofBoth('BCN-23', "Open LuCI opens the shown router's LuCI in a new tab");

    const host = main(page).locator('#ap-admin-host');
    const ask = page.getByRole('dialog', { name: 'Unsaved changes' });
    await expect(host).toHaveValue(apName());
    await host.fill('hil-unsaved');
    await side.getByRole('button', { name: other }).click();
    await expect(ask, 'switching the router asks first').toBeVisible({ timeout: 5000 });
    proofBoth('BCN-23', 'switching the router with an unsaved change asks first');

    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(host).toHaveValue('hil-unsaved');
    expect(new URL(page.url()).hash).toContain(`beacons/${AP}`);

    await main(page).getByRole('tab', { name: 'Clients', exact: true }).click();
    await expect(ask, 'another tab asks too').toBeVisible({ timeout: 5000 });
    proofBoth('BCN-23', 'another tab of Manage with an unsaved change asks first');
    await ask.getByRole('button', { name: 'Discard' }).click();
    await expect(main(page).getByRole('tab', { name: 'Clients', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await manageTab(page, 'admin');
    await expect(host).toHaveValue(apName());
    expect(changedConfigs(lab.ap, configSnapshot(AP)), 'nothing written on R2').toEqual([]);
    proofBoth('BCN-23', 'Stay keeps the typed value; Leave drops it, nothing is written');

    await side.getByRole('button', { name: other }).click();
    await expect(main(page).getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(main(page).locator('.beacon-main')).toContainText(other);
    await expect(main(page).locator('.beacon-main'), "nothing of R2's page").not.toContainText(AP);
    await expect(main(page).locator('#ap-admin-host')).toHaveCount(0);
    proofBoth('BCN-23', 'after switching, name, address and values are those of the other router');
  } finally {
    unlistAp(other);
  }
});

/** R2's own page, Main Wi-Fi 2.4 GHz, in a browser of its own. */
async function ownPage(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  await signIn(page, AP);
  await openOwn(page);
  return page;
}
async function openOwn(page: Page): Promise<void> {
  await openBand(page, '2.4 GHz');
  await expect(ownChannel(page)).toBeVisible({ timeout: 30_000 });
  await main(page)
    .locator('details')
    .evaluateAll((ds) => ds.forEach((x) => ((x as HTMLDetailsElement).open = true)));
}
const ownChannel = (page: Page) =>
  main(page)
    .getByRole('combobox')
    .filter({ has: page.getByRole('option', { name: /^6 \(2437 MHz\)/ }) });
const ownPower = (page: Page) => main(page).locator('select.txp');

test('@mutate @bcnman BCN-07 the same radio changed from the Gateway and on the access point', async ({
  page,
  browser
}) => {
  test.setTimeout(900_000);
  const start = uciFlat(AP, ['wireless']);
  await openManage(page, 'overview');
  await manageBand(page, '2.4 GHz');
  const chan0 = await main(page).locator('#ap-wifi-ch').inputValue();
  const power0 = await main(page).locator('#ap-wifi-tx').inputValue();
  const steps = await main(page)
    .locator('#ap-wifi-tx option')
    .evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  const [p1, p2] = steps.filter((s) => s && s !== power0 && Number(s) >= 5).slice(-2) as [string, string];

  const own = await ownPage(browser);
  try {
    // R2's own page changes the power while Manage still shows the old one.
    await ownPower(own).selectOption(p1);
    await applyRadio(own);
    await keepChanges(own, 150_000);
    expect(uciGet(AP, 'wireless.radio0.txpower')).toBe(p1);
    expect(await main(page).locator('#ap-wifi-tx').inputValue(), 'Manage was opened before').toBe(power0);

    const c1 = otherChannel(chan0);
    await main(page).locator('#ap-wifi-ch').selectOption(c1);
    await applyRadio(page);
    await keepChanges(page, 150_000);
    expect(uciGet(AP, 'wireless.radio0.channel')).toBe(c1);
    expect(uciGet(AP, 'wireless.radio0.txpower'), 'the power set on R2 meanwhile stays').toBe(p1);
    proofBoth('BCN-07', 'a save in Manage of one value does not write back an older value of another field');

    // Both change the channel; R2's own page still shows the first one.
    const c2 = ['1', '6', '11'].find((c) => c !== c1 && c !== chan0)!;
    expect(await ownChannel(own).inputValue(), 'an old value on the own page').not.toBe(c1);
    await ownChannel(own).selectOption(c2);
    await applyRadio(own);
    await keepChanges(own, 150_000);
    expect(await waitFor(() => onAir(AP, 'phy0')?.channel === c2, 60_000), `channel ${c2} on air`).toBe(true);
    const d = diffFlat(start, uciFlat(AP, ['wireless']));
    expect([...d.added, ...d.changed].map((l) => l.split(/[=:]/)[0]).sort(), 'only these two').toEqual([
      'wireless.radio0.channel',
      'wireless.radio0.txpower'
    ]);
    expect(d.removed).toEqual([]);
    expect([uciGet(AP, 'wireless.radio0.channel'), uciGet(AP, 'wireless.radio0.txpower')]).toEqual([c2, p1]);
    proofBoth('BCN-07', 'of two changes the one kept last is on the router, complete and without a mix');

    await openOwn(own);
    await ownPower(own).selectOption(p2);
    await applyRadio(own);
    await keepChanges(own, 150_000);
    await manageTab(page, 'overview');
    await manageBand(page, '2.4 GHz');
    await expect(main(page).locator('#ap-wifi-tx')).toHaveValue(p2);
    await expect(main(page).locator('#ap-wifi-ch')).toHaveValue(c2);
    proofBoth('BCN-07', "a change on the access point's own page is shown in Manage after Refresh");

    for (const p of [page, own]) await p.reload();
    await manageBand(page, '2.4 GHz');
    await openOwn(own);
    const truth = [c2, p2];
    expect([
      await main(page).locator('#ap-wifi-ch').inputValue(),
      await main(page).locator('#ap-wifi-tx').inputValue()
    ]).toEqual(truth);
    expect([await ownChannel(own).inputValue(), await ownPower(own).inputValue()]).toEqual(truth);
    expect([uciGet(AP, 'wireless.radio0.channel'), uciGet(AP, 'wireless.radio0.txpower')]).toEqual(truth);
    proofBoth('BCN-07', 'both pages show the same true value after a reload');
    expect(changedConfigs(lab.gw, configSnapshot(GW)), "the Gateway's own files").toEqual([]);
  } finally {
    await own.context().close();
  }
});
