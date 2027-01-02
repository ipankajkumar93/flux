// Beacons > Manage: Clients (BCN-14), Software (BCN-19), Admin (BCN-20), Logs & Clock (BCN-21), a password changed on the
// access point itself (BCN-08), and a list with access points that do not answer (BCN-10). R2 is the access point, in
// the mode it has. Both routers have no password at the end.
import { expect, test, type Page } from '@playwright/test';
import { freeAddress, holdClientOnAp, listOfflineAp, stationsOf, unlistAp } from './lib/apClient';
import { clearPasswords, LAB_PW, loginOk, setGatewayPassword } from './lib/join';
import { apMode, apName, main, manageTab, needMode, openManage, putLab, takeLab, type Lab } from './lib/manage';
import { proofBoth } from './lib/proof';
import { endSessions } from './lib/refuse';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  mainWifi,
  runningAps,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { endOldClock, setClock, startOldClock } from './lib/routerClock';
import { keepChanges, clickIfShown, openBand, openRoute, signIn } from './lib/ui';

const NEW_PW = 'HilOwn-4t8Kp2cV!';
const HOST = 'hil-renamed-ap';
let lab: Lab;
test.beforeEach(() => {
  lab = takeLab();
  for (const ip of [GW, AP]) expect(loginOk(ip, ''), `${ip} has no password at the start`).toBe(true);
});
test.afterEach(() => {
  test.setTimeout(test.info().timeout + 180_000);
  clearPasswords();
  putLab(lab);
  for (const ip of [GW, AP]) expect(loginOk(ip, ''), `${ip} has no password again`).toBe(true);
});

const says = (page: Page, text: string | RegExp) =>
  expect(page.locator('.toast-msg').filter({ hasText: text }).first()).toBeVisible({ timeout: 60_000 });
const clientRow = (page: Page, mac: string) => main(page).locator('table.clients tbody tr').filter({ hasText: mac });
const row = (page: Page, ip: string) =>
  main(page)
    .locator('tr')
    .filter({ hasText: new RegExp(`${ip.replace(/\./g, '\\.')}(?!\\d)`) });
const lines = (s: string) => s.split('\n').filter(Boolean);

