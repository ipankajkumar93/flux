// Wi-Fi & Mesh > Wi-Fi Schedule on the Gateway (R1): a quiet-hours schedule for the 2.4 GHz SSID whose
// window covers the router's current time. The router's own runner (cron `# flux-wifisched`, every
// minute) takes phy0-ap0 down; the row says "Off now". Removing the schedule brings it back and the
// runner removes its cron line; flux and crontab end as they began. R2 is not mirrored.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { COLUMN, DUT, ON_AP, PEER, rowId, expectColumn, gwHasAdoptedAp } from './lib/dut';
import { chooseTime, clock } from './lib/clock';
import { WIFISCHED_CRON_LINE } from '../../src/lib/wifiSchedule';

test.beforeAll(expectColumn);

// The 2.4 GHz SSID is whatever the router runs (the Gateway's on an Adopted AP, its own on a Monitored AP).
let SSID = '';
const IF = 'phy0-ap0';
const main = (page: Page) => page.locator('.main');
const ifUp = () => (Number(trySh(DUT, `cat /sys/class/net/${IF}/flags`) ?? '0') & 1) === 1;
const cron = () => trySh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true') ?? '';
const hhmm = (d: Date) => `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;

let flux0 = '';
let cron0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  SSID = uciGet(DUT, 'wireless.default_radio0.ssid');
  flux0 = sh(DUT, 'uci export flux');
  cron0 = cron();
  expect(ifUp(), `${IF} up at the start`).toBe(true);
});
test.afterAll(() => {
  if (sh(DUT, 'uci export flux') !== flux0) {
    console.log('W6 afterAll: restoring flux + crontab, bringing the SSID back');
    sh(DUT, `uci import flux <<'EOF'\n${flux0}\nEOF\nuci commit flux; true`);
  }
  if (cron() !== cron0)
    sh(DUT, `printf '%s' '${cron0.replace(/'/g, "'\\''")}' > /etc/crontabs/root; /etc/init.d/cron restart; true`);
  if (!ifUp()) sh(DUT, `ip link set ${IF} up; rm -f /tmp/flux-wifisched.state; true`);
});

// An Adopted AP follows the Gateway: no schedules are made there. One from before the adoption still runs, so it stays
// in sight and can be removed.
const adopted = COLUMN === 'adopted';
async function takeOver(page: Page, from: string, to: string): Promise<void> {
  sh(
    DUT,
    `uci set flux.hil_old=wifisched; uci set flux.hil_old.ssid='${SSID}'; uci set flux.hil_old.enabled=1
for d in mon tue wed thu fri sat sun; do uci add_list flux.hil_old.days=$d; done
uci set flux.hil_old.off_from=${from}; uci set flux.hil_old.off_to=${to}; uci commit flux
echo '${WIFISCHED_CRON_LINE}' >> /etc/crontabs/root; /etc/init.d/cron restart`
  );
  await openRoute(page, 'wi-fi-schedule');
  await expect(main(page)).toContainText('Managed by Gateway', { timeout: 30_000 });
  await expect(main(page).getByRole('link', { name: `Open the Gateway (${PEER})` })).toBeVisible();
  await expect(main(page).locator('.ws-row')).toHaveCount(1);
  for (const name of ['Add schedule', 'Edit']) await expect(main(page).getByRole('button', { name })).toHaveCount(0);
  proof('W6-ADP', 'the page says that the Gateway sets the schedules, links to it and offers no new one');
}

