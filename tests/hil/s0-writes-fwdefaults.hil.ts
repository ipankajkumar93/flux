// Network > Firewall & Offload > Performance & Hardening on the Gateway (R1): each toggle checked in
// uci firewall.@defaults[0] AND in the ruleset fw4 actually loaded (nft list ruleset), then put back
// to the same meaning (fw4 reads the old `syn_flood` alias; Flux writes the one current name).
// HIL_COLUMN=monitored re-runs it on R2 (F5-MON; tests/hil/lib/dut.ts): same toggles, checked in R2's uci and
// R2's loaded ruleset; R2's own ping goes out through lan via R1. Flux applies these defaults WITHOUT a
// rollback timer (saveDefaults → firewallApply(false)); none of them changes a zone policy, so the lan
// management path stays open, and R2 SSH + Flux are checked after each Apply. On an AP the file is then put
// back byte-exact (the old `syn_flood` alias Flux replaced) and that is asserted. Adopted: Managed by Gateway.
import { test, expect, type Page } from '@playwright/test';
import { sh, uciEquivalent, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { DUT, ON_AP, rowId, expectColumn } from './lib/dut';
import { skipAdopted, expectDutReachable, expectFw4Loaded, restoreFirewall, awaitDutBack } from './lib/fwcol';
import { proof } from './lib/proof';

skipAdopted();
test.beforeAll(expectColumn);
let fw0 = '';
test.afterAll(async () => {
  if (!ON_AP) return;
  await awaitDutBack();
  if (fw0 && sh(DUT, 'uci export firewall') !== fw0) {
    console.log(`${rowId('F5')} afterAll: firewall differs; re-importing the start state`);
    restoreFirewall(DUT, fw0);
  }
});

const D = 'firewall.@defaults[0]';
const nft = () => sh(DUT, 'nft list ruleset');
// fw4 always keeps a "Prevent NAT leakage" invalid drop on masq zones and may keep an empty
// syn_flood chain: look at what the settings switch on (the global invalid drop, the jump, the flow add).
const hasInvalidDrop = (r: string) =>
  /ct state vmap \{[^}]*invalid : drop/.test(r) ||
  r.split('\n').some((l) => /ct state invalid .*drop/.test(l) && !/NAT leakage/.test(l));
const hasSynFlood = (r: string) => /jump syn_flood/.test(r);
const hasFlowtable = (r: string) => /flow add @ft/.test(r);

async function hardening(page: Page) {
  await openRoute(page, 'firewall-offload');
  const p = page
    .locator('.main .panel')
    .filter({ has: page.getByRole('heading', { name: 'Performance & Hardening' }) });
  await expect(p).toBeVisible({ timeout: 30_000 });
  return p;
}
async function apply(page: Page, p: Awaited<ReturnType<typeof hardening>>) {
  await p.getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(
    page.locator('[role="dialog"][aria-labelledby="ca-title"]').getByRole('button', { name: /^Keep/ }),
    15_000
  );
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
  expectDutReachable('defaults applied');
}

test(`@mutate @s0w ${rowId('F5')} Firewall defaults: drop invalid / SYN-flood / software offload reach the nft ruleset; back again`, async ({
  page
}) => {
  test.setTimeout(420_000);
  expectFw4Loaded();
  fw0 = sh(DUT, 'uci export firewall');
  const r0 = nft();
  const start = { synFlood: hasSynFlood(r0), invalid: hasInvalidDrop(r0), flow: hasFlowtable(r0) };
  console.log(`${rowId('F5')} start:`, JSON.stringify(start), sh(DUT, `uci show ${D}`).replace(/\n/g, ' | '));
  expect(uciChanges(DUT)).toBe('');
  await signIn(page, DUT);
  let p = await hardening(page);
  const box = (name: string) => p.getByRole('checkbox', { name });
  await box('Drop invalid packets').setChecked(!start.invalid, { force: true });
  await box('SYN-flood protection').setChecked(!start.synFlood, { force: true });
  await box('Software Flow Offloading').setChecked(!start.flow, { force: true });
  await apply(page, p);
  expect([
    uciGet(DUT, `${D}.drop_invalid`),
    uciGet(DUT, `${D}.synflood_protect`),
    uciGet(DUT, `${D}.flow_offloading`)
  ]).toEqual([start.invalid ? '0' : '1', start.synFlood ? '0' : '1', start.flow ? '0' : '1']);
  expect(uciGet(DUT, `${D}.syn_flood`), 'old alias removed (one value)').toBe('');
  const r1 = nft();
  expect(
    { synFlood: hasSynFlood(r1), invalid: hasInvalidDrop(r1), flow: hasFlowtable(r1) },
    'fw4 loaded the flipped settings'
  ).toEqual({ synFlood: !start.synFlood, invalid: !start.invalid, flow: !start.flow });
  expect(sh(DUT, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok || echo down').trim(), 'router still online').toBe(
    'ok'
  );
  // UI after reload.
  await page.reload();
  p = await hardening(page);
  await expect(box('Drop invalid packets')).toBeChecked({ checked: !start.invalid });
  // Back.
  await box('Drop invalid packets').setChecked(start.invalid, { force: true });
  await box('SYN-flood protection').setChecked(start.synFlood, { force: true });
  await box('Software Flow Offloading').setChecked(start.flow, { force: true });
  await apply(page, p);
  const r2 = nft();
  expect(
    { synFlood: hasSynFlood(r2), invalid: hasInvalidDrop(r2), flow: hasFlowtable(r2) },
    'ruleset back to the start'
  ).toEqual(start);
  proof(rowId('F5'), 'Drop invalid packets is in the live rules and goes with it off');
  proof(rowId('F5'), 'SYN-flood protection too');
  proof(rowId('F5'), 'software offloading makes a flow table, off removes it');
  expect(
    sh(DUT, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok || echo down'),
    'online again with the first settings'
  ).toBe('ok');
  proof(rowId('F5'), 'the internet works in each state');
  console.log(`${rowId('F5')} end:`, sh(DUT, `uci show ${D}`).replace(/\n/g, ' | '));
  if (ON_AP) {
    if (sh(DUT, 'uci export firewall') !== fw0) restoreFirewall(DUT, fw0);
    expect(sh(DUT, 'uci export firewall'), 'R2 firewall byte-exact').toBe(fw0);
    expect(uciChanges(DUT), 'nothing staged').toBe('');
    expect(
      hasSynFlood(nft()) === start.synFlood &&
        hasInvalidDrop(nft()) === start.invalid &&
        hasFlowtable(nft()) === start.flow,
      'ruleset as at the start after restore'
    ).toBe(true);
    expectDutReachable('after restore');
  } else
    expect(
      uciEquivalent(
        sh(DUT, 'uci export firewall').replace(/synflood_protect/g, 'syn_flood'),
        fw0.replace(/synflood_protect/g, 'syn_flood')
      ),
      'the same values as before'
    ).toBe(true);
  proof(rowId('F5'), 'settings as before');
});
