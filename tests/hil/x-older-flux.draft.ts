// Flux updates for real, from the version on the routers to the one in the feed: all routers at once (UPD1, SW-01),
// without a sign-in (SW-10), with an access point that goes away or does not answer (SW-02, BCN-10), what the settings
// look like afterwards (SW-08), and an access point with a Flux from before pairing (PK0, BCN-09).
// Needs HIL_FLUX_PKGS (lib/fluxPackages.ts). Settings go back through lib/wayBack.ts, the packages through
// restoreFlux(), one router after the other.
import { expect, test, type Page } from '@playwright/test';
import { freeAddress, listOfflineAp } from './lib/apClient';
import { signInToAp } from './lib/apSignIn';
import { diffFlat, uciFlat } from './lib/diff';
import {
  NAMES,
  fluxVersion,
  havePackages,
  installOldFlux,
  keepFlux,
  offeredFlux,
  oldestBelow,
  restoreFlux,
  type KeptFlux
} from './lib/fluxPackages';
import { onAir } from './lib/manage';
import { proof, type Role } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  mainWifi,
  reachable,
  runningAps,
  sh,
  trySh,
  ubus,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { clickIfShown, keepChanges, openBand, openRoute, signIn, useGatewayPassword } from './lib/ui';
import { cutCable, packRouter, plugCable, unpackRouter } from './lib/wayBack';

const main = (page: Page) => page.locator('.main');
const row = (page: Page, ip: string) => main(page).locator('.tbl-desktop tr').filter({ hasText: ip });
const node = () =>
  ubus<{ nodes: { ip: string; paired?: string; port?: string }[] }>(GW, 'flux.mesh', 'nodes', {
    refresh: true
  }).nodes.find((n) => n.ip === AP);
const passed = (r: string, what: string, ...roles: Role[]) => roles.forEach((x) => proof(r, what, x));
let kept: KeptFlux[] = [];
let from = '';
let to = '';
let port = '';

test.beforeAll(() => {
  from = fluxVersion(GW);
  expect(fluxVersion(AP), 'both routers start with the same Flux').toBe(from);
  test.skip(!havePackages(from), `HIL_FLUX_PKGS has no package files of ${from}: there would be no way back`);
  to = offeredFlux(GW);
  test.skip(!to || offeredFlux(AP) !== to, 'the feed has no newer Flux for both routers');
});
test.beforeEach(async () => {
  port = node()?.port ?? '';
  expect(port, 'R2 hangs on a LAN port of R1').toMatch(/^lan\d+$/);
  for (const ip of [AP, GW]) {
    kept.push(keepFlux(ip));
    await packRouter(ip, 90);
  }
});
test.afterEach(async () => {
  test.setTimeout(test.info().timeout + 1_200_000);
  plugCable(GW, port);
  await waitFor(() => reachable(AP), 90_000);
  for (const k of kept) {
    await restoreFlux(k);
    await unpackRouter(k.ip);
  }
  kept = [];
  expect(await waitFor(() => node()?.paired === 'yes', 120_000, 5000), 'R2 is a member as before').toBe(true);
});

async function openSoftware(page: Page): Promise<void> {
  await openRoute(page, 'software');
  await expect(main(page).getByRole('heading', { name: /^Fleet Flux updates/ })).toBeVisible({ timeout: 60_000 });
  await expect(row(page, GW)).toContainText(to, { timeout: 120_000 });
}
const updateNow = (page: Page) => page.getByRole('dialog').getByRole('button', { name: 'Update Now' });
/** When each router got the new Flux, looked at from outside every 2 s. */
function watchVersions() {
  const at: Record<string, number> = {};
  let open = true;
  const run = (async () => {
    while (open) {
      for (const ip of [AP, GW])
        if (!at[ip] && trySh(ip, `apk list -I 2>/dev/null | grep -q '^flux-${to} ' && echo new`, 8000) === 'new')
          at[ip] = Date.now();
      await new Promise((r) => setTimeout(r, 2000));
    }
  })();
  return {
    at,
    stop: async () => {
      open = false;
      await run;
    }
  };
}
const confOf = () => ({ [GW]: configSnapshot(GW), [AP]: configSnapshot(AP) });
/** Old values must all be there; a new version may add a default of its own. */
function settingsKept(ip: string, old: Map<string, string>): void {
  const d = diffFlat(old, uciFlat(ip));
  expect([...d.removed, ...d.changed], `${ip}: nothing of the owner is lost or changed`).toEqual([]);
  if (d.added.length) console.log(`${ip}: new defaults ${d.added.map((l) => l.split('=')[0]).join(', ')}`);
  for (const l of d.added) expect(l, 'a new default of Flux').toMatch(/^(flux\.|firewall\.flux_fw)/);
}