async function makeSchedule(page: Page, from: string, to: string): Promise<void> {
  await openRoute(page, 'wi-fi-schedule');
  await main(page).getByRole('button', { name: 'Add schedule' }).click();
  const picker = main(page)
    .locator('details.ws-multi summary, details summary')
    .filter({ hasText: new RegExp(`FluxHIL|network|${SSID.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) })
    .first();
  if ((await picker.innerText()).trim() !== SSID) {
    await picker.click();
    for (const cb of await main(page).locator('.ws-multi-opt input').all())
      await cb.uncheck({ force: true }).catch(() => {});
    await main(page).getByRole('checkbox', { name: SSID, exact: true }).check({ force: true });
  }
  // With one network in all, choosing it reads "All 1 networks".
  await expect(picker).toHaveText(new RegExp(`^(${SSID.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|All 1 networks)$`));
  // Only a Gateway with Adopted APs offers the mirror option.
  if (!ON_AP && gwHasAdoptedAp())
    await main(page).getByRole('checkbox', { name: 'Also on adopted access points' }).uncheck({ force: true });
  await main(page).getByRole('button', { name: 'Every day' }).click();
  await chooseTime(clock(main(page), 'Off at'), from);
  await chooseTime(clock(main(page), 'Back on at'), to);
  await main(page).getByRole('button', { name: 'Save', exact: true }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: 'Save schedule' }), 5000);
  await expect(page.locator('.toast').filter({ hasText: 'Wi-Fi schedule saved.' }).first()).toBeVisible({
    timeout: 60_000
  });
}

test(`@mutate @w6 ${rowId('W6')} Wi-Fi Schedule: quiet hours now → runner takes the SSID down; removed → back up; byte-exact`, async ({
  page
}) => {
  test.setTimeout(600_000);
  // The router keeps UTC (no zone set in the lab); its local time is what the runner compares.
  const tz = sh(DUT, 'date +%z').trim();
  expect(tz, 'router clock in UTC (window math below)').toBe('+0000');
  const now = new Date(Number(sh(DUT, 'date +%s')) * 1000);
  const from = hhmm(new Date(now.getTime() - 60_000));
  const to = hhmm(new Date(now.getTime() + 8 * 60_000));
  await signIn(page, DUT);
  if (adopted) await takeOver(page, from, to);
  else await makeSchedule(page, from, to);
  expect(uciChanges(DUT), 'nothing staged').toBe('');

  const sec = sh(DUT, 'uci show flux | grep "=wifisched$" | cut -d= -f1').trim();
  console.log(`W6 window ${from}–${to} UTC; uci: ${sh(DUT, `uci show ${sec}`).replace(/\n/g, ' | ')}`);
  expect(sh(DUT, `uci show ${sec}`)).toContain(SSID);
  expect(cron(), 'runner scheduled every minute').toMatch(/^\* \* \* \* \* .*# flux-wifisched$/m);

  expect(await waitFor(() => !ifUp(), 150_000, 5000), `${IF} taken down by the runner`).toBe(true);
  expect(sh(DUT, 'cat /tmp/flux-wifisched.state'), 'runner state records it').toContain(IF);
  if (adopted) proof('W6-ADP', 'an older schedule of its own is listed and still runs');
  else proof(rowId('W6'), 'saved for the hours around now: the router takes the network down by itself');
  await page.reload();
  await expect(main(page).getByText('Off now').first()).toBeVisible({ timeout: 30_000 });
  proof(rowId('W6'), 'after a reload the row says Off now');

  // Remove: the SSID comes back within a minute and the runner removes its cron line.
  await main(page).getByRole('button', { name: 'Remove', exact: true }).first().click();
  await page.getByRole('dialog', { name: 'Remove Wi-Fi schedule?' }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Wi-Fi schedule removed.' }).first()).toBeVisible({
    timeout: 60_000
  });
  expect(await waitFor(() => ifUp(), 150_000, 5000), `${IF} up again`).toBe(true);
  expect(await waitFor(() => !/flux-wifisched/.test(cron()), 150_000, 5000), 'cron line removed by the runner').toBe(
    true
  );
  proof(rowId('W6'), 'removed: the network is back and the router keeps no job for it');
  expect(cron(), 'crontab as before').toBe(cron0);
  expect(sh(DUT, 'uci export flux'), 'flux byte-exact').toBe(flux0);
  proof(rowId('W6'), 'settings and jobs as before at the end');
});
