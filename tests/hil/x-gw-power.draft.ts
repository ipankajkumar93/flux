// Power cut of the Gateway with "Save usage totals across reboots" on (USE-03): the kernel stops at once, nothing is
// stopped or saved properly. The totals may lose what came after the last saved copy, not more. The settings are packed
// first (lib/wayBack.ts); the owner's own usage databases are copied to the storage of the router and put back.
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { bootId, hasInternet, nextBoot } from './lib/rescue';
import { sh, trySh, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { packRouter, unpackRouter } from './lib/wayBack';

test.skip(ON_AP, 'Gateway rows');
const KEEP = '/etc/flux/usage';
const OWNER = '/root/.hil-usage';
const main = (page: Page) => page.locator('.main');
interface Vnstat {
  interfaces: { name: string; traffic: { total: { rx: number } } }[];
}
/** Bytes received in all, for each interface vnstat watches. */
const totals = (): Record<string, number> =>
  Object.fromEntries(
    (JSON.parse(sh(DUT, 'vnstat --json')) as Vnstat).interfaces.map((i) => [i.name, i.traffic.total.rx])
  );
const uplink = () => sh(DUT, "ip route show default | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p' | head -1").trim();
const load = (bytes: number) =>
  sh(DUT, `uclient-fetch -q -O /dev/null "https://speed.cloudflare.com/__down?bytes=${bytes}"`, 90_000);
/** vnstat writes what it has counted when it stops. */
const flush = () => sh(DUT, '/etc/init.d/vnstat restart; sleep 4', 60_000);

test.beforeAll(() => expectColumn());
test.beforeEach(async () => {
  test.setTimeout(1_800_000);
  expect(sh(DUT, 'apk info -e vnstat2 nlbwmon; true').split('\n').sort()).toEqual(['nlbwmon', 'vnstat2']);
  expect(hasInternet(DUT)).toBe(true);
  await packRouter(DUT, 28);
  sh(DUT, '/etc/init.d/vnstat stop; /etc/init.d/nlbwmon stop; sleep 3; true', 60_000);
  sh(
    DUT,
    `[ ! -e ${OWNER} ] || exit 1; umask 077; mkdir -p ${OWNER}; for d in vnstat nlbwmon; do [ ! -d /var/lib/$d ] || cp -a /var/lib/$d ${OWNER}/; done; [ ! -d ${KEEP} ] || cp -a ${KEEP} ${OWNER}/keep; sync; /etc/init.d/vnstat start; /etc/init.d/nlbwmon start; true`,
    60_000
  );
});
test.afterEach(async () => {
  test.setTimeout(1_800_000);
  await unpackRouter(DUT);
  sh(
    DUT,
    `[ -d ${OWNER} ] || exit 0; /etc/init.d/vnstat stop; /etc/init.d/nlbwmon stop; sleep 3
for d in vnstat nlbwmon; do [ ! -d ${OWNER}/$d ] || { rm -rf /var/lib/$d; cp -a ${OWNER}/$d /var/lib/$d; }; done
rm -rf ${KEEP}; [ ! -d ${OWNER}/keep ] || cp -a ${OWNER}/keep ${KEEP}
rm -rf ${OWNER}; /etc/init.d/vnstat start; /etc/init.d/nlbwmon start; true`,
    90_000
  );
  expect(
    await waitFor(() => trySh(DUT, 'pidof vnstatd >/dev/null && pidof nlbwmon >/dev/null && echo ok') === 'ok', 30_000)
  ).toBe(true);
});

test('@mutate @risky @powercut USE-03 Power cut: only what came after the last saved copy is lost', async ({
  page
}) => {
  const dev = uplink();
  sh(
    DUT,
    `uci -q get vnstat.@vnstat[0].interface | grep -qw '${dev}' || { uci add_list vnstat.@vnstat[0].interface='${dev}'; uci commit vnstat; /etc/init.d/vnstat restart; }`
  );
  await page.waitForTimeout(25_000);
  load(30_000_000);
  await page.waitForTimeout(8000);
  await signIn(page, DUT);
  await openRoute(page, 'usage-history');
  const box = main(page).getByRole('checkbox', { name: 'Save usage totals across reboots' });
  if (await box.isChecked()) {
    await box.uncheck({ force: true });
    expect(await waitFor(() => uciGet(DUT, 'flux.usage.persist') !== '1', 60_000)).toBe(true);
  }
  await box.check({ force: true });
  await expect(page.locator('.toast').filter({ hasText: 'saved to storage' }).first()).toBeVisible({ timeout: 90_000 });
  flush();
  // The very command of the schedule, now instead of in some hours.
  const line = sh(
    DUT,
    "sed -n 's/^\\([^ ]* [^ ]*\\) \\* \\* \\* \\(.*usage-save save.*\\) # flux-usage$/\\1|\\2/p' /etc/crontabs/root"
  );
  const [when, command] = line.split('|') as [string, string];
  expect(when, 'saved every 6 hours').toMatch(/^\d+ \*\/6$/);
  sh(DUT, `env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /bin/sh -c '${command}'; sync`, 60_000);
  const saved = totals()[dev] ?? 0;
  expect(saved, 'real traffic counted').toBeGreaterThan(25_000_000);
  load(20_000_000);
  await page.waitForTimeout(8000);
  flush();
  const last = totals()[dev] ?? 0;
  expect(last - saved, 'traffic after the copy').toBeGreaterThan(18_000_000);

  const boot = bootId(DUT);
  trySh(DUT, 'echo 1 > /proc/sys/kernel/sysrq; echo b > /proc/sysrq-trigger', 8000);
  await page.close();
  await nextBoot(DUT, boot);
  expect(await waitFor(() => trySh(DUT, 'pidof vnstatd >/dev/null && echo ok') === 'ok', 120_000)).toBe(true);
  await new Promise((r) => setTimeout(r, 10_000));
  const after = totals()[dev] ?? 0;
  console.log(`USE-03 saved ${saved}, at the cut ${last}, after ${after}`);
  expect(after, 'everything up to the saved copy is there').toBeGreaterThanOrEqual(saved);
  expect(sh(DUT, 'ls /var/lib/nlbwmon'), "the devices' totals too").toMatch(/\.db/);
  expect(trySh(DUT, 'pidof nlbwmon')).toBeTruthy();
  proof('USE-03', 'power cut with it on: at most one save interval is lost');
});
