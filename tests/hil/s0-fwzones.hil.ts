// Network & Security > Firewall & Offload, zones and forwardings on the Gateway (R1). Every change goes
// through the rollback timer (Keep) and is checked in fw4's generated nft ruleset; wan outgoing DROP is
// also checked by the router's own ping. Then everything is put back; firewall is byte-exact.
// HIL_COLUMN=monitored re-runs it on R2 (FZ1-MON; tests/hil/lib/dut.ts). R2 is a Wired AP: its wan zone
// has no live device (wan/wan6 disabled) and its uplink is lan via R1, so the zone chains are checked in
// R2's ruleset, but wan outgoing DROP must NOT cut R2 off (its traffic never leaves through wan). lan
// input/forward are never touched (management path); R2 SSH + Flux are checked after every Keep.
// Adopted: the page is Managed by Gateway (skipped).
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, ON_AP, rowId, expectColumn } from './lib/dut';
import { skipAdopted, expectDutReachable, expectFw4Loaded, keepIfReachable, awaitDutBack } from './lib/fwcol';
import { proof } from './lib/proof';

skipAdopted();
test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const chain = (c: string) => trySh(DUT, `nft list chain inet fw4 ${c}`) ?? '';
const online = () => /[1-9] packets received/.test(trySh(DUT, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');
// fw4 renders the zone forwarding as `jump accept_to_lan comment "!fw4: Accept wan to lan forwarding"`
// (the stock IPSec/ISAKMP rules also jump to accept_to_lan, with a match, so match the comment).
const bareFwd = () =>
  /^\s*jump accept_to_lan comment "!fw4: Accept wan to lan forwarding"$/m.test(chain('forward_wan'));
const zoneRow = (page: Page, z: string) =>
  main(page)
    .locator('.tbl-desktop tbody tr')
    .filter({ has: page.getByRole('combobox', { name: `${z} incoming`, exact: true }) });

let fw0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  expectFw4Loaded();
  fw0 = sh(DUT, 'uci export firewall');
  expect(online(), ON_AP ? 'R2 online (through R1)' : 'R1 online').toBe(true);
});
test.afterAll(async () => {
  await awaitDutBack();
  if (sh(DUT, 'uci export firewall') !== fw0) {
    console.log(`${rowId('FZ1')} afterAll: restoring firewall`);
    sh(DUT, `uci import firewall <<'EOF'\n${fw0}\nEOF\nuci commit firewall; fw4 reload; true`);
  }
});

