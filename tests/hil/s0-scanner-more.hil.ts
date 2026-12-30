// Channel Scanner: a scan while a device is joined (SCAN-04) and the names that neighbours may have (SCAN-05).
import { test, expect, type Page } from '@playwright/test';
import { putBoth, takeBoth, type Both } from './lib/both';
import { changeReply } from './lib/changeReply';
import { COLUMN, DUT, PEER, apBssidOf, expectColumn } from './lib/dut';
import { dropNeighbour } from './lib/airLoad';
import { dropClients, joinClient, neighbour } from './lib/guests';
import { proof } from './lib/proof';
import { sh, trySh, uciGet, waitFor } from './lib/router';
import { netsUp, writeNets } from './lib/testNets';
import { openRoute, sidewaysOverflow, signIn, watchErrors } from './lib/ui';

test.beforeAll(() => expectColumn());

const main = (page: Page) => page.locator('.main');
const rescan = (page: Page) => main(page).getByRole('button', { name: 'Rescan', exact: true });
const rows = (page: Page) => main(page).locator('table.clients tbody tr');
const NONE = 'No nearby networks found on this band.';
const CLIENT_IP = '192.168.1.241';

async function openScanner(page: Page): Promise<void> {
  await signIn(page, DUT);
  await openRoute(page, 'channel-scanner');
  await expect(rescan(page), 'the first scan is done').toBeEnabled({ timeout: 120_000 });
}
async function scanAgain(page: Page): Promise<void> {
  await rescan(page).click();
  await expect(main(page).getByRole('button', { name: 'Scanning…' })).toBeDisabled();
  await expect(rescan(page)).toBeEnabled({ timeout: 120_000 });
}

test(`@scanmore SCAN-04 Rescan with a joined client: it stays, a short pause at most (${COLUMN})`, async ({ page }) => {
  test.setTimeout(600_000);
  const ssid = uciGet(DUT, 'wireless.default_radio0.ssid');
  expect(sh(DUT, `grep -c ' ${CLIENT_IP} ' /tmp/dhcp.leases 2>/dev/null; true`) || '0', 'test address free').toBe('0');
  await openScanner(page);
  const errors = watchErrors(page);
  try {
    const c = joinClient(
      PEER,
      1,
      'phy0',
      apBssidOf(DUT, ssid),
      ssid,
      uciGet(DUT, 'wireless.default_radio0.key'),
      '192.168.1'
    );
    // The way to the client is the Wi-Fi of the router that scans; its answers may take the cable.
    neighbour(DUT, 'NEWNEIGH', { dev: 'br-lan', dst: CLIENT_IP, lladdr: c.mac });
    const dev = sh(
      DUT,
      `for d in $(iw dev | awk '/Interface/{print $2}'); do iw dev $d station get ${c.mac} >/dev/null 2>&1 && echo $d; done; true`
    );
    expect(dev, 'the client is on the 2.4 GHz radio').toMatch(/^phy0-ap\d+$/);
    const joinedFor = () =>
      Number(/connected time:\s*(\d+)/.exec(sh(DUT, `iw dev ${dev} station get ${c.mac}`))?.[1] ?? -1);
    const t0 = joinedFor();
    expect(t0).toBeGreaterThan(0);
    const at0 = Date.now();
    sh(DUT, `(ping -i 1 -W 2 -c 100000 ${CLIENT_IP} > /tmp/hilping.log 2>&1 & echo $! > /tmp/hilping.pid)`);
    const answers = () => Number(sh(DUT, `grep -c 'seq=' /tmp/hilping.log; true`));
    expect(await waitFor(() => answers() > 3, 20_000), 'traffic runs').toBe(true);

    await scanAgain(page);
    await scanAgain(page);
    const listed = await rows(page).count();
    sh(DUT, 'sleep 3; kill -INT $(cat /tmp/hilping.pid); sleep 1');
    const seqs = sh(DUT, `sed -n 's/.*seq=\\([0-9]*\\).* time=\\([0-9]*\\).*/\\1 \\2/p' /tmp/hilping.log`)
      .split('\n')
      .map((l) => l.split(' ').map(Number) as [number, number]);
    const passed = (Date.now() - at0) / 1000;
    expect(joinedFor() - t0, 'one single connection the whole time').toBeGreaterThan(passed - 10);
    proof('SCAN-04', 'a client stays joined during Rescan');

    let gap = 0;
    for (let i = 1; i < seqs.length; i++) gap = Math.max(gap, seqs[i]![0] - seqs[i - 1]![0]);
    const slow = Math.max(...seqs.map((s) => s[1])) / 1000;
    console.log(`SCAN-04 ${COLUMN}: longest gap ${gap.toFixed(1)} s, slowest answer ${slow} s, ${seqs.length} answers`);
    expect(gap, 'seconds without an answer').toBeLessThanOrEqual(5);
    expect(slow, 'slowest answer').toBeLessThanOrEqual(5);
    proof('SCAN-04', 'its traffic pauses for a few seconds at most');

    expect(listed, 'networks in the list').toBeGreaterThan(0);
    await expect(main(page).getByText(NONE)).toHaveCount(0);
    await expect(main(page).locator('.u-c-crit-text')).toHaveCount(0);
    expect(errors).toEqual([]);
    proof('SCAN-04', 'Rescan twice in a row: the list is there, without an error');
  } finally {
    trySh(DUT, `kill $(cat /tmp/hilping.pid 2>/dev/null) 2>/dev/null; rm -f /tmp/hilping.pid /tmp/hilping.log; true`);
    dropNeighbour(DUT, CLIENT_IP);
    dropClients(PEER);
  }

  const emptied = await changeReply(page, 'iwinfo', 'scan', () => ({ results: [] }));
  await scanAgain(page);
  expect(emptied(), 'both radios answered with an empty list').toBeGreaterThanOrEqual(2);
  await expect(main(page).getByText(NONE).first()).toBeVisible();
  await expect(main(page).locator('.u-c-crit-text')).toHaveCount(0);
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(main(page).getByRole('heading', { name: 'Nearby networks (0)' })).toBeVisible();
  proof('SCAN-04', 'a scan without results says so and is no error');
});