test('@mutate @risky @oldflux UPD1 SW-01 BCN-10 one click updates every router that answers', async ({ page }) => {
  test.setTimeout(1_800_000);
  const away = freeAddress();
  listOfflineAp('HilAway', away, 'adopt');
  const before = confOf();
  await signIn(page, GW);
  await signInToAp(page);
  await openSoftware(page);
  await expect(row(page, AP)).toContainText(to, { timeout: 120_000 });
  const button = main(page).getByRole('button', { name: /^Update All Selected \(\d\)$/ });
  // The one that is away can only be left out, or be asked for its sign-in and skipped.
  await button.click();
  if (await clickIfShown(page.getByRole('button', { name: 'Skip these and update the rest' }), 8000))
    console.log('HilAway: skipped at the sign-in');
  const watch = watchVersions();
  await expect(updateNow(page)).toBeVisible({ timeout: 60_000 });
  const reloaded = page.waitForURL(/updated=\d+/, { timeout: 600_000 });
  await updateNow(page).click();
  await reloaded;
  await waitFor(() => Boolean(watch.at[AP] && watch.at[GW]), 60_000, 2000);
  await watch.stop();

  for (const ip of [GW, AP]) expect(fluxVersion(ip), ip).toBe(to);
  proof('UPD1', 'one click brings both routers to the new version', 'Gateway');
  proof('SW-01', 'all routers run the same new version afterwards', 'Gateway');
  expect(watch.at[AP]!, 'R2 first').toBeLessThan(watch.at[GW]!);
  proof('SW-01', 'the access points are updated first, the Gateway last', 'Gateway');

  await expect(main(page).getByText(`installed ${to.replace(/-r\d+$/, '')}`)).toBeVisible({ timeout: 120_000 });
  proof('SW-01', 'the page reloads by itself and shows the new version', 'Gateway');
  await expect(row(page, AP)).toContainText('Up to date', { timeout: 20_000 });
  proof('UPD1', "the access point's row says Up to date at once", 'Gateway');
  const box = row(page, AP).getByRole('checkbox');
  await expect(box).toBeDisabled();
  await expect(box).toHaveAttribute('title', 'Already on latest package feed version');
  proof('SW3', 'the box of a router without an update is off and says why', 'Gateway');

  await expect(row(page, AP), 'no sign-in needed').not.toContainText('Not signed in');
  await expect(page.locator('input[autocomplete="username"]'), 'the Gateway session is still open').toHaveCount(0);
  proof('UPD1', 'the sign-ins survive the update', 'Gateway');
  await openRoute(page, `beacons/${AP}/admin`);
  await expect(main(page).locator('#ap-admin-host')).toBeVisible({ timeout: 60_000 });
  expect(node()?.paired).toBe('yes');
  proof('SW-01', 'the sign-ins and the pairing still work', 'Gateway');

  const after = confOf();
  for (const ip of [GW, AP]) expect(changedConfigs(before[ip]!, after[ip]!), `/etc/config of ${ip}`).toEqual([]);
  proof('UPD1', '/etc/config is unchanged on both', 'Gateway');
  proof('SW-01', '/etc/config of both is unchanged', 'Gateway');

  await openRoute(page, 'software');
  const gone = row(page, away);
  await expect(gone).toHaveCount(1, { timeout: 60_000 });
  await expect(gone, 'why it was left out').toContainText(/offline|not reachable|did not answer|could not ask/i, {
    timeout: 60_000
  });
  proof('SW-02', 'the others are updated all the same', 'Gateway');
  passed(
    'BCN-10',
    'an update of all skips the unreachable one with the reason and finishes the others',
    'Gateway',
    'Adopted AP'
  );
});

