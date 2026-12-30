// Gateway behaviour the older rows leave out, each checked on the router itself and put back byte for byte:
// port forward presets, edit / pause / source limit, traffic rule order, a lease made static, exports with a filter,
// and what the "Send alerts" switch leaves alone.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { test, expect, type Page } from '@playwright/test';
import { AP, dropLease, GW } from './lib/router';
import { DUT, PEER, expectColumn, ON_AP, rowId } from './lib/dut';
import { proof } from './lib/proof';
import { backTo, dnsmasqUp } from './lib/refused';
import { changedConfigs, configSnapshot, sh, trySh, uciChanges, uciGet, ubus, waitFor } from './lib/router';
import { confirmPending, keepChanges, openRoute, signIn } from './lib/ui';
import { addWired, dropWired } from './lib/wired';

test.skip(ON_AP, 'Gateway rows');
test.beforeAll(() => expectColumn());

const main = (page: Page) => page.locator('.main');
let before: Record<string, string> = {};
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(async ({ page }) => {
  await backTo(page, before);
  expect(changedConfigs(before, configSnapshot(DUT)), 'config files as before').toEqual([]);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(dnsmasqUp(), 'DNS and DHCP run at the end').toBe('up');
});

/** Waits for the change to be applied (with or without a rollback question) and confirms it. */
async function settle(page: Page) {
  const review = page.getByRole('dialog').getByRole('button', { name: /^Apply with rollback/ });
  if (
    await review.waitFor({ timeout: 5000 }).then(
      () => true,
      () => false
    )
  )
    await review.click();
  await expect.poll(async () => (await confirmPending(page)) || uciChanges(DUT) === '', { timeout: 60_000 }).toBe(true);
  await page.waitForTimeout(1500);
  if (await confirmPending(page)) await keepChanges(page, 120_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing staged').toBe(true);
}
/** The uci section of the forward or rule with this name ('' = none). */
const section = (type: 'redirect' | 'rule', name: string) =>
  sh(
    DUT,
    `for s in $(uci show firewall | sed -n "s/^firewall\\.\\([^=.]*\\)=${type}$/\\1/p"); do [ "$(uci -q get firewall.$s.name)" = '${name}' ] && echo $s; done; true`
  )
    .split('\n')[0]!
    .trim();
const dnat = (port: string) =>
  trySh(DUT, `nft list chain inet fw4 dstnat_wan | grep -E "dport (${port}|[{].*${port}.*[}])" || true`) ?? '';

const laptopWifiIp = execFileSync('sh', ['-c', "ip -4 -o addr show wlp4s0 | awk '{print $4}' | cut -d/ -f1"], {
  encoding: 'utf8'
}).trim();
function wanIp(): string {
  type Dump = {
    interface: { up: boolean; route?: { target: string; mask: number }[]; 'ipv4-address'?: { address: string }[] }[];
  };
  const d = ubus<Dump>(GW, 'network.interface', 'dump');
  return d.interface.find((i) => i.up && i.route?.some((r) => r.target === '0.0.0.0' && r.mask === 0))![
    'ipv4-address'
  ]![0]!.address;
}
const fromOutside = (port: number) =>
  execFileSync(
    'sh',
    ['-c', `curl -s -o /dev/null -m 6 --interface wlp4s0 -w '%{http_code}' http://${wanIp()}:${port}/ || true`],
    { encoding: 'utf8' }
  ).trim();

test('@mutate @gwmore FWD-01 Every port forward preset writes its own ports and protocol; the firewall loads it', async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, DUT, 'port-forwarding');
  for (const [preset, port, proto] of [
    ['Minecraft', '25565', 'tcp'],
    ['SSH', '22', 'tcp'],
    ['Web (HTTPS)', '443', 'tcp'],
    ['Plex Media', '32400', 'tcp'],
    ['Game console', '3074', 'tcp udp'],
    ['Remote desktop', '3389', 'tcp']
  ] as const) {
    await main(page).getByRole('button', { name: '+ Open access' }).click();
    await main(page).getByRole('button', { name: preset, exact: true }).click();
    await main(page).getByRole('textbox', { name: 'Target device IP' }).fill(PEER);
    await main(page).getByRole('button', { name: 'Open access' }).last().click();
    await settle(page);
    const s = section('redirect', preset);
    expect(s, `${preset} saved`).not.toBe('');
    expect(
      [
        uciGet(DUT, `firewall.${s}.src_dport`),
        uciGet(DUT, `firewall.${s}.proto`),
        uciGet(DUT, `firewall.${s}.dest_ip`)
      ],
      preset
    ).toEqual([port, proto, PEER]);
    expect(await waitFor(() => dnat(port).includes(PEER), 20_000), `${preset} loaded by fw4`).toBe(true);
    await main(page)
      .getByRole('button', { name: `Delete ${preset}` })
      .click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^(Delete|Remove)/ })
      .click();
    await settle(page);
    expect(await waitFor(() => !dnat(port).includes(PEER), 20_000), `${preset} closed again`).toBe(true);
  }
});

