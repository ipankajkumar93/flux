// System & Admin > Firmware & Backup on the Gateway (R1), the rest of the safe controls:
//  FB2a keep-list: a line added in the UI lands in /etc/sysupgrade.conf and `sysupgrade -l` then lists
//       the file; removed again, the file is byte-exact (content and mode).
//  FB2b Check OpenWrt releases: shows the same "latest" the router itself reads from the same service.
//  FB2c Copies on other routers: Exchange with the Adopted AP (R2) stores R1's latest snapshot on R2
//       (flux.snapshot peers) and Show copies (R2) lists it; everything this made is removed.
// HIL_COLUMN=adopted|monitored re-runs FB2a/FB2b on R2 (tests/hil/lib/dut.ts); FB2c is Gateway-only
// (it exchanges with the Adopted AP) and skips there. Unset = the Gateway, as before.
import { test, expect, type Page, type Locator } from '@playwright/test';
import { sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, useGatewayPassword } from './lib/ui';
import { DUT, PEER, ON_AP, COLUMN, rowId, expectColumn, gwHasAdoptedAp } from './lib/dut';
import { proof } from './lib/proof';

/** "Copies on other routers" is a row that opens; leave it open when it already is. */
async function openPeerCopies(scope: Locator): Promise<void> {
  const row = scope.locator('details.sc-sec').filter({ hasText: 'Copies on other routers' });
  if ((await row.getAttribute('open')) === null) await row.locator('summary').click();
}

test.describe.configure({ mode: 'serial' });
const main = (page: Page) => page.locator('.main');
const KEEP = '/etc/hil-keep-fb2.txt';
const SNAP = '/etc/flux/snapshots';

let conf0 = '';
let md50 = '';
/** File content exactly (sh() trims the trailing newline). */
const rawConf = () => sh(DUT, "cat /etc/sysupgrade.conf; printf '#END'").replace(/#END$/, '');
const md5 = () => sh(DUT, 'md5sum /etc/sysupgrade.conf').split(/\s+/)[0]!;
let mode0 = '';
let peersR2 = '';
let snapsR1 = '';
let r2HadStore = false;
test.beforeAll(expectColumn);
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  conf0 = rawConf();
  md50 = md5();
  mode0 = sh(DUT, 'ls -l /etc/sysupgrade.conf').split(/\s+/)[0]!;
  if (ON_AP) return; // the rest is FB2c's (Gateway only)
  peersR2 = trySh(PEER, `ls ${SNAP}/peers 2>/dev/null; true`) ?? '';
  r2HadStore = trySh(PEER, `[ -d ${SNAP} ] && echo y`) === 'y';
  snapsR1 = sh(DUT, `ls ${SNAP}; cat ${SNAP}/index.json`);
});
test.afterAll(() => {
  trySh(DUT, `rm -f ${KEEP}`);
  // FB2c's snapshot clean-up: never on an AP column (no snapshot list was taken there).
  const now = ON_AP ? ({} as { snapshots?: { id: string }[] }) : (JSON.parse(sh(DUT, 'ubus call flux.snapshot list')) as { snapshots?: { id: string }[] });
  for (const sn of now.snapshots ?? []) if (!snapsR1.includes(sn.id)) { console.log(`FB2 afterAll: deleting snapshot ${sn.id}`); sh(DUT, `ubus call flux.snapshot delete '{"id":"${sn.id}"}'`); }
  if (md5() !== md50) {
    console.log('FB2 afterAll: restoring /etc/sysupgrade.conf');
    sh(DUT, `printf '%s' '${conf0.replace(/'/g, "'\\''")}' > /etc/sysupgrade.conf; chmod 644 /etc/sysupgrade.conf`);
  }
});

