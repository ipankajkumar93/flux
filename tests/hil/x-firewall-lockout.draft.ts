// FW-01: zone changes that lock the owner out or take the internet from the LAN. The Gateway takes them back by itself
// after Flux's countdown; if that fails, it puts the saved firewall back after eight minutes (lib/timedRestore.ts).
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, expectColumn } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { said } from './lib/forwards';
import { openFirewall } from './lib/fwRules';
import { fluxAlive } from './lib/fwcol';
import { proof } from './lib/proof';
import { armWayBack, callOffWayBack } from './lib/timedRestore';
import { changedConfigs, configSnapshot, reachable, sh, trySh, uciChanges, waitFor } from './lib/router';
import { confirmPending, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway row');
const main = (page: Page) => page.locator('.main');
let before: Both;
test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
  armWayBack(DUT, ['/etc/config/firewall'], 480);
});
test.afterEach(async () => {
  test.setTimeout(1_200_000);
  expect(await waitFor(() => reachable(DUT), 600_000, 5000), 'the Gateway answers SSH').toBe(true);
  callOffWayBack(DUT);
  putBoth(before);
  sh(DUT, 'fw4 -q reload');
});

const peerOnline = () => trySh(PEER, 'ping -c 2 -W 2 1.1.1.1 >/dev/null 2>&1 && echo ok', 20_000) === 'ok';
const firewall = () => sh(DUT, 'cat /etc/config/firewall');
const risk = /(lose|lock|cut|block|no longer|cannot|stop).{0,120}(router|Flux|page|access|internet|devices)/i;

test('@mutate @risky @fwlock FW-01 Changes that lock out: a warning first, and the router takes them back', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  const fw0 = firewall();
  expect(peerOnline(), 'the LAN has internet before').toBe(true);
  await signIn(page, DUT);
  await openFirewall(page);
  const problems: string[] = [];
  /** Presses `act`; the first thing that follows must be a warning with nothing written. True = it can be applied. */
  const warned = async (what: string, act: () => Promise<void>): Promise<boolean> => {
    await act();
    await expect
      .poll(async () => (await said(page)) !== '' || (await confirmPending(page)), { timeout: 60_000 })
      .toBe(true);
    if (await confirmPending(page)) {
      problems.push(`${what}: applied without a warning before it`);
      return true;
    }
    const text = await said(page);
    expect(firewall(), 'nothing written while it asks').toBe(fw0);
    if (risk.test(text)) proof('FW-01', what);
    else problems.push(`${what}: the text does not say what is lost: "${text.slice(0, 200)}"`);
    const go = page.getByRole('dialog').getByRole('button', { name: /^(Apply|Continue|Remove)/ });
    if (!(await go.isVisible())) return false; // refused outright
    await go.click();
    await expect.poll(() => confirmPending(page), { timeout: 60_000 }).toBe(true);
    return true;
  };

  // The LAN loses the internet; the router itself stays reachable.
  const lost = await warned('LAN to internet removed: a warning first', () =>
    main(page).getByRole('button', { name: 'Remove forwarding lan → wan', exact: true }).click()
  );
  if (lost) {
    expect(await waitFor(() => !peerOnline(), 40_000, 3000), 'the LAN is offline while it counts').toBe(true);
    expect(
      await waitFor(() => changedConfigs(before[DUT]!, configSnapshot(DUT)).length === 0, 240_000, 5000),
      'taken back'
    ).toBe(true);
    expect(callOffWayBack(DUT), 'by the countdown of Flux, not by the safety net').toBe(true);
    armWayBack(DUT, ['/etc/config/firewall'], 480);
    proof('FW-01', 'not confirmed: the router takes it back by itself');
  }
  expect(await waitFor(peerOnline, 60_000, 3000), 'the LAN is online').toBe(true);
  await page.reload();
  await openFirewall(page);

  // The LAN may not talk to the router any more. Keep is never pressed: an open connection of this browser would live on.
  const locked = await warned('incoming LAN set to refuse: a warning or a refusal first', async () => {
    await main(page).getByRole('combobox', { name: 'lan incoming', exact: true }).selectOption('REJECT');
    await main(page)
      .locator('.tbl-desktop tbody tr')
      .filter({ has: page.getByRole('combobox', { name: 'lan incoming', exact: true }) })
      .getByRole('button', { name: 'Apply', exact: true })
      .click();
  });
  if (locked) {
    expect(await waitFor(() => !reachable(DUT), 40_000, 2000), 'new connections to the router are refused').toBe(true);
    // The connection this browser holds open still works, new ones do not: the window must not call that reachable.
    await page.waitForTimeout(15_000);
    if (!(await page.locator('.probe.bad').isVisible()))
      problems.push(`the window calls the router reachable: "${await page.locator('.probe').innerText()}"`);
    expect(await waitFor(() => reachable(DUT), 240_000, 4000), 'the router is back').toBe(true);
    expect(callOffWayBack(DUT), 'by the countdown of Flux, not by the safety net').toBe(true);
    expect(firewall(), 'the file as before').toBe(fw0);
    proof('FW-01', 'not confirmed: the router takes it back by itself');
  } else expect(lost, 'at least one of the two changes was taken back by the countdown').toBe(true);
  expect(await waitFor(() => fluxAlive(DUT) && reachable(DUT), 60_000), 'page and SSH').toBe(true);
  proof('FW-01', 'the page and SSH answer again after it');
  expect(await waitFor(peerOnline, 60_000, 3000)).toBe(true);
  expect(sh(DUT, "nft list chain inet fw4 forward_lan | grep -c 'accept_to_wan'")).not.toBe('0');
  proof('FW-01', 'no LAN device has lost the internet for good');
  expect(problems).toEqual([]);
});