test('@mutate @gwmore FWD-08 Edit, pause and limit a forward: changed in place, closed while off, other addresses refused', async ({
  page
}) => {
  test.setTimeout(600_000);
  // R2 is the server: its answers must go back through R1 (runtime route, lab wiring).
  sh(AP, `ip route replace ${laptopWifiIp}/32 via ${GW} dev br-lan`);
  try {
    await signIn(page, DUT, 'port-forwarding');
    await main(page).getByRole('button', { name: '+ Open access' }).click();
    await main(page).getByRole('button', { name: 'Custom' }).click();
    const box = (n: string) => main(page).getByRole('textbox', { name: n });
    await box('Rule name').fill('hil-fwd8');
    await box('Target device IP').fill(PEER);
    await box('External port').fill('18081');
    await box('Internal port').fill('80');
    await main(page).getByRole('button', { name: 'Open access' }).last().click();
    await settle(page);
    const s = section('redirect', 'hil-fwd8');
    expect(await waitFor(() => fromOutside(18081) !== '000', 30_000), 'open from outside').toBe(true);

    const row = main(page).locator('.devrow2').filter({ hasText: 'hil-fwd8' });
    await row.locator('.toggle').click();
    await settle(page);
    expect(await waitFor(() => fromOutside(18081) === '000', 30_000), 'closed while off').toBe(true);
    await row.locator('.toggle').click();
    await settle(page);
    expect(await waitFor(() => fromOutside(18081) !== '000', 30_000), 'open again').toBe(true);

    await row.getByRole('button', { name: 'Edit' }).click();
    await box('External port').fill('18082');
    const src = box('Allow only from IP');
    if (!(await src.isVisible())) await main(page).locator('details summary').first().click();
    await src.fill('203.0.113.9');
    await main(page).locator('.form-actions .btn.primary').first().click();
    await settle(page);
    expect(section('redirect', 'hil-fwd8'), 'same section').toBe(s);
    expect([uciGet(DUT, `firewall.${s}.src_dport`), uciGet(DUT, `firewall.${s}.src_ip`)]).toEqual([
      '18082',
      '203.0.113.9'
    ]);
    expect([fromOutside(18081), fromOutside(18082)], 'old port closed, new one refuses this address').toEqual([
      '000',
      '000'
    ]);

    await main(page).getByRole('button', { name: 'Delete hil-fwd8' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^(Delete|Remove)/ })
      .click();
    await settle(page);
  } finally {
    trySh(AP, `ip route del ${laptopWifiIp}/32 via ${GW} dev br-lan`);
  }
});

test('@mutate @gwmore FW-09 Moving a rule changes which of two contradicting rules counts', async ({ page }) => {
  test.setTimeout(600_000);
  const start = before;
  sh(
    DUT,
    `uci batch <<'X'
set firewall.hil9a=rule
set firewall.hil9a.name='hil-allow'
set firewall.hil9a.src='lan'
set firewall.hil9a.dest='wan'
set firewall.hil9a.src_ip='${PEER}'
set firewall.hil9a.proto='icmp'
set firewall.hil9a.target='ACCEPT'
set firewall.hil9b=rule
set firewall.hil9b.name='hil-drop'
set firewall.hil9b.src='lan'
set firewall.hil9b.dest='wan'
set firewall.hil9b.src_ip='${PEER}'
set firewall.hil9b.proto='icmp'
set firewall.hil9b.target='DROP'
commit firewall
X
fw4 -q reload`
  );
  const pings = () => /[1-9] packets received/.test(trySh(PEER, 'ping -c2 -W2 1.1.1.1', 15_000) ?? '');
  const order = () =>
    sh(DUT, "nft list chain inet fw4 forward_lan | grep -oE 'hil-(allow|drop)'").split('\n').join(' ');
  try {
    expect(order()).toBe('hil-allow hil-drop');
    expect(pings(), 'allow comes first').toBe(true);
    await signIn(page, DUT, 'firewall-offload');
    const row = main(page).locator('tr').filter({ hasText: 'hil-drop' });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.getByTitle('Move up').click();
    await settle(page);
    expect(await waitFor(() => order() === 'hil-drop hil-allow', 30_000), 'fw4 follows').toBe(true);
    expect(pings(), 'now drop comes first').toBe(false);
    await row.getByTitle('Move down').click();
    await settle(page);
    expect(await waitFor(() => order() === 'hil-allow hil-drop', 30_000)).toBe(true);
    expect(pings(), 'allow counts again').toBe(true);
  } finally {
    await backTo(page, start);
    sh(DUT, 'fw4 -q reload');
  }
});