test('@mutate @bcnadm BCN-14 Clients of the access point: Refresh, Kick, Wake', async ({ page }) => {
  test.setTimeout(700_000);
  await openManage(page, 'clients');
  const refresh = main(page).getByRole('button', { name: 'Refresh', exact: true });
  const mac = '02:48:49:4C:00:32';
  await expect(clientRow(page, mac)).toHaveCount(0);
  const client = await holdClientOnAp(mac.toLowerCase());
  try {
    await expect(async () => {
      await refresh.click();
      await expect(clientRow(page, mac)).toHaveCount(1, { timeout: 5000 });
    }).toPass({ timeout: 60_000 });

    const pill = main(page)
      .getByRole('heading', { name: /^Connected Clients/ })
      .locator('.cnt-pill');
    const kicks = main(page).locator('table.clients button.kick');
    await expect(async () => {
      await refresh.click();
      await expect(clientRow(page, mac)).toHaveCount(1, { timeout: 5000 });
      expect(await kicks.count(), 'Wi-Fi devices listed').toBe(stationsOf(AP).length);
      expect(Number(await pill.innerText())).toBe(await main(page).locator('table.clients tbody tr').count());
    }).toPass({ timeout: 60_000 });
    proofBoth('BCN-14', "the count next to Connected Clients equals the access point's stations");

    // How long the station has been there: a kick starts it again.
    const since = () =>
      Number(
        sh(
          AP,
          `for i in $(iw dev | awk '/Interface/{i=$2} /type AP$/{print i}'); do iw dev $i station get ${mac.toLowerCase()} 2>/dev/null | awk '/connected time/{print $3}'; done | head -1`
        ) || -1
      );
    expect(await waitFor(() => since() > 15, 60_000)).toBe(true);
    const rest = stationsOf(AP).filter((m) => m !== client.mac);
    await clientRow(page, mac).locator('button.kick').click();
    await says(page, /^Disconnected /);
    expect(await waitFor(() => since() >= 0 && since() < 15, 60_000, 1000), 'dropped, then back').toBe(true);
    for (const m of rest) expect(stationsOf(AP), `${m} stayed`).toContain(m);
    proofBoth('BCN-14', "Kick drops the client on the access point's own Wi-Fi and it comes back; other clients stay");

    sh(
      AP,
      'nft add table netdev hilwol && nft add chain netdev hilwol eg "{ type filter hook egress device \\"br-lan\\" priority 0; }" && nft add rule netdev hilwol eg ether type 0x0842 counter'
    );
    await expect(async () => {
      await refresh.click();
      await expect(clientRow(page, mac)).toHaveCount(1, { timeout: 5000 });
    }).toPass({ timeout: 60_000 });
    // The magic packet repeats the device's MAC: count only those that carry it.
    sh(
      AP,
      `nft add rule netdev hilwol eg ether type 0x0842 @ll,160,48 0x${mac.replace(/:/g, '').toLowerCase()} counter comment \\"mac\\"`
    );
    await clientRow(page, mac).locator('button.wake').click();
    await says(page, /^Sent Wake-on-LAN packet to /);
    const counts = sh(AP, 'nft list chain netdev hilwol eg');
    expect(
      [...counts.matchAll(/counter packets (\d+)/g)].map((m) => m[1]),
      counts
    ).toEqual(['1', '1']);
    proofBoth('BCN-14', "Wake sends one magic packet with the device's MAC on the LAN");
  } finally {
    trySh(AP, 'nft delete table netdev hilwol');
    await client.stop();
  }
  expect(await waitFor(() => !stationsOf(AP).includes(mac), 60_000), 'the client left').toBe(true);
  await expect(async () => {
    await refresh.click();
    await expect(main(page).locator('.skel, .loading-box')).toHaveCount(0);
    await expect(clientRow(page, mac)).toHaveCount(0, { timeout: 3000 });
  }).toPass({ timeout: 90_000 });
  proofBoth('BCN-14', 'Refresh shows a new client and drops one that has left');
});