test('@mutate @risky @oldflux SW-10 an access point that is not signed in: Cancel, Skip, Sign in', async ({ page }) => {
  test.setTimeout(1_800_000);
  await signIn(page, GW);
  await openSoftware(page);
  await expect(row(page, AP)).toContainText('Not signed in', { timeout: 60_000 });
  await expect(row(page, AP)).toContainText(to, { timeout: 60_000 });
  const all = main(page).getByRole('button', { name: 'Update All Selected (2)' });
  const form = page.locator('form.asi');
  await all.click();
  await expect(form).toBeVisible({ timeout: 30_000 });
  await expect(form).toContainText(uciGet(AP, 'system.@system[0].hostname'));
  await expect(page.getByRole('button', { name: 'Sign in and continue' })).toBeVisible();
  proof('SW-10', 'Update All Selected asks for the sign-in of the routers that need it', 'Gateway');

  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(form).toHaveCount(0);
  await expect(updateNow(page)).toHaveCount(0);
  await page.waitForTimeout(20_000);
  for (const ip of [GW, AP]) expect(fluxVersion(ip), 'Cancel').toBe(from);
  proof('SW-10', 'Cancel updates nothing', 'Gateway');

  await all.click();
  await page.getByRole('button', { name: 'Skip these and update the rest' }).click();
  const reloaded = page.waitForURL(/updated=\d+/, { timeout: 600_000 });
  await updateNow(page).click();
  await reloaded;
  expect(fluxVersion(GW)).toBe(to);
  expect(fluxVersion(AP), 'the skipped one').toBe(from);
  await expect(row(page, AP)).toContainText(`${from} → ${to}`, { timeout: 120_000 });
  proof('SW-10', 'Skip updates only the signed-in ones; the skipped ones stay listed as not updated', 'Gateway');

  await main(page).getByRole('button', { name: 'Update All Selected (1)' }).click();
  await page.getByRole('button', { name: 'Sign in and continue' }).click();
  await updateNow(page).click({ timeout: 90_000 });
  expect(
    await waitFor(() => trySh(AP, `apk list -I | grep -q '^flux-${to} ' && echo new`) === 'new', 300_000, 4000)
  ).toBe(true);
  await expect(row(page, AP)).toContainText('Up to date', { timeout: 180_000 });
  expect(fluxVersion(AP)).toBe(to);
  proof('SW-10', 'Sign in and continue updates those too', 'Gateway');
});

test('@mutate @risky @oldflux SW-02 the access point goes away while it is updated', async ({ page }) => {
  test.setTimeout(2_400_000);
  await signIn(page, GW);
  await signInToAp(page);
  await openSoftware(page);
  await expect(row(page, AP)).toContainText(to, { timeout: 120_000 });
  await main(page).getByRole('button', { name: 'Update All Selected (2)' }).click();
  const begun = page.waitForRequest(
    (r) => (r.postData() ?? '').includes('flux.ap') && (r.postData() ?? '').includes('--upgrade'),
    { timeout: 180_000 }
  );
  await updateNow(page).click();
  await begun;
  cutCable(GW, port, 1500);
  const name = uciGet(GW, 'system.@system[0].hostname');
  const held = main(page).getByRole('button', { name: 'Update Gateway anyway' });
  await expect(held).toBeVisible({ timeout: 600_000 });
  const notes = main(page).locator('ul.hint li');
  const words = (await notes.allInnerTexts()).join(' | ');
  console.log(`SW-02 the page says: ${words}`);
  expect(words).toMatch(/did not update|did not answer|not reachable|signed Flux out|has not come back/i);
  expect(words, 'not a wrong reason').not.toContain('Could not find apk');
  proof('SW-02', 'the access point that does not answer is named with the reason', 'Gateway');
  expect(fluxVersion(GW), 'held back').toBe(from);

  const reloaded = page.waitForURL(/updated=\d+/, { timeout: 600_000 });
  await held.click();
  await reloaded;
  expect(fluxVersion(GW), name).toBe(to);
  proof('SW-02', 'the Gateway is held back and can be updated with Update Gateway anyway', 'Gateway');

  plugCable(GW, port);
  expect(await waitFor(() => reachable(AP), 120_000)).toBe(true);
  if (fluxVersion(AP) !== to) {
    await openSoftware(page);
    await main(page).getByRole('button', { name: 'Check for updates' }).first().click();
    const again = row(page, AP).getByRole('button', { name: 'Update', exact: true });
    await expect(async () => {
      if (await row(page, AP).getByText('Not signed in').isVisible()) await signInToAp(page);
      await openRoute(page, 'software');
      await expect(again).toBeEnabled({ timeout: 20_000 });
    }).toPass({ timeout: 240_000 });
    await again.click();
    await updateNow(page).click({ timeout: 60_000 });
  }
  expect(await waitFor(() => fluxVersion(AP) === to, 300_000, 5000), 'the second try').toBe(true);
  proof('SW-02', 'when it is back the update can be repeated and works', 'Gateway');
});