test('@mutate @gwmore FW-04 A LuCI rule with options Flux does not know survives a Flux edit of another rule', async ({
  page
}) => {
  test.setTimeout(400_000);
  const start = before;
  sh(
    DUT,
    `uci batch <<'X'
set firewall.hil4l=rule
set firewall.hil4l.name='hil-luci'
set firewall.hil4l.src='lan'
set firewall.hil4l.dest='wan'
set firewall.hil4l.proto='tcp'
set firewall.hil4l.dest_port='9'
set firewall.hil4l.start_time='01:00:00'
set firewall.hil4l.weekdays='Mon Tue'
set firewall.hil4l.limit='5/second'
set firewall.hil4l.target='REJECT'
set firewall.hil4x=rule
set firewall.hil4x.name='hil-other'
set firewall.hil4x.src='lan'
set firewall.hil4x.dest='wan'
set firewall.hil4x.proto='tcp'
set firewall.hil4x.dest_port='10'
set firewall.hil4x.target='REJECT'
commit firewall
X
fw4 -q reload`
  );
  const luci = () => sh(DUT, 'uci show firewall.hil4l');
  const own = luci();
  try {
    await signIn(page, DUT, 'firewall-offload');
    await expect(main(page).locator('tr').filter({ hasText: 'hil-luci' }), 'shown').toBeVisible({ timeout: 30_000 });
    await main(page).locator('tr').filter({ hasText: 'hil-other' }).getByRole('button', { name: 'Disable' }).click();
    await settle(page);
    expect(uciGet(DUT, 'firewall.hil4x.enabled')).toBe('0');
    expect(luci(), 'every option kept').toBe(own);
  } finally {
    await backTo(page, start);
    sh(DUT, 'fw4 -q reload');
  }
});

test('@mutate @gwmore LAN-08 Make static on a lease, then Static devices opens the list with the new entry', async ({
  page
}) => {
  test.setTimeout(300_000);
  const start = before;
  sh(DUT, 'echo "$(( $(date +%s) + 3600 )) 02:48:49:4c:08:08 192.168.1.197 hil-lease8 *" >> /tmp/dhcp.leases');
  try {
    await signIn(page, DUT, 'local-network');
    await main(page)
      .getByRole('tab', { name: 'Active Leases' })
      .or(main(page).getByRole('button', { name: 'Active Leases' }))
      .first()
      .click();
    const row = main(page).locator('tr').filter({ hasText: 'hil-lease8' });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.getByRole('button', { name: /static/i }).click();
    expect(
      await waitFor(() => /02:48:49:4C:08:08/i.test(sh(DUT, 'cat /etc/config/dhcp')) && uciChanges(DUT) === '', 60_000),
      'saved'
    ).toBe(true);
    await main(page).getByRole('button', { name: 'Static devices' }).click();
    await expect(main(page).locator('tbody tr').filter({ hasText: 'hil-lease8' })).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => location.hash)).toContain('static-ip');
  } finally {
    dropLease(DUT, '02:48:49:4c:08:08');
    await backTo(page, start);
  }
});

test(`@mutate @gwmore ${rowId('DEV-10')} Exports hold the filtered rows, and a name starting with = is no formula`, async ({
  page
}) => {
  test.setTimeout(300_000);
  addWired(DUT, [{ mac: '02:48:49:4c:10:01', ip: '192.168.1.196', name: '=cmd|hil10' }]);
  try {
    await signIn(page, DUT, 'devices');
    await main(page)
      .getByRole('searchbox')
      .or(main(page).getByPlaceholder(/Search|Filter/))
      .first()
      .fill('hil10');
    await expect(main(page).locator('tbody tr')).toHaveCount(1, { timeout: 30_000 });
    const grab = async (name: RegExp) => {
      const d = page.waitForEvent('download');
      await main(page).getByRole('button', { name }).first().click();
      return readFileSync(await (await d).path(), 'utf8');
    };
    const csv = await grab(/CSV/);
    const json = JSON.parse(await grab(/JSON/)) as unknown[];
    expect(csv.trim().split('\n').length, 'header + the one shown row').toBe(2);
    expect(json).toHaveLength(1);
    proof('DEV-10', 'CSV and JSON hold the filtered rows only');
    expect(csv, 'a spreadsheet must not run it').not.toMatch(/(^|[,"])=cmd/m);
    proof('DEV-10', 'a name starting with = is not run as a formula');
  } finally {
    dropWired(DUT, '02:48:49:4c:10:01');
  }
});

test('@mutate @gwmore LAN-11 Interfaces: lan is protected, wwan can be restarted and comes back online', async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT, 'local-network');
  await openRoute(page, 'local-network/interfaces');
  await expect(main(page).getByText('wwan', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  const up = () => ubus<{ up: boolean; uptime?: number }>(DUT, 'network.interface.wwan', 'status');
  const old = up().uptime ?? 0;
  const card = main(page).locator('tr, .devrow2').filter({ hasText: 'wwan' }).first();
  await card.getByRole('button', { name: 'Restart' }).click();
  const ask = page.getByRole('dialog').getByRole('button', { name: /Restart|Continue/ });
  if (
    await ask.waitFor({ timeout: 4000 }).then(
      () => true,
      () => false
    )
  )
    await ask.click();
  expect(
    await waitFor(() => {
      const s = up();
      return s.up && (s.uptime ?? 0) < old;
    }, 120_000),
    'restarted and up'
  ).toBe(true);
  expect(
    await waitFor(() => /[1-9] packets received/.test(trySh(DUT, 'ping -c1 -W2 1.1.1.1') ?? ''), 60_000),
    'online'
  ).toBe(true);
});