test('@mutate @bcnadm BCN-19 Software of the access point: one package in and out, needed ones stay', async ({
  page
}) => {
  test.setTimeout(700_000);
  const PKG = 'iperf3';
  const world = (ip: string) => sh(ip, 'md5sum < /etc/apk/world; apk list --installed 2>/dev/null | sort | md5sum');
  const has = (ip: string) => sh(ip, `apk info -e ${PKG}; true`).trim() === PKG;
  expect(has(AP) || has(GW), `${PKG} is on neither router`).toBe(false);
  const before = { [AP]: world(AP), [GW]: world(GW) };
  const text0 = sh(AP, 'cat /etc/apk/world');
  try {
    await openManage(page, 'software');
    const release = sh(AP, '. /etc/openwrt_release; echo $DISTRIB_RELEASE');
    await expect(main(page)).toContainText(`Firmware · OpenWrt ${release}`);
    const flux = /^flux-(\d\S*) /m.exec(sh(AP, 'apk list --installed flux 2>/dev/null'))![1]!;
    const checkBtn = main(page).getByRole('button', { name: 'Check for updates' });
    const updateBtn = main(page).getByRole('button', { name: 'Check and Update' });
    // ApSoftwareTab auto-checks the feed on mount and hides Check for updates until that check finishes.
    await expect(checkBtn.or(updateBtn).first()).toBeVisible({ timeout: 120_000 });
    if (await checkBtn.isVisible()) await checkBtn.click();
    await expect(main(page)).toContainText(`installed ${flux.replace(/-r\d+$/, '')}`, { timeout: 120_000 });
    const search = main(page).locator('#ap-pkg-search');
    const shown = () => main(page).locator('.tbl-desktop tbody tr');
    const installed = lines(sh(AP, 'apk list --installed 2>/dev/null'))
      // apk versions have no hyphen except "-rN", so "libnghttp2-14-1.70.0-r1" splits as libnghttp2-14 + 1.70.0-r1.
      .map((l) => /^([a-z0-9][a-z0-9._+-]*?)-(\d[^\s-]*(?:-r\d+)?)(?:\s|$)/i.exec(l.trim())!)
      .map((m) => `${m[1]} ${m[2]}`)
      .sort();
    await expect(shown()).toHaveCount(Math.min(200, installed.length), { timeout: 60_000 });
    const listed = (
      await shown().evaluateAll((rs) =>
        rs.map((r) => `${r.querySelector('b')?.textContent?.trim()} ${r.querySelector('td.mono')?.textContent?.trim()}`)
      )
    ).sort();
    if (installed.length <= 200) expect(listed).toEqual(installed);
    else for (const l of listed) expect(installed).toContain(l);
    proofBoth('BCN-19', 'the installed list equals apk list on the access point');
    proofBoth('BCN-19', "Check for updates shows the access point's own version and packages");

    await main(page)
      .getByRole('button', { name: `Install ${PKG}`, exact: true })
      .click();
    await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^Install/ }), 4000);
    expect(await waitFor(() => has(AP), 180_000, 3000), 'installed on R2').toBe(true);
    expect(sh(AP, `${PKG} --version 2>&1 | head -1`)).toMatch(/^iperf 3/);
    expect(world(GW), 'the Gateway has the packages it had').toBe(before[GW]);
    proofBoth('BCN-19', 'one package is installed on the access point and not on the Gateway');

    await search.fill(PKG);
    const own = main(page)
      .locator('.tbl-desktop tbody tr')
      .filter({ has: page.locator('b', { hasText: new RegExp(`^${PKG}$`) }) });
    const remove = page.getByRole('dialog', { name: 'Remove package?' });
    await own.getByRole('button', { name: 'Remove' }).click({ timeout: 60_000 });
    await remove.getByRole('button', { name: 'Remove' }).click();
    expect(await waitFor(() => !has(AP), 120_000, 3000), 'removed on R2').toBe(true);
    expect(await waitFor(() => world(AP) === before[AP], 30_000), 'packages as before').toBe(true);
    expect(sh(AP, 'cat /etc/apk/world')).toBe(text0);
    proofBoth('BCN-19', 'Remove takes it away; /etc/apk/world is byte-identical to before');

    // Whatever the page does, no removal of these may reach the router: such a request is stopped here and counted.
    const sent: string[] = [];
    await page.route('**/ubus', async (route) => {
      const body = route.request().postData() ?? '';
      if (/apk/.test(body) && /"del"/.test(body)) {
        sent.push('del');
        await route.abort();
      } else await route.continue();
    });
    for (const name of ['dropbear', 'flux', 'busybox']) {
      await search.fill(name);
      const r = main(page)
        .locator('.tbl-desktop tbody tr')
        .filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
      await expect(r, `${name} is listed`).toHaveCount(1);
      const button = r.getByRole('button', { name: 'Remove' });
      if (await button.isEnabled()) {
        await button.click();
        await remove.getByRole('button', { name: 'Remove' }).click();
        await says(page, new RegExp(`${name}.* keeps this router reachable`));
        await clickIfShown(remove.getByRole('button', { name: 'Cancel' }), 2000);
      }
      expect(sent, `no removal of ${name} is sent`).toEqual([]);
    }
    expect(world(AP)).toBe(before[AP]);
    proofBoth('BCN-19', 'packages the router needs to stay reachable cannot be removed');
  } finally {
    if (has(AP) && !new RegExp(`^${PKG}$`, 'm').test(text0)) trySh(AP, `apk del ${PKG}`, 90_000);
  }
  expect(world(AP), 'packages of R2 as before').toBe(before[AP]);
});