test(`@mutate @fb2 ${rowId('FB2a')} keep-list → /etc/sysupgrade.conf + sysupgrade -l; removed → byte-exact`, async ({ page }) => {
  test.setTimeout(240_000);
  sh(DUT, `echo hil > ${KEEP}`);
  expect(sh(DUT, 'sysupgrade -l'), 'not kept yet').not.toContain(KEEP);
  await signIn(page, DUT);
  await openRoute(page, 'firmware-backup');
  await main(page).locator('summary').filter({ hasText: /Files preserved across backups/ }).click();
  const box = main(page).getByRole('textbox', { name: 'Extra files and folders to keep' });
  await expect(box).toHaveValue(conf0);
  await box.fill(`${conf0}${KEEP}\n`);
  await main(page).getByRole('button', { name: 'Save keep-list', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Backup keep-list saved' }).first()).toBeVisible({ timeout: 20_000 });
  expect(sh(DUT, 'cat /etc/sysupgrade.conf').split('\n')).toContain(KEEP);
  expect(sh(DUT, 'sysupgrade -l'), 'the file is now in the backup list').toContain(KEEP);
  proof(rowId('FB2a'), 'Save keep-list writes the line and sysupgrade lists the file');

  await box.fill(conf0);
  await main(page).getByRole('button', { name: 'Save keep-list', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Backup keep-list saved' }).nth(0)).toBeVisible({ timeout: 20_000 });
  expect(await waitFor(() => md5() === md50, 10_000), 'content byte-exact (md5)').toBe(true);
  expect(sh(DUT, 'ls -l /etc/sysupgrade.conf').split(/\s+/)[0], 'mode unchanged').toBe(mode0);
  expect(sh(DUT, 'sysupgrade -l')).not.toContain(KEEP);
  proof(rowId('FB2a'), 'removed again: the file is byte-identical with the same mode');
});

test(`@fb2 ${rowId('FB2b')} Check OpenWrt releases shows what the router reads from sysupgrade.openwrt.org`, async ({ page }) => {
  if (ON_AP) expect(uciChanges(DUT), 'start clean').toBe('');
  const latest = sh(DUT, "uclient-fetch -q -T 15 -O- https://sysupgrade.openwrt.org/json/v1/overview.json | jsonfilter -e '@.latest[0]'", 30_000).trim();
  expect(latest, 'router read the overview').toMatch(/^\d+\.\d+/);
  await signIn(page, DUT);
  await openRoute(page, 'firmware-backup');
  await main(page).getByRole('button', { name: 'Check OpenWrt releases', exact: true }).click();
  await expect(main(page).getByRole('link', { name: `${latest} — Firmware Selector ›` })).toBeVisible({ timeout: 30_000 });
  proof(rowId('FB2b'), 'the release shown is the newest one openwrt.org names');
  if (!ON_AP) {
    await page.reload();
    await page.route('https://sysupgrade.openwrt.org/**', (r) => r.abort());
    await main(page).getByRole('button', { name: 'Check OpenWrt releases', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Could not reach OpenWrt firmware selector' }).first()).toBeVisible({ timeout: 30_000 });
    await expect(main(page).getByRole('link', { name: /Firmware Selector/ })).toHaveCount(0);
    proof('FB2b', 'a failed check says so and shows no version');
  }
  const running = sh(DUT, '. /etc/openwrt_release; echo $DISTRIB_RELEASE').trim();
  console.log(`FB2b latest=${latest} running=${running}`);
});

test('@mutate @fb2 FB2c Exchange with the Adopted AP → R1 snapshot on R2; Show copies lists it; cleaned up', async ({ page }) => {
  test.skip(ON_AP, 'Gateway only: the Gateway exchanges snapshots with its Adopted APs');
  test.skip(!gwHasAdoptedAp(), 'precondition: the Gateway has an online Adopted AP (Exchange is offered only then)');
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openRoute(page, 'firmware-backup');
  const panel = main(page).locator('.panel').filter({ hasText: 'Take snapshot' }).first();
  await panel.getByRole('button', { name: 'Take snapshot', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: /Snapshot saved|Unchanged since last snapshot/ }).first()).toBeVisible({ timeout: 60_000 });
  const r1Latest = JSON.parse(sh(DUT, 'ubus call flux.snapshot list')) as { snapshots?: { id: string }[] };
  const id = r1Latest.snapshots?.[0]?.id ?? '';
  expect(id, 'R1 has a snapshot').toMatch(/^\d+-\d+$/);

  // Show copies on R2 first: this tab is not signed in to R2 yet, so it asks; "Use my Gateway password"
  // (blank in the lab) signs in, then the list is read. The exchange then reuses that AP session.
  await openPeerCopies(main(page));
  await main(page).getByRole('textbox', { name: 'Restore this router from' }).fill(PEER);
  await main(page).getByRole('button', { name: 'Show copies', exact: true }).click();
  await expect(page.locator('form.asi')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(3000);
  expect((trySh(PEER, `ls ${SNAP}/peers 2>/dev/null; true`) ?? '').trim(), 'nothing copied yet').toBe(peersR2.trim());
  await expect(main(page).locator('.sc-list li')).toHaveCount(0);
  proof('FB2c', 'without a sign-in the page asks for one and nothing is copied');
  expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
  await expect(main(page).getByText('That router holds no copies yet.'), 'R2 holds nothing before').toBeVisible({ timeout: 30_000 });

  await main(page).getByRole('button', { name: 'Exchange with access points now', exact: true }).click();
  const li = main(page).locator('.peer-rows li').first();
  await expect(li).toContainText('Exchanged', { timeout: 60_000 });
  const peers = JSON.parse(sh(PEER, 'ubus call flux.snapshot list_peer')) as { peers?: { from: string; id?: string }[] };
  console.log(`FB2c R2 peers: ${JSON.stringify(peers.peers)}`);
  // The exchange sends R1's latest snapshot (it may take a fresh one): a copy at least as new as ${id},
  // keyed by R1's name + MAC (HW-52).
  const gwMac = sh(DUT, 'cat /sys/class/net/br-lan/address').trim().replace(/:/g, '').toLowerCase();
  const mine = peers.peers?.find((p) => p.from.endsWith(`-${gwMac}`) && (p.id ?? '') >= id);
  expect(mine, `R2 holds R1's latest snapshot, keyed with R1's MAC ${gwMac}`).toBeTruthy();
  proof('FB2c', "the access point holds the Gateway's latest snapshot after Exchange");

  await main(page).getByRole('button', { name: 'Show copies', exact: true }).click();
  await expect(main(page).getByText('That router holds no copies yet.'), 'R2 now lists a copy').toBeHidden({ timeout: 30_000 });
  const listed = await main(page).locator('.sc-sec').filter({ hasText: 'Copies on other routers' }).innerText();
  console.log(`FB2c Show copies (R2): ${listed.replace(/\s+/g, ' ').slice(0, 300)}`);
  expect(listed).toContain('This router');
  proof('FB2c', "Show copies lists it as this router's own");
  expect(uciChanges(DUT), 'nothing staged').toBe('');

  // Clean up: R1's snapshot via the UI, the copies over ubus on both routers.
  await page.reload();
  const row = main(page).locator('.snp-list li').filter({ hasText: /Manual snapshot/ }).first();
  await row.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete snapshot?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Snapshot deleted' }).first()).toBeVisible({ timeout: 30_000 });
  for (const p of peers.peers ?? []) if (!peersR2.includes(p.from)) sh(PEER, `ubus call flux.snapshot delete_peer '{"from":"${p.from}"}'`);
  const r1Peers = JSON.parse(sh(DUT, 'ubus call flux.snapshot list_peer')) as { peers?: { from: string }[] };
  for (const p of r1Peers.peers ?? []) sh(DUT, `ubus call flux.snapshot delete_peer '{"from":"${p.from}"}'`);
  expect(sh(DUT, `ls ${SNAP}; cat ${SNAP}/index.json`).replace(/^peers\n/m, ''), 'R1 snapshot store as before').toBe(snapsR1.replace(/^peers\n/m, ''));
  expect((trySh(PEER, `ls ${SNAP}/peers 2>/dev/null; true`) ?? '').trim(), 'R2 peer copies as before').toBe(peersR2.trim());
  // The exchange created R2's (empty) store: remove it if it was not there before.
  if (!r2HadStore) sh(PEER, `rmdir ${SNAP}/peers ${SNAP} 2>/dev/null; true`);
  expect(trySh(PEER, `[ -d ${SNAP} ] && echo y`) === 'y', 'R2 store as before').toBe(r2HadStore);
});

// FB2c-ADP / -MON: the AP's side of "Copies on other routers": the AP takes a snapshot, the Gateway's
// Exchange stores it on the Gateway, and the AP's "Restore this router from <Gateway>" → Show copies lists
// exactly what the Gateway holds for it (flux.snapshot list_peer on R1). Everything made is removed.
test(`@mutate @fb2 ${rowId('FB2c')} AP: Show copies from the Gateway lists the AP's own snapshot held there; cleaned up`, async ({ page, browser }) => {
  test.skip(!ON_AP, 'AP columns (the Gateway column runs FB2c above)');
  test.setTimeout(400_000);
  const peersGw0 = sh(PEER, 'ubus call flux.snapshot list_peer');
  const snaps0 = sh(DUT, 'ubus call flux.snapshot list');
  const apPeers0 = sh(DUT, 'ubus call flux.snapshot list_peer');
  try {
    await signIn(page, DUT);
    await openRoute(page, 'firmware-backup');
    const panel = main(page).locator('.panel').filter({ hasText: 'Take snapshot' }).first();
    await panel.getByRole('button', { name: 'Take snapshot', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: /Snapshot saved|Unchanged since last snapshot/ }).first()).toBeVisible({ timeout: 60_000 });
    const id = (JSON.parse(sh(DUT, 'ubus call flux.snapshot list')) as { snapshots?: { id: string }[] }).snapshots?.[0]?.id ?? '';
    expect(id, 'the AP has a snapshot').toMatch(/^\d+-\d+$/);

    // The Gateway exchanges with its APs (its own Firmware page).
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const gw = await ctx.newPage();
    await signIn(gw, PEER);
    await openRoute(gw, 'firmware-backup');
    // The Gateway needs a session on the AP: Show copies there asks once ("Use my Gateway password").
    await openPeerCopies(gw.locator('.main'));
    await gw.locator('.main').getByRole('textbox', { name: 'Restore this router from' }).fill(DUT);
    await gw.locator('.main').getByRole('button', { name: 'Show copies', exact: true }).click();
    await useGatewayPassword(gw, 30_000);
    const gwSec = gw.locator('.main .sc-sec').filter({ hasText: 'Copies on other routers' });
    await expect(gwSec, 'the Gateway is signed in to the AP (its copies list answered)').toContainText(/holds no copies yet|Restore/, { timeout: 30_000 });
    if (COLUMN === 'monitored') {
      // By design only Adopted APs swap snapshots with the Gateway; a Monitored AP keeps its own.
      await expect(gw.locator('.main').getByRole('button', { name: 'Exchange with access points now' }), 'no Exchange without an Adopted AP').toHaveCount(0);
      await ctx.close();
      expect(sh(PEER, 'ubus call flux.snapshot list_peer'), 'the Gateway holds nothing of the Monitored AP').toBe(peersGw0);
      await openPeerCopies(main(page));
      await main(page).getByRole('textbox', { name: 'Restore this router from' }).fill(PEER);
      await main(page).getByRole('button', { name: 'Show copies', exact: true }).click();
      await expect(page.locator('form.asi')).toBeVisible({ timeout: 30_000 });
      proof(rowId('FB2c'), 'without a sign-in the page asks for one');
      await useGatewayPassword(page, 15_000);
      await expect(main(page).getByText('That router holds no copies yet.'), 'honest: nothing held for it').toBeVisible({ timeout: 30_000 });
      expect(uciChanges(DUT), 'nothing staged').toBe('');
      proof('FB2c-MON', 'the Gateway holds no snapshot of a Monitored AP, and the page says so');
      return;
    }
    await gw.locator('.main').getByRole('button', { name: 'Exchange with access points now', exact: true }).click();
    await expect(gw.locator('.main .peer-rows li').first()).toContainText('Exchanged', { timeout: 90_000 });
    await ctx.close();
    const held = sh(PEER, 'ubus call flux.snapshot list_peer');
    console.log(`FB2c-AP Gateway holds: ${held.replace(/\s+/g, ' ').slice(0, 300)}`);
    expect(held, `the Gateway holds the AP's snapshot ${id}`).toContain(id);
    // HW-52: keyed by name + the AP's MAC, so two routers with the same name never share a copy.
    const apMac = sh(DUT, 'cat /sys/class/net/br-lan/address').trim().replace(/:/g, '').toLowerCase();
    expect(held, `the copy's key carries the AP's MAC (${apMac})`).toMatch(new RegExp(`"from": "[A-Za-z0-9._-]+-${apMac}"`));

    await openPeerCopies(main(page));
    await main(page).getByRole('textbox', { name: 'Restore this router from' }).fill(PEER);
    await main(page).getByRole('button', { name: 'Show copies', exact: true }).click();
    await expect(page.locator('form.asi')).toBeVisible({ timeout: 30_000 });
    proof(rowId('FB2c'), 'without a sign-in the page asks for one');
    await useGatewayPassword(page, 15_000);
    const sec = main(page).locator('.sc-sec').filter({ hasText: 'Copies on other routers' });
    await expect(sec, 'the copy is listed').not.toContainText('That router holds no copies yet.', { timeout: 30_000 });
    console.log(`FB2c-AP Show copies: ${(await sec.innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
    await expect(sec, 'HW-52: its own copy is marked as this router').toContainText('This router');
    proof(rowId('FB2c'), "Show copies from the Gateway lists the access point's own snapshot held there");
    expect(uciChanges(DUT), 'nothing staged').toBe('');
  } finally {
    const now = JSON.parse(sh(PEER, 'ubus call flux.snapshot list_peer')) as { peers?: { from: string }[] };
    for (const p of now.peers ?? []) if (!peersGw0.includes(`"${p.from}"`)) sh(PEER, `ubus call flux.snapshot delete_peer '{"from":"${p.from}"}'`);
    const apNow = JSON.parse(sh(DUT, 'ubus call flux.snapshot list')) as { snapshots?: { id: string }[] };
    for (const sn of apNow.snapshots ?? []) if (!snaps0.includes(sn.id)) sh(DUT, `ubus call flux.snapshot delete '{"id":"${sn.id}"}'`);
    // The exchange also put the Gateway's latest snapshot on the AP: remove copies the AP did not have.
    const apPeers = JSON.parse(sh(DUT, 'ubus call flux.snapshot list_peer')) as { peers?: { from: string }[] };
    for (const p of apPeers.peers ?? []) if (!apPeers0.includes(`"${p.from}"`)) sh(DUT, `ubus call flux.snapshot delete_peer '{"from":"${p.from}"}'`);
  }
  expect(sh(DUT, 'ubus call flux.snapshot list_peer'), 'AP copies as before').toBe(apPeers0);
  expect(sh(PEER, 'ubus call flux.snapshot list_peer'), 'Gateway copies as before').toBe(peersGw0);
});
