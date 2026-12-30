// FIRM-06, FIRM-08: the router is really flashed through the page, with "keep settings", once with internet afterwards
// and once without. HIL_FW_IMG names the image; it must hold the same OpenWrt build as the router has now, so that
// lib/rescue.ts can put every file back at the end. `@rescue` puts the last copy back when a run was cut off.
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn, uplinkOf } from './lib/dut';
import { firmwareImage } from './lib/firmware';
import { proof } from './lib/proof';
import {
  bootId,
  hasInternet,
  installedNames,
  lastRescue,
  nextBoot,
  rebuild,
  takeRescue,
  type Rescue
} from './lib/rescue';
import { AP, changedConfigs, configSnapshot, runningAps, sh, shIn, trySh, ubus, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.beforeAll(expectColumn);
const main = (page: Page) => page.locator('.main');
const PASSWORD = 'Hil-flash-7319';
const pairedNow = () =>
  ubus<{ nodes: { ip: string; paired?: string }[] }>(DUT, 'flux.mesh', 'nodes').nodes.find((n) => n.ip === AP)
    ?.paired === 'yes' && ubus<{ state: string }>(AP, 'flux.mesh', 'check_gateway').state === 'member';
const report = () => {
  const text = trySh(DUT, 'cat /etc/flux/heal-report.json 2>/dev/null');
  return text ? (JSON.parse(text) as { ts: number; status: string; reinstalled: string[]; errors: string[] }) : null;
};
const worldNames = (world: string) =>
  world
    .split('\n')
    .filter(Boolean)
    .map((l) => /^[a-z0-9][a-z0-9.+_-]*/i.exec(l)![0]);
let kept: Rescue | undefined;

async function flash(page: Page): Promise<string> {
  const { path } = firmwareImage();
  const before = bootId(DUT);
  await openRoute(page, 'firmware-backup');
  await main(page).getByLabel('Firmware image').setInputFiles(path);
  await main(page).getByRole('button', { name: 'Upload & verify' }).click();
  const go = main(page).getByRole('button', { name: 'Flash now…' });
  await expect(go).toBeVisible({ timeout: 300_000 });
  await expect(main(page).locator('.form-row').filter({ hasText: 'Keep settings' }).locator('input')).toBeChecked();
  await go.click();
  const ask = page.getByRole('dialog', { name: 'Flash this firmware?' });
  await expect(ask).toContainText('Your settings are kept');
  await ask.getByRole('button', { name: 'Flash now' }).click();
  await nextBoot(DUT, before, 12);
  return before;
}

test.beforeEach(() => {
  test.skip(ON_AP, 'Gateway row');
});
test.afterEach(async () => {
  test.setTimeout(3_600_000);
  if (kept) await rebuild(kept);
  kept = undefined;
});

test('@mutate @risky @flashkeep FIRM-06 flash with "keep settings": the router and its packages are as before', async ({
  page
}) => {
  test.setTimeout(3_600_000);
  firmwareImage();
  expect(hasInternet(DUT), 'internet for the packages').toBe(true);
  expect(pairedNow(), 'paired before').toBe(true);
  kept = takeRescue(DUT);
  shIn(DUT, 'passwd root >/dev/null 2>&1', `${PASSWORD}\n${PASSWORD}\n`);
  const shadow = sh(DUT, "grep '^root:' /etc/shadow");
  const configs = configSnapshot(DUT);
  const names = installedNames(DUT);
  const keys = sh(DUT, 'md5sum /etc/flux/mesh-keys.json /etc/flux/mesh-peers.json');
  const boot = sh(DUT, 'date +%s');
  await signIn(page, DUT, '', PASSWORD);
  await flash(page);

  expect(changedConfigs(configs, configSnapshot(DUT)), '/etc/config right after the first start').toEqual([]);
  proof('FIRM-06', 'the router starts the new image with its settings byte-identical');

  expect(
    await waitFor(() => report()?.status === 'ok' && report()!.ts > Number(boot), 1_200_000, 10_000),
    'restored'
  ).toBe(true);
  expect(
    names.filter((n) => !installedNames(DUT).includes(n)),
    'packages that are missing now'
  ).toEqual([]);
  expect(worldNames(sh(DUT, 'cat /etc/apk/world')).sort(), 'wanted by name').toEqual(worldNames(kept!.world).sort());
  proof('FIRM-06', 'Flux and the packages installed before are back by themselves');

  // A new tab: the old one still runs the program from before the flash.
  const fresh = await page.context().newPage();
  await signIn(fresh, DUT, '', PASSWORD);
  expect(sh(DUT, "grep '^root:' /etc/shadow") === shadow, 'the same password').toBe(true);
  proof('FIRM-06', 'password and sign-in work as before');
  await openRoute(fresh, 'firmware-backup');
  const panel = main(fresh)
    .locator('.panel')
    .filter({ has: fresh.getByRole('heading', { name: 'Post-upgrade restore report' }) });
  await expect(panel).toContainText('Complete');
  const back = report()!.reinstalled;
  expect(
    back.some((n) => n.startsWith('flux')),
    'Flux itself was installed again'
  ).toBe(true);
  for (const n of back) await expect(panel).toContainText(n);
  proof('FIRM-06', 'the restore report on the page names what was installed again');

  expect(await waitFor(() => runningAps(DUT) === kept!.aps, 180_000, 5000), 'the same networks on air').toBe(true);
  expect(sh(DUT, 'md5sum /etc/flux/mesh-keys.json /etc/flux/mesh-peers.json')).toBe(keys);
  expect(await waitFor(pairedNow, 180_000, 5000), 'both routers know each other').toBe(true);
  await openRoute(fresh, 'beacons');
  const row = main(fresh).locator('tr').filter({ hasText: AP });
  await expect(row).toContainText('Adopted AP', { timeout: 120_000 });
  await expect(row).not.toContainText('Not paired');
  proof('FIRM-06', 'Wi-Fi is on air, the access point is still paired');
});

test('@mutate @risky @flashoffline FIRM-08 no internet after the flash: Flux waits and comes back with the internet', async ({
  page
}) => {
  test.setTimeout(3_600_000);
  const up = uplinkOf(DUT).iface;
  expect(up, 'the way to the internet').toMatch(/^\w+$/);
  firmwareImage();
  kept = takeRescue(DUT);
  const files = configSnapshot(DUT);
  const network = sh(DUT, 'uci export network');
  // Kept in the settings, so the line is still "unplugged" when the new image starts.
  sh(DUT, `uci set network.${up}.auto=0; uci commit network; ifdown ${up}`);
  expect(await waitFor(() => !hasInternet(DUT), 60_000), 'no internet').toBe(true);
  const start = Number(sh(DUT, 'date +%s'));
  await signIn(page, DUT);
  await flash(page);

  expect(hasInternet(DUT), 'still no internet').toBe(false);
  expect(trySh(DUT, 'apk info -e flux >/dev/null && echo there || echo missing'), 'the image has no Flux').toBe(
    'missing'
  );
  const web = (path: string) =>
    page.request.get(`https://${DUT}${path}`, { ignoreHTTPSErrors: true }).then(
      (r) => r.status(),
      () => 0
    );
  await expect.poll(() => web('/cgi-bin/luci/'), { timeout: 180_000 }).toBeGreaterThanOrEqual(200);
  const luci = await page.request.get(`https://${DUT}/cgi-bin/luci/`, { ignoreHTTPSErrors: true });
  expect(await luci.text(), 'the sign-in page of LuCI').toContain('luci_username');
  expect(await waitFor(() => runningAps(DUT) === kept!.aps, 180_000, 5000), 'Wi-Fi as before').toBe(true);
  // It tries for about ten minutes, then writes down that the feeds do not answer.
  expect(await waitFor(() => (report()?.ts ?? 0) > start, 1_200_000, 15_000), 'Flux reports').toBe(true);
  expect(report()!.status).toBe('failed');
  const fresh = await page.context().newPage();
  await signIn(fresh, DUT);
  await openRoute(fresh, 'firmware-backup');
  const panel = main(fresh)
    .locator('.panel')
    .filter({ has: fresh.getByRole('heading', { name: 'Post-upgrade restore report' }) });
  await expect(panel).toContainText('Needs attention');
  await expect(panel).toContainText('Still missing:');
  await expect(panel).toContainText('Could not reach package feeds');
  proof('FIRM-08', 'without internet the router and LuCI work; Flux says or logs that it waits');

  // Only the line comes back; nobody calls Flux.
  sh(DUT, `uci -q delete network.${up}.auto; uci commit network; ubus call network reload; ifup ${up}`);
  expect(await waitFor(() => hasInternet(DUT), 180_000, 5000), 'internet').toBe(true);
  expect(await waitFor(() => report()?.status === 'ok', 900_000, 10_000), 'restored by itself').toBe(true);
  for (const n of ['flux', 'flux-full', 'flux-mesh']) expect(installedNames(DUT)).toContain(n);
  await fresh.reload();
  await signIn(fresh, DUT);
  await expect(main(fresh)).toBeVisible();
  proof('FIRM-08', 'when the internet is back Flux returns by itself');
  // `network` was edited by this test: its content counts, not the bytes.
  expect(changedConfigs(files, configSnapshot(DUT)).filter((f) => f !== 'network')).toEqual([]);
  expect(sh(DUT, 'uci export network')).toBe(network);
  expect(sh(DUT, "grep -c '^root:' /etc/shadow")).toBe('1');
  proof('FIRM-08', 'the settings are as before');
});

test('@rescue put the last rescue copy back (only after a run that was cut off)', () => {
  test.skip(process.env.HIL_RESCUE !== '1', 'HIL_RESCUE=1');
  kept = lastRescue(DUT);
});