test('@mutate @scanmore SCAN-05 hidden, long, quoted and hostile names of neighbours', async ({ page }) => {
  test.skip(COLUMN !== 'gw', 'Gateway row');
  test.setTimeout(600_000);
  const NAMES = {
    hil_emoji: '📡 Hil 🛰️',
    hil_long: 'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
    hil_quote: `Hil "a" 'b' \\ ; $x`,
    hil_html: '<img src=x onerror=hil=1>'
  };
  const before: Both = takeBoth();
  try {
    writeNets(PEER, [
      ...Object.entries(NAMES).map(([id, ssid]) => ({ id, radio: 'radio0', ssid, key: 'hil-Names-5521' })),
      { id: 'hil_hide', radio: 'radio0', ssid: 'FluxHIL-hidden', key: 'hil-Names-5521', opts: { hidden: '1' } }
    ]);
    const bssid = await netsUp(PEER, [...Object.keys(NAMES), 'hil_hide']);
    await openScanner(page);
    const row = (id: string) => rows(page).filter({ hasText: new RegExp(bssid[id]!, 'i') });
    // One scan can miss a beacon.
    for (let i = 0; i < 4; i++) {
      let all = true;
      for (const id of Object.keys(bssid)) if (!(await row(id).count())) all = false;
      if (all) break;
      await scanAgain(page);
    }
    const name = (id: string) => row(id).locator('td').first();
    await expect(name('hil_hide')).toHaveText('(hidden)');
    proof('SCAN-05', 'a hidden network is listed as (hidden)');
    for (const id of ['hil_emoji', 'hil_long', 'hil_quote'] as const)
      expect(await name(id).textContent(), id).toBe(NAMES[id]);
    proof('SCAN-05', 'names with emoji, 32 bytes and quotes are shown as they are');
    proof('SHELL-18', 'network name with quotes and emoji in the Scanner');

    expect(await name('hil_html').textContent()).toBe(NAMES.hil_html);
    await expect(page.locator('.main img[src="x"]')).toHaveCount(0);
    expect(await page.evaluate(() => 'hil' in window), 'nothing ran').toBe(false);
    proof('SCAN-05', 'a name with HTML is shown as text and runs nothing');

    for (const width of [320, 375, 1024, 1440]) {
      await page.setViewportSize({ width, height: 848 });
      await expect(main(page).getByText(NAMES.hil_long).and(page.locator(':visible')).first()).toBeVisible();
      expect(await sidewaysOverflow(page), `${width} px wide`).toBeLessThanOrEqual(0);
    }
    proof('SCAN-05', 'names have no effect on the page width');
  } finally {
    putBoth(before);
  }
});