async function setZone(
  page: Page,
  z: string,
  vals: Partial<Record<'incoming' | 'outgoing' | 'forward', string>>,
  masq?: boolean
) {
  for (const [k, v] of Object.entries(vals))
    await main(page)
      .getByRole('combobox', { name: `${z} ${k}`, exact: true })
      .selectOption(v!);
  if (masq !== undefined) {
    const t = main(page).getByRole('checkbox', { name: `${z} NAT (masquerade)`, exact: true });
    if ((await t.isChecked()) !== masq) await t.click({ force: true });
  }
  await zoneRow(page, z).getByRole('button', { name: 'Apply', exact: true }).click();
  await keepIfReachable(page, 120_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
  expectDutReachable(`${z} zone kept`);
}

test(`@mutate @fz1 ${rowId('FZ1')} Firewall zones policies + NAT + zone forwarding → fw4 nft ruleset; byte-exact`, async ({
  page
}) => {
  test.setTimeout(900_000);
  const w = sh(DUT, 'uci show firewall | sed -n "s/^firewall\\.\\(@zone\\[[0-9]\\]\\)\\.name=.wan.$/\\1/p"').trim();
  const l = sh(DUT, 'uci show firewall | sed -n "s/^firewall\\.\\(@zone\\[[0-9]\\]\\)\\.name=.lan.$/\\1/p"').trim();
  const p0 = {
    input: sh(DUT, `uci get firewall.${w}.input`),
    forward: sh(DUT, `uci get firewall.${w}.forward`),
    output: sh(DUT, `uci get firewall.${w}.output`)
  };
  const other = (p: string) => (p === 'DROP' ? 'REJECT' : 'DROP');
  await signIn(page, DUT);
  await openRoute(page, 'firewall-offload');

  // 1. wan incoming and forward to the other refusing policy.
  const inc = other(p0.input),
    fwd = other(p0.forward);
  await setZone(page, 'wan', { incoming: inc, forward: fwd });
  expect(sh(DUT, `uci get firewall.${w}.input`)).toBe(inc);
  expect(sh(DUT, `uci get firewall.${w}.forward`)).toBe(fwd);
  expect(
    await waitFor(() => chain('input_wan').includes(`jump ${inc.toLowerCase()}_from_wan`), 30_000),
    `input_wan → ${inc}`
  ).toBe(true);
  expect(chain('forward_wan')).toContain(`jump ${fwd.toLowerCase()}_to_wan`);
  expect(online(), 'still online (outgoing untouched)').toBe(true);

  // 2. wan outgoing DROP: the router itself can no longer reach the internet; then back.
  // On an AP the uplink is lan (wan has no device), so the DROP is in the ruleset but R2 stays online.
  await setZone(page, 'wan', { outgoing: 'DROP' });
  expect(await waitFor(() => chain('output_wan').includes('jump drop_to_wan'), 30_000), 'output_wan → DROP').toBe(true);
  if (ON_AP) expect(online(), 'R2 still online: its uplink is lan, not wan').toBe(true);
  else expect(online(), 'router ping blocked by outgoing DROP').toBe(false);
  if (ON_AP)
    proof('FZ1-MON', 'outgoing of the unused internet zone refused: the access point stays online and reachable');
  else proof('FZ1', 'outgoing refused: the router itself cannot ping outside');
  await setZone(page, 'wan', { incoming: p0.input, forward: p0.forward, outgoing: p0.output });
  expect(await waitFor(() => chain('output_wan').includes(`jump ${p0.output.toLowerCase()}_to_wan`), 30_000)).toBe(
    true
  );
  expect(await waitFor(() => online(), 30_000), 'online again').toBe(true);
  proof(rowId('FZ1'), 'incoming, forward and outgoing of a zone change the live rules');

  // 3. lan NAT on → srcnat_lan masquerades; off again.
  await setZone(page, 'lan', {}, true);
  expect(sh(DUT, `uci get firewall.${l}.masq`)).toBe('1');
  expect(await waitFor(() => /masquerade/.test(chain('srcnat_lan')), 30_000), 'srcnat_lan masquerade').toBe(true);
  await setZone(page, 'lan', {}, false);
  expect(await waitFor(() => !/masquerade/.test(chain('srcnat_lan')), 30_000), 'lan masquerade gone').toBe(true);
  proof(rowId('FZ1'), 'NAT on a zone is in the live rules');

  // 4. Zone forwarding wan → lan: accept_to_lan in forward_wan; removed right away.
  expect(bareFwd(), 'no bare wan → lan forwarding before').toBe(false);
  await main(page).getByRole('combobox', { name: 'Forward from zone' }).selectOption('wan');
  await main(page).getByRole('combobox', { name: 'Forward to zone' }).selectOption('lan');
  await main(page).getByRole('button', { name: '+ Allow forwarding' }).click();
  await keepIfReachable(page, 120_000);
  const added = await waitFor(() => uciChanges(DUT) === '' && bareFwd(), 60_000);
  if (!added)
    console.log(
      `${rowId('FZ1')} after add:\n${sh(DUT, 'uci show firewall | grep forwarding; true')}\n-- forward_wan:\n${chain('forward_wan')}`
    );
  expect(added, 'forward_wan → accept_to_lan').toBe(true);
  expectDutReachable('forwarding wan → lan kept');
  await main(page).getByRole('button', { name: 'Remove forwarding wan → lan', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove with rollback timer' }).click();
  await keepIfReachable(page, 120_000);
  const gone = await waitFor(() => uciChanges(DUT) === '' && !bareFwd(), 60_000);
  if (!gone)
    console.log(
      `${rowId('FZ1')} after remove:\n${sh(DUT, 'uci show firewall | grep forwarding; echo "-- changes"; uci changes; true')}\n${uciChanges(DUT)}\n-- forward_wan:\n${chain('forward_wan')}\n-- toasts: ${(await page.locator('.toast').allInnerTexts()).join(' | ')}\n-- chips: ${(await main(page).locator('.chip').allInnerTexts()).join(' | ')}`
    );
  expect(gone, 'forwarding gone').toBe(true);
  proof(rowId('FZ1'), 'a forwarding between zones is added and removed');
  expectDutReachable('forwarding removed');

  // HW-23 fixed: NAT off removes `masq` again, so the file is exactly as it was.
  expect(sh(DUT, 'uci export firewall'), 'firewall byte-exact').toBe(fw0);
  proof(rowId('FZ1'), 'settings as before');
});