test('@mutate @bcnadm BCN-20 Admin of the access point: name and password', async ({ page }) => {
  test.setTimeout(600_000);
  const name0 = apName();
  const kernel = () => sh(AP, 'cat /proc/sys/kernel/hostname');
  await openManage(page, 'admin');
  const host = main(page).locator('#ap-admin-host');
  const apply = main(page).getByRole('button', { name: 'Apply', exact: true });
  await expect(host).toHaveValue(name0);
  for (const bad of ['two words', 'a_b.c', '-']) {
    await host.fill(bad);
    await apply.click();
    await says(page, /[Hh]ostname|letters, numbers and hyphens/);
    expect([uciGet(AP, 'system.@system[0].hostname'), kernel(), uciChanges(AP)], bad).toEqual([name0, name0, '']);
    await page.locator('.toast-x').first().click();
  }
  proofBoth('BCN-20', 'a name with invalid characters is refused with the reason');

  await host.fill(HOST);
  await apply.click();
  await says(page, `Renamed beacon to ${HOST}`);
  expect(uciGet(AP, 'system.@system[0].hostname')).toBe(HOST);
  expect(await waitFor(() => kernel() === HOST, 20_000), 'the running name').toBe(true);
  await openRoute(page, 'beacons');
  await expect(row(page, AP)).toContainText(HOST, { timeout: 60_000 });
  const listed = () =>
    (
      JSON.parse(sh(GW, `ubus call flux.mesh nodes '{"refresh":true}'`)) as { nodes: { ip: string; name: string }[] }
    ).nodes.find((n) => n.ip === AP)?.name;
  expect(await waitFor(() => listed() === HOST, 90_000, 5000), "the Gateway's own list").toBe(true);
  proofBoth('BCN-20', "a new name is in the access point's settings, in its kernel and in the Gateway's list");

  await manageTab(page, 'admin');
  const change = main(page).getByRole('button', { name: 'Change Password' });
  const shadow = () => sh(AP, "sed -n 's/^root:\\([^:]*\\):.*/\\1/p' /etc/shadow | md5sum");
  const shadow0 = shadow();
  await main(page).locator('#ap-pw1').fill(NEW_PW);
  await main(page).locator('#ap-pw2').fill(`${NEW_PW}x`);
  await expect(change).toBeDisabled();
  await main(page).locator('#ap-pw2').press('Enter');
  expect(shadow(), 'nothing changed').toBe(shadow0);
  proofBoth('BCN-20', 'different repeated passwords: Change Password stays off, nothing is changed');

  await main(page).locator('#ap-pw2').fill(NEW_PW);
  await change.click();
  await says(page, /^Login password updated on /);
  expect(loginOk(AP, NEW_PW), 'the new password opens R2').toBe(true);
  expect(loginOk(AP, ''), 'the empty one does not').toBe(false);
  proofBoth('BCN-20', 'a new password opens the access point and the old one does not');

  const mark = `hil-admin-${Date.now()}`;
  sh(AP, `logger -t hil ${mark}`);
  await manageTab(page, 'logs-clock');
  await expect(main(page).locator('.logbox'), 'Manage reads R2 with the new password').toContainText(mark);
  await expect(page.locator('form.asi')).toHaveCount(0);
  await openRoute(page, 'overview');
  await expect(page.locator('input[autocomplete="username"]'), 'still signed in to the Gateway').toHaveCount(0);
  proofBoth('BCN-20', 'the Gateway stays signed in and Manage works on without a new sign-in');

  expect(loginOk(GW, ''), "the Gateway's own password").toBe(true);
  expect(changedConfigs(lab.gw, configSnapshot(GW)), "the Gateway's files").toEqual([]);
  proofBoth('BCN-20', "the Gateway's own password and name are unchanged");
});

