// P1 Security > Parental Controls on the Gateway (R1), device = the lab laptop (wired, LAN):
// Pause / Resume, Block / Unblock, an overnight Mon-Fri bedtime schedule (two fw4 rules: evenings on
// Mon-Fri, mornings on Tue-Sat), and an upload bandwidth limit (flux bw_limit + nft). Each step is
// checked in UCI and in the live nft ruleset, waits for Flux's own "done" toast (sent only after the
// apply is confirmed), and the end state is firewall + flux byte-exact as before.
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';
import { chooseTime, clock, expectClock } from './lib/clock';

const MAC = '80:CA:52:FD:54:6B';
/** The name Flux shows for the laptop: whatever it is called on this network right now. */
let NAME = '';
const laptopIp = () => sh(GW, `awk 'tolower($2) == "${MAC.toLowerCase()}" { print $3 }' /tmp/dhcp.leases`).trim();
const main = (page: Page) => page.locator('.main');
const fwRules = () => sh(GW, `uci show firewall | grep -iE "src_mac='?${MAC}" | cut -d. -f2 | sort -u; true`).split('\n').filter(Boolean);
const ruleText = () => sh(GW, `for s in $(uci show firewall | grep -iE "src_mac='?${MAC}" | cut -d. -f2 | sort -u); do uci show firewall.$s; done; true`);
const nftHasMac = () => sh(GW, 'nft list ruleset').toLowerCase().includes(MAC.toLowerCase());

let fw0 = '';
let flux0 = '';
test.beforeAll(() => {
  expect(uciChanges(GW), 'start clean').toBe('');
  fw0 = sh(GW, 'uci export firewall');
  flux0 = sh(GW, 'uci export flux');
  expect(fwRules(), 'laptop has no limits yet').toEqual([]);
});
test.afterAll(() => {
  if (sh(GW, 'uci export firewall') !== fw0 || sh(GW, 'uci export flux') !== flux0) {
    console.log('P1 afterAll: restoring firewall + flux from the start copy');
    sh(GW, `cat > /tmp/hil-p1-fw <<'EOF'\n${fw0}\nEOF\ncat > /tmp/hil-p1-flux <<'EOF'\n${flux0}\nEOF\nuci import firewall < /tmp/hil-p1-fw; uci import flux < /tmp/hil-p1-flux; uci commit; rm -f /tmp/hil-p1-*; fw4 reload; true`);
  }
});

async function done(page: Page, text: string) {
  await expect(page.locator('.toast').filter({ hasText: text }).first(), `"${text}"`).toBeVisible({ timeout: 150_000 });
  expect(await waitFor(() => uciChanges(GW) === '', 30_000), 'nothing left staged').toBe(true);
  await expect(page.locator('.toast').filter({ hasText: text })).toHaveCount(0, { timeout: 20_000 });
}