test('@mutate @risky @oldflux SW-08 settings of the older version after the update', async () => {
  test.setTimeout(1_800_000);
  const mac = '02:48:49:4c:00:81';
  // What an older Flux left on a router: a parental schedule with the old 5-minute watcher, a speed limit, an alert
  // switch and a snapshot. All of it goes with the way back.
  sh(
    GW,
    `uci -q batch <<'X'
set firewall.hilsched=rule
set firewall.hilsched.name='Parental: HIL ${mac}'
set firewall.hilsched.src='lan'
set firewall.hilsched.dest='*'
set firewall.hilsched.src_mac='${mac}'
set firewall.hilsched.proto='all'
set firewall.hilsched.start_time='01:00:00'
set firewall.hilsched.stop_time='02:00:00'
set firewall.hilsched.target='REJECT'
set flux.hillimit=bw_limit
set flux.hillimit.mac='${mac}'
set flux.hillimit.enabled='1'
set flux.hillimit.name='HIL'
set flux.hillimit.down_mbps='5'
set flux.hillimit.up_mbps='1'
commit firewall
commit flux
X
sed -i '/# flux-tzwatch/d' /etc/crontabs/root; echo '*/5 * * * * /usr/libexec/flux/tz-watch # flux-tzwatch' >> /etc/crontabs/root; /etc/init.d/cron restart; /etc/init.d/firewall reload`,
    60_000
  );
  const snap = ubus<{ ok?: boolean | number; id?: string }>(GW, 'flux.snapshot', 'create', {});
  expect(Boolean(snap.ok ?? snap.id), 'a snapshot is there').toBe(true);
  const settings = uciFlat(GW);
  const alerts0 = JSON.stringify(ubus(GW, 'flux.alerts', 'get', {}));
  const files = () =>
    sh(GW, "cd /etc/flux; find . -type f ! -path './history/*' ! -name '*.tmp' -exec md5sum {} + | sort -k2");
  const cron = () => sh(GW, 'cat /etc/crontabs/root').split('\n');
  const files0 = files();
  const cron0 = cron();
  sh(GW, `apk add --upgrade ${NAMES.join(' ')} 2>&1 | tail -5`, 240_000);
  expect(fluxVersion(GW)).toBe(to);
  expect(await waitFor(() => trySh(GW, 'ubus call flux.mesh status >/dev/null && echo up') === 'up', 60_000)).toBe(
    true
  );
  settingsKept(GW, settings);
  expect(uciChanges(GW)).toBe('');
  proof('SW-08', 'from an older version to this one the settings files keep their content', 'Gateway');

  expect(sh(GW, 'ls /etc/uci-defaults | grep -i flux; true'), 'no script is left').toBe('');
  const cron1 = cron();
  expect(
    cron1.filter((l) => l.includes('# flux-tzwatch')),
    'the watcher now runs every minute, once'
  ).toEqual(['* * * * * /usr/libexec/flux/tz-watch # flux-tzwatch']);
  expect(cron1.filter((l) => l.includes('# flux-autochan')).length).toBeLessThanOrEqual(1);
  proof('SW-08', 'the start-up scripts ran once and are gone', 'Gateway');

  for (const l of cron0.filter((x) => !/# flux-(tzwatch|autochan)/.test(x))) expect(cron1).toContain(l);
  for (const l of files0.split('\n').filter((x) => /snapshots|alerts\.secret|mesh-/.test(x)))
    expect(files().split('\n')).toContain(l);
  const list = JSON.stringify(ubus(GW, 'flux.snapshot', 'list', {}));
  if (snap.id) expect(list).toContain(snap.id);
  const nft = sh(GW, 'nft list ruleset');
  expect(nft, 'the schedule is loaded').toContain(`Parental: HIL ${mac}`);
  expect(nft, 'the speed limit is loaded').toContain(`dl_${mac.replace(/:/g, '')}`);
  expect(JSON.stringify(ubus(GW, 'flux.alerts', 'get', {})), 'the alert channels').toBe(alerts0);
  proof('SW-08', 'old schedules, alerts, limits and snapshots are still there and work', 'Gateway');

  const conf = configSnapshot(GW);
  const files1 = files();
  sh(GW, `apk fix --reinstall ${NAMES.join(' ')} 2>&1 | tail -5`, 240_000);
  expect(await waitFor(() => trySh(GW, 'ubus call flux.mesh status >/dev/null && echo up') === 'up', 60_000)).toBe(
    true
  );
  expect(fluxVersion(GW)).toBe(to);
  expect(changedConfigs(conf, configSnapshot(GW))).toEqual([]);
  expect(cron()).toEqual(cron1);
  expect(files()).toBe(files1);
  proof('SW-08', 'a second update of the same version changes nothing', 'Gateway');
});

test('@mutate @risky @oldfluxpair PK0 BCN-09 an access point with a Flux from before pairing', async ({ page }) => {
  test.setTimeout(2_400_000);
  const both: Role[] = ['Gateway', 'Adopted AP'];
  const old = oldestBelow(from);
  test.skip(!old, `HIL_FLUX_PKGS has no version older than ${from}`);
  expect(uciGet(AP, 'flux.mesh.mode'), 'R2 is adopted').toBe('adopt');
  installOldFlux(AP, old);
  expect(await waitFor(() => node()?.paired === 'old', 120_000, 5000), `Flux ${old} is from before pairing`).toBe(true);
  const wifi = () => sh(AP, 'md5sum < /etc/config/wireless');
  const wifi0 = wifi();
  await signIn(page, GW);
  await openRoute(page, 'mesh-wi-fi');
  await openRoute(page, 'beacons');
  const mine = main(page).locator('tr').filter({ hasText: AP });
  const chip = mine.getByText('Not paired', { exact: true });
  await expect(chip).toBeVisible({ timeout: 90_000 });
  await expect(chip).toHaveAttribute('title', /update Flux/);
  passed(
    'PK0',
    'an access point with a Flux from before pairing is listed as Not paired with the hint to update',
    ...both
  );
  await page.waitForTimeout(40_000);
  expect(wifi()).toBe(wifi0);
  passed('PK0', 'its wireless settings are untouched', ...both);

  await openSoftware(page);
  await expect(row(page, AP)).toContainText(old, { timeout: 60_000 });
  await expect(row(page, AP)).toContainText(to);
  passed('BCN-09', 'an access point with an older Flux is listed with its version and Update is offered', ...both);

  const rest = ['network', 'dhcp', 'firewall', 'system', 'dropbear', 'uhttpd', 'rpcd'];
  const own = uciFlat(AP, rest);
  const ssid = 'FluxHIL-old';
  await openBand(page, '2.4 GHz');
  await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).first().fill(ssid);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 8000);
  await keepChanges(page, 150_000);
  await openRoute(page, 'beacons');
  if (!(await clickIfShown(mine.getByRole('button', { name: 'Sync now' }), 20_000))) {
    await signInToAp(page);
    await openRoute(page, 'beacons');
    await mine.getByRole('button', { name: 'Sync now' }).click({ timeout: 60_000 });
  }
  await useGatewayPassword(page, 10_000);
  expect(await waitFor(() => runningAps(AP).includes(ssid), 180_000, 4000), 'the new name is on air').toBe(true);
  for (const radio of ['radio0', 'radio1'])
    for (const o of ['ssid', 'key', 'encryption'])
      expect(
        uciGet(AP, `${mainWifi(AP, radio)}.${o}`) === uciGet(GW, `${mainWifi(GW, radio)}.${o}`),
        `${radio} ${o}`
      ).toBe(true);
  for (const phy of ['phy0', 'phy1'] as const) expect(onAir(AP, phy), `${phy} on air`).not.toBeNull();
  passed('BCN-09', "Sync Wi-Fi works with it: names and keys are the Gateway's, its radios are on air", ...both);
  expect(diffFlat(own, uciFlat(AP, rest))).toEqual({ added: [], removed: [], changed: [] });
  expect(uciChanges(AP)).toBe('');
  passed('BCN-09', 'settings the older version does not know do no harm: its other settings stay unchanged', ...both);

  const id = uciGet(AP, 'flux.mesh.join_id');
  await openSoftware(page);
  await row(page, AP).getByRole('button', { name: 'Update', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Sign in and continue' }), 8000);
  await updateNow(page).click({ timeout: 60_000 });
  expect(await waitFor(() => fluxVersion(AP) === to, 300_000, 5000)).toBe(true);
  await openRoute(page, 'beacons');
  expect(await waitFor(() => node()?.paired === 'yes', 180_000, 5000), 'paired by itself').toBe(true);
  await expect(mine).toContainText('In sync', { timeout: 90_000 });
  expect(uciGet(AP, 'flux.mesh.join_id'), 'the same membership').toBe(id);
  passed('BCN-09', 'after the update the access point is paired and in sync without a new join', ...both);
});