test('@mutate @bcnadm BCN-21 Logs & Clock: a wrong clock on the access point', async ({ page }) => {
  test.setTimeout(600_000);
  const country = `wireless.radio0.country`;
  const want = uciGet(GW, country);
  const other = want === 'DE' ? 'FR' : 'DE';
  await openManage(page, 'overview');
  startOldClock(AP);
  try {
    setClock(AP, new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 19));
    // A country of its own, written without a Wi-Fi restart: only the setting is compared and put right.
    sh(AP, `uci set ${country}=${other}; uci commit wireless`);
    const mark = `hil-log-${Date.now()}`;
    sh(AP, `logger -t hil ${mark}`);
    await manageTab(page, 'logs-clock');
    await expect(main(page).locator('.logbox')).toContainText(mark);
    const shown = lines(await main(page).locator('.logbox').innerText()).map((l) => l.replace(/^.*?\]\s*/, '').trim());
    const own = sh(AP, 'logread | tail -300');
    for (const l of shown.slice(-10)) expect(own, 'a line of its own log').toContain(l.slice(0, 80));
    proofBoth('BCN-21', "the log lines shown are in the access point's own log");

    await openRoute(page, 'config-health');
    const wrong = main(page).getByText(/^Router clock is off by \d+s$/);
    await expect(wrong.first()).toBeVisible({ timeout: 90_000 });
    proofBoth('BCN-21', 'a wrong clock is reported in Config Health');

    await manageTab(page, 'logs-clock');
    await expect(main(page)).toContainText(/\b1\d{4}s drift from browser/);
    await main(page).getByRole('button', { name: 'Sync Clock & Country' }).click();
    await says(page, 'Clock & Wi-Fi country synced with Gateway.');
    const off = () => Math.abs(Number(sh(AP, 'date +%s')) - Number(sh(GW, 'date +%s')));
    expect(await waitFor(() => off() <= 5, 60_000, 3000), `R2 is ${off()} s away from the Gateway's time`).toBe(true);
    proofBoth('BCN-21', "Sync Clock & Country sets the access point's clock to the Gateway's time, within 5 seconds");
    for (const r of ['radio0', 'radio1'])
      expect(uciGet(AP, `wireless.${r}.country`), r).toBe(uciGet(GW, `wireless.${r}.country`));
    proofBoth('BCN-21', "the Wi-Fi country equals the Gateway's afterwards");
    await openRoute(page, 'overview');
    await openRoute(page, 'config-health');
    await expect(main(page).locator('.skel, .loading-box')).toHaveCount(0, { timeout: 90_000 });
    await expect(main(page)).toContainText(apName(), { timeout: 60_000 });
    await expect(wrong).toHaveCount(0, { timeout: 60_000 });
    proofBoth('BCN-21', 'the finding is gone in Config Health');
  } finally {
    endOldClock(AP);
  }
});

test('@mutate @bcnadm BCN-08 the password of the access point was changed on itself', async ({ page }) => {
  needMode('adopt');
  test.setTimeout(700_000);
  const GW_PW = 'HilGate-9s3Dn6yR!';
  await setGatewayPassword(page, GW_PW);
  const form = page.locator('form.asi').last();
  const typed = async (pw: string) => {
    await form.getByRole('button', { name: 'Another password' }).click();
    await form.locator('input[autocomplete="current-password"]').fill(pw);
    await form.locator('.asi-go').click();
  };
  // Manage opens the window by itself; after a Cancel its button does.
  const askForSignIn = async (tab: string) => {
    await openRoute(page, `beacons/${AP}/${tab}`);
    if (
      !(await form.waitFor({ state: 'visible', timeout: 15_000 }).then(
        () => true,
        () => false
      ))
    )
      await main(page)
        .getByRole('button', { name: /^Sign in/ })
        .first()
        .click();
    await expect(form).toBeVisible({ timeout: 30_000 });
  };
  await signIn(page, GW, '', GW_PW);
  await openRoute(page, 'beacons');
  await askForSignIn('overview');
  await typed('');
  await expect(form).toHaveCount(0, { timeout: 60_000 });
  await manageTab(page, 'overview');

  sh(AP, `printf '${LAB_PW}\\n${LAB_PW}\\n' | passwd root >/dev/null 2>&1`);
  endSessions(AP);
  expect(loginOk(AP, ''), 'the old password').toBe(false);
  await page.reload();
  await askForSignIn('overview');
  await typed('');
  await expect(form.getByRole('alert')).toContainText(/password/i, { timeout: 60_000 });
  expect(sh(AP, 'ubus call session list | grep -c \'"username": "root"\'; true'), 'no session on R2').toBe('0');
  proofBoth('BCN-08', 'after the password was changed on the access point a new sign-in with the old one is refused');
  proofBoth('BCN-08', 'the page asks to sign in again and says that the password is wrong');

  await typed(LAB_PW);
  await expect(form).toHaveCount(0, { timeout: 60_000 });
  await expect(main(page).getByRole('button', { name: 'Reboot' })).toBeEnabled({ timeout: 60_000 });
  await manageTab(page, 'admin');
  await expect(main(page).locator('#ap-admin-host')).toHaveValue(apName());
  proofBoth('BCN-08', 'the new password signs in and Manage works again');

  // The reload took the Gateway password out of the browser's memory: a fresh sign-in brings it back.
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await signIn(page, GW, '', GW_PW);
  await askForSignIn('admin');
  await typed(LAB_PW);
  await expect(form).toHaveCount(0, { timeout: 60_000 });
  await manageTab(page, 'admin');
  await main(page).getByRole('button', { name: 'Sync password with Gateway' }).click();
  await says(page, /^Synced login password with Gateway on /);
  expect(loginOk(AP, GW_PW), "the Gateway's password opens R2").toBe(true);
  expect(loginOk(AP, LAB_PW), 'the one before does not').toBe(false);
  proofBoth(
    'BCN-08',
    "Sync password with Gateway sets the Gateway's password on the access point; the old one no longer works"
  );
});