test('@mutate @p1 P1 Parental: pause, block, overnight schedule, upload limit → fw4/flux + nft; all removed byte-exact', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await openRoute(page, 'parental-controls');
  NAME ||= (await main(page).locator('.devrow2').filter({ hasText: laptopIp() }).locator('b').first().innerText()).trim();
  await main(page).getByRole('button', { name: new RegExp(`^${NAME} `) }).first().click();
  const btn = (n: string) => main(page).getByRole('button', { name: n, exact: true });

  // Pause → one rule "Parental Pause: <name>" lan→wan REJECT on the MAC; live in nft. Resume → gone.
  await btn('Pause Internet').click();
  await done(page, `Paused ${NAME}`);
  const pause = ruleText();
  expect(pause).toContain(`name='Parental Pause: ${NAME}'`);
  expect(pause).toMatch(/dest='wan'/);
  expect(pause).toMatch(/target='(REJECT|DROP)'/);
  expect(nftHasMac(), 'pause is live in nft').toBe(true);
  await btn('Resume Internet').click();
  await done(page, 'Resumed');
  expect(fwRules()).toEqual([]);
  expect(nftHasMac()).toBe(false);
  proof('P1', 'Pause and Resume of one device by its card');

  // Block → Flux block rule; Unblock → gone.
  await btn('Block Internet').click();
  await done(page, `${NAME} blocked`);
  expect(fwRules().length, 'a block rule').toBe(1);
  expect(nftHasMac(), 'block is live in nft').toBe(true);
  await btn('Unblock Internet').click();
  await done(page, `${NAME} unblocked`);
  proof('P1', 'Block and Unblock');
  expect(fwRules()).toEqual([]);

  // Schedule 22:30 → 06:45, Mon-Fri: evening rule on Mon-Fri, morning rule on Tue-Sat (C-61).
  // The card is locked until the save before it has finished.
  await expect(main(page).getByRole('checkbox', { name: 'Enable parental schedule' })).toBeEnabled({ timeout: 30_000 });
  await main(page).getByRole('checkbox', { name: 'Enable parental schedule' }).check({ force: true });
  for (const d of ['Sat', 'Sun']) await btn(d).click();
  const hours = [clock(main(page), 'Blocked from'), clock(main(page), 'Blocked until')] as const;
  await chooseTime(hours[0], '22:30');
  await chooseTime(hours[1], '06:45');
  await btn('Save schedule').click();
  await done(page, 'Schedule saved');
  const sched = ruleText();
  console.log('P1 schedule rules:\n' + sched);
  expect(fwRules().length, 'overnight = two rules').toBe(2);
  expect(sched).toMatch(/name='Parental: [^'(]+'[\s\S]*?start_time='22:30(:00)?'[\s\S]*?stop_time='23:59:59'/);
  expect(sched).toMatch(/weekdays='Mon Tue Wed Thu Fri'/);
  expect(sched).toContain(`name='Parental: ${NAME} (part 2)'`);
  expect(sched).toMatch(/start_time='00:00:00'/);
  expect(sched).toMatch(/stop_time='06:45(:00)?'/);
  expect(sched).toMatch(/weekdays='Tue Wed Thu Fri Sat'/);
  proof('P1', 'a schedule over midnight on five days: two rules, the mornings one day later');
  const nft = sh(GW, 'nft list ruleset');
  expect(nft.toLowerCase(), 'schedule is in nft').toContain(MAC.toLowerCase());
  expect(nft, 'nft: evening window on Mon-Fri').toMatch(/meta hour "22:30"-"23:59:59" meta day \{ "Monday", "Tuesday", "Wednesday", "Thursday", "Friday" \}/);
  expect(nft, 'nft: morning window on Tue-Sat').toMatch(/meta hour "00:00"-"06:45" meta day \{ "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday" \}/);
  proof('P1', 'the live rules carry these hours and days');
  // The page reads it back after reload.
  await page.reload();
  await main(page).getByRole('button', { name: new RegExp(`^${NAME} `) }).first().click();
  await expectClock(hours[0], '22:30');
  await expectClock(hours[1], '06:45');
  await expect(btn('Sat')).toHaveAttribute('aria-pressed', 'false');
  await main(page).getByRole('checkbox', { name: 'Enable parental schedule' }).uncheck({ force: true });
  await btn('Save schedule').click();
  await done(page, 'Parental schedule turned off');
  expect(fwRules()).toEqual([]);

  // Upload limit 5 Mbps (no reservation needed for upload) → flux bw_limit + nft; Remove → gone.
  await main(page).getByRole('checkbox', { name: 'Enable bandwidth limit' }).check({ force: true });
  await main(page).getByRole('spinbutton', { name: 'Upload (Mbps)' }).fill('5');
  await main(page).getByRole('button', { name: 'Save', exact: true }).click();
  await done(page, `Bandwidth limit saved for ${NAME}`);
  const bw = sh(GW, `uci show flux | grep -iA0 "${MAC}" ; uci show flux | grep -E "bw_limit|up_mbps|down_mbps"; true`);
  console.log('P1 flux bw:\n' + bw);
  expect(bw).toMatch(/up_mbps='5'/);
  const nftBw = sh(GW, 'nft list ruleset');
  expect(nftBw.toLowerCase(), 'limit is in nft').toContain(MAC.toLowerCase());
  expect(nftBw, 'nft rate limit ≈ 5 Mbit/s').toMatch(/limit rate over (5 mbytes|625 kbytes|5000 kbits|\d+ [km]?bytes)\/second/i);
  await main(page).getByRole('button', { name: 'Remove', exact: true }).click();
  await done(page, `Bandwidth limit removed for ${NAME}`);
  expect(nftHasMac(), 'nothing for the laptop in nft').toBe(false);
  proof('P1', 'an upload limit is in the live rules and Remove takes it out');

  expect(sh(GW, 'uci export firewall'), 'firewall byte-exact').toBe(fw0);
  expect(sh(GW, 'uci export flux'), 'flux byte-exact').toBe(flux0);
  proof('P1', 'firewall and flux settings as before');
});