test('@mutate @bcnadm BCN-10 a list with access points that do not answer', async ({ page }) => {
  needMode('adopt');
  test.setTimeout(700_000);
  const off = freeAddress();
  // The laptop answers a ping but is no access point: listed as online, a sign-in to it must fail.
  const deaf = sh(GW, "echo $SSH_CONNECTION | cut -d' ' -f1");
  const wrong = (ip: string) => row(page, ip);
  listOfflineAp('hil-off-ap', off);
  listOfflineAp('hil-deaf-ap', deaf);
  try {
    await signIn(page, GW);
    await openRoute(page, 'beacons');
    await main(page).getByRole('button', { name: 'Refresh', exact: true }).first().click();
    await expect(wrong(off)).toContainText('hil-off-ap', { timeout: 60_000 });
    await expect(wrong(off)).toContainText('Offline');
    await expect(row(page, AP)).toContainText('Online');
    await expect(wrong(deaf)).toContainText('Online');

    await main(page)
      .getByRole('button', { name: /^Sign in to / })
      .first()
      .click();
    const form = page.locator('form.asi');
    await expect(form.locator('.asi-row')).toHaveCount(2);
    await expect(form, 'an offline one is not asked').not.toContainText(off);
    for (const box of await form.locator('.asi-pick input').all()) await box.setChecked(true);
    await form.locator('.asi-go').click();
    const line = (ip: string) => form.locator('.asi-row').filter({ hasText: ip });
    await expect(line(AP)).toContainText('Signed in', { timeout: 90_000 });
    await expect(line(deaf).getByRole('alert').or(line(deaf).locator('.asi-note')), 'why it failed').toBeVisible({
      timeout: 90_000
    });
    await expect(line(deaf)).toContainText('hil-deaf-ap');
    await expect(line(deaf)).not.toContainText('Signed in');
    await form.getByRole('button', { name: 'Cancel' }).click();
    proofBoth('BCN-10', 'Sign in to all names the one that failed with its reason; the others are signed in');

    await manageTab(page, 'admin');
    await expect(main(page).locator('#ap-admin-host')).toHaveValue(apName());
    proofBoth('BCN-10', 'an access point that does not answer is shown offline by name; the others stay usable');

    // A kept Wi-Fi change on the Gateway is sent to every Adopted AP.
    const sec = mainWifi(GW, 'radio0');
    const ssid = 'FluxHIL-sync';
    await openBand(page, '2.4 GHz');
    await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).first().fill(ssid);
    await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
    await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 8000);
    await keepChanges(page, 150_000);
    expect(uciGet(GW, `${sec}.ssid`)).toBe(ssid);
    expect(await waitFor(() => runningAps(AP).includes(ssid), 150_000, 3000), 'R2 sends the new name').toBe(true);
    await openRoute(page, 'beacons');
    await expect(row(page, AP)).toContainText('In sync', { timeout: 90_000 });
    for (const ip of [off, deaf]) await expect(row(page, ip), ip).toContainText('Out of sync', { timeout: 60_000 });
    proofBoth('BCN-10', 'Sync finishes for the reachable ones and marks the others Out of sync');
    expect(apMode()).toBe('adopt');
  } finally {
    unlistAp(off);
    unlistAp(deaf);
  }
});
