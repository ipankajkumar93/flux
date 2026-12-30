// VLAN Mode on the real switch of R1: SEG-02 on, kept, undone, off | SEG-03 the port of this computer | SEG-04 ports |
// SEG-05 a segment at the access point | LAN-10 the pages in VLAN Mode. This computer and R2 hang on two LAN ports. Way
// back without a person: Flux's 60 seconds, and the router puts its packed settings back after 12 minutes.
import { expect, test, type Page } from '@playwright/test';
import { ON_AP, apBssidOf, expectColumn } from './lib/dut';
import { onLan } from './lib/laptop';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  reachable,
  sh,
  shIn,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import {
  KEY,
  applyWizard,
  cardOf,
  keyBox,
  next,
  openSegments,
  setRules,
  setting,
  unfold,
  wifiBox
} from './lib/segPage';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { packRouter, unpackRouter } from './lib/wayBack';
import { probeWifi } from './lib/wifiClient';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const VLAN = 62;
const TAGGED = 'hilt62';
let packages: PackageState | null = null;
let before: Record<string, string> = {};

/** The LAN port of R1 a device hangs on. */
function portOf(mac: string): string {
  const code = `let r = require('rtnl'), c = r.const;
for (let f in r.request(c.RTM_GETNEIGH, c.NLM_F_DUMP | c.NLM_F_REQUEST, { family: c.AF_BRIDGE }) || [])
	if (lc(f.lladdr || '') == '${mac.toLowerCase()}' && match(f.dev || '', /^lan/)) { print(f.dev); break; }`;
  const p = shIn(GW, 'cat > /tmp/hil-fdb.uc; ucode /tmp/hil-fdb.uc; rm -f /tmp/hil-fdb.uc', code).trim();
  if (!/^lan\d$/.test(p)) throw new Error(`no LAN port for ${mac}: "${p}"`);
  return p;
}
let mine = '';
let r2 = '';
let ports: string[] = [];

test.beforeAll(() => {
  test.setTimeout(300_000);
  expectColumn();
  expect(uciGet(GW, 'network.lan.device'), 'starts with VLAN Mode off').toBe('br-lan');
  packages = packageState(GW);
  addPackage(GW, 'ip-bridge');
  sh(GW, `ping -c1 -W2 ${AP} >/dev/null; ping -c1 -W2 ${onLan().address} >/dev/null; true`);
  mine = portOf(onLan().mac);
  r2 = portOf(sh(AP, 'cat /sys/class/net/br-lan/address'));
  expect(mine).not.toBe(r2);
  ports = sh(GW, 'ls /sys/class/net/br-lan/brif')
    .split('\n')
    .filter((p) => p.startsWith('lan'))
    .sort();
});
test.beforeEach(async () => {
  test.setTimeout(1_200_000);
  before = configSnapshot(GW);
  await packRouter(GW, 12);
});
test.afterEach(async () => {
  test.setTimeout(1_200_000);
  await unpackRouter(GW);
  trySh(
    AP,
    `ip link del ${TAGGED} 2>/dev/null; [ -e /tmp/hil-ask.pid ] && kill $(cat /tmp/hil-ask.pid); rm -f /tmp/hil-ask.*; true`
  );
  expect(
    await waitFor(() => trySh(GW, `ping -c1 -W2 ${AP} >/dev/null && echo ok`) === 'ok', 90_000),
    'R2 is back'
  ).toBe(true);
  expect(await waitFor(() => reachable(AP), 60_000)).toBe(true);
});
test.afterAll(() => {
  if (packages) dropPackages(packages, ['ip-bridge']);
});

const online = () => trySh(GW, 'ping -c1 -W3 1.1.1.1 >/dev/null && echo ok') === 'ok';
async function enableVlan(page: Page, keep = true): Promise<void> {
  await openSegments(page);
  await main(page).getByRole('button', { name: 'Enable VLAN Mode' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Enable with 60s Rollback' }).click();
  if (!keep) return;
  await keepChanges(page, 120_000);
  expect(await waitFor(() => uciChanges(GW) === '', 60_000)).toBe(true);
}
/** `bridge vlan show` as VLAN number -> port -> what the port map calls it. */
function kernelMap(): Record<string, Record<string, string>> {
  const map: Record<string, Record<string, string>> = {};
  let port = '';
  for (const line of sh(GW, 'bridge vlan show').split('\n').slice(1)) {
    const m = /^(\S+)?\s+(\d+)(.*)$/.exec(line);
    if (!m) continue;
    port = m[1] ?? port;
    if (!port.startsWith('lan')) continue;
    (map[m[2]!] ??= {})[port] = /Untagged/.test(m[3]!) ? 'Direct' : 'Trunk';
  }
  return map;
}
async function pageMap(page: Page): Promise<Record<string, Record<string, string>>> {
  const table = main(page).locator('.pm-table').first();
  await expect(table).toBeVisible({ timeout: 40_000 });
  const heads = (await table.locator('thead th').allInnerTexts()).slice(1).map((t) => t.trim().toLowerCase());
  const map: Record<string, Record<string, string>> = {};
  for (const row of await table.locator('tbody tr').all()) {
    const id = /VLAN (\d+)/.exec(await row.locator('.pm-row-lbl').innerText())?.[1] ?? 'flat';
    const cells = (await row.locator('.pm-cell').allInnerTexts()).map((t) => t.trim());
    map[id] = Object.fromEntries(
      heads.map((h, i) => [h, cells[i]!]).filter(([, v]) => v === 'Direct' || v === 'Trunk')
    );
  }
  return map;
}

test('@mutate @risky @segvlan SEG-02 VLAN Mode: on during the countdown, undone alone', async ({ page, browser }) => {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const other = await ctx.newPage();
  await signIn(other, GW);
  await enableVlan(other, false);
  await expect(other.locator('[role="dialog"][aria-labelledby="ca-title"]')).toBeVisible({ timeout: 60_000 });
  expect(
    await waitFor(() => trySh(GW, 'ip -4 addr show dev br-lan.1')?.includes(`inet ${GW}/`) === true, 30_000),
    'the address is on VLAN 1'
  ).toBe(true);
  expect(kernelMap()['1']).toEqual(Object.fromEntries(ports.map((p) => [p, 'Direct'])));
  expect(trySh(GW, `ping -c2 -W2 ${AP} >/dev/null && echo ok`)).toBe('ok');
  expect(online()).toBe(true);
  proof('SEG-02', 'during the countdown the LAN runs on VLAN 1 and answers');
  await ctx.close();
  expect(
    await waitFor(() => reachable(GW) && uciGet(GW, 'network.lan.device') === 'br-lan', 150_000, 4000),
    'undone'
  ).toBe(true);
  await page.waitForTimeout(5000);
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  proof('SEG-02', 'browser closed: network is byte for byte as before after the time');
  expect(sh(GW, 'ip -4 addr show dev br-lan')).toContain(`inet ${GW}/`);
  expect(sh(GW, 'cat /sys/class/net/br-lan/bridge/vlan_filtering')).toBe('0');
  expect(await waitFor(() => reachable(AP) && online(), 60_000)).toBe(true);
  proof('SEG-02', 'the LAN is reachable again without a person');
});

test('@mutate @risky @segvlan SEG-02 LAN-10 VLAN Mode kept, what the pages show, and off again', async ({ page }) => {
  await signIn(page, GW);
  await enableVlan(page);
  await page.waitForTimeout(75_000); // longer than the countdown
  expect(uciGet(GW, 'network.lan.device')).toBe('br-lan.1');
  expect(kernelMap()['1']).toEqual(Object.fromEntries(ports.map((p) => [p, 'Direct'])));
  expect([reachable(GW), reachable(AP), online()]).toEqual([true, true, true]);
  proof('SEG-02', 'kept: every port is in VLAN 1 untagged, laptop and access point stay connected');

  await openRoute(page, 'local-network/ports-routes');
  expect(await pageMap(page)).toEqual(kernelMap());
  await openRoute(page, 'local-network/interfaces');
  const row = main(page)
    .locator('.tbl-desktop tbody tr')
    .filter({ has: page.locator('b', { hasText: /^lan$/ }) });
  await expect(row).toContainText('br-lan.1', { timeout: 30_000 });
  await expect(row).toContainText(GW);
  proof('LAN-10', 'a VLAN bridge (br-lan.1): the port map and the interfaces show the true layout');

  await openSegments(page);
  await main(page).getByRole('button', { name: 'Disable VLAN Mode' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Disable with 60s Rollback' }).click();
  await keepChanges(page, 120_000);
  await page.waitForTimeout(75_000);
  expect(uciGet(GW, 'network.lan.device')).toBe('br-lan');
  expect(sh(GW, "uci show network | grep -c '=bridge-vlan'; true")).toBe('0');
  expect(sh(GW, 'cat /sys/class/net/br-lan/bridge/vlan_filtering')).toBe('0');
  expect(sh(GW, 'ip -4 addr show dev br-lan')).toContain(`inet ${GW}/`);
  expect([reachable(AP), online()]).toEqual([true, true]);
  proof('SEG-02', 'Disable VLAN Mode: the flat bridge is back');
});

/** The wizard up to the ports; 2.4 GHz only. */
async function toPorts(page: Page, name: string, vlan: number, ssid: string | null) {
  await openSegments(page);
  await main(page)
    .getByRole('button', { name: /^IoT\b/ })
    .first()
    .click();
  const d = page.getByRole('dialog', { name: 'New Network Segment' });
  await d.getByRole('textbox', { name: /Network Name/ }).fill(name);
  await next(d).click();
  const wifi = d.locator('.sw-section').first();
  if (ssid) {
    await wifiBox(d).fill(ssid);
    await wifi.locator('select').first().selectOption('psk2');
    await keyBox(d).fill(KEY);
    for (const chip of await wifi.locator('.sw-band-chip').all())
      await chip.locator('input').setChecked((await chip.innerText()).includes('(radio0)'), { force: true });
  } else
    while (await wifi.getByRole('button', { name: 'Remove' }).count())
      await wifi.getByRole('button', { name: 'Remove' }).first().click();
  await unfold(d);
  await setting(d, 'VLAN Number').fill(String(vlan));
  return d;
}
type Dialog = Awaited<ReturnType<typeof toPorts>>;
const mode = (d: Dialog, port: string, m: 'Off' | 'Direct' | 'Trunk') =>
  d
    .getByRole('group', { name: new RegExp(`Assign mode for ${port}$`, 'i') })
    .getByRole('button', { name: m, exact: true });

test('@mutate @risky @segvlan SEG-03 The port of this computer moves away', async ({ page }) => {
  await signIn(page, GW);
  await enableVlan(page);
  let d = await toPorts(page, 'HilMove', VLAN, null);
  const allButOne = ports.filter((p) => p !== mine);
  for (const p of allButOne) await mode(d, p, 'Direct').click();
  await expect(mode(d, mine, 'Direct'), 'the last one').toBeDisabled();
  proof('SEG-03', 'the last port of the main network cannot be moved');
  for (const p of allButOne) await mode(d, p, 'Off').click();
  await mode(d, mine, 'Direct').click();
  await mode(d, r2, 'Direct').click();
  await next(d).click();
  const warn = d.locator('[role="alert"]').filter({ hasText: 'These devices will lose the Main LAN:' });
  await expect(warn.locator('li').filter({ hasText: mine.toUpperCase() })).toContainText(/\S+/);
  const lines = (await warn.locator('li').allInnerTexts()).join('\n');
  const known = [
    onLan().address,
    onLan().mac,
    sh(GW, `awk '$3 == "${onLan().address}" {print $4}' /tmp/dhcp.leases`)
  ].filter((x) => x && x !== '*');
  expect(
    known.some((k) => lines.toLowerCase().includes(k.toLowerCase())),
    `this computer is named: ${lines}`
  ).toBe(true);
  expect(lines, 'and the access point').toMatch(
    new RegExp(`${r2}: .*(192\\.168\\.1\\.2|${sh(AP, 'cat /proc/sys/kernel/hostname')})`, 'i')
  );
  proof('SEG-03', 'the Review names the devices that lose the main network');
  await d.getByRole('button', { name: 'Cancel' }).click();

  d = await toPorts(page, 'HilMove', VLAN, null);
  await mode(d, mine, 'Direct').click();
  await next(d).click();
  const kept = sh(GW, 'uci export network');
  await d.getByRole('button', { name: 'Create & apply' }).click();
  expect(await waitFor(() => !reachable(GW), 45_000, 2000), 'this computer is cut off').toBe(true);
  const t0 = Date.now();
  expect(await waitFor(() => reachable(GW), 180_000, 3000), 'back by itself').toBe(true);
  console.log(`SEG-03 cut off for ${Math.round((Date.now() - t0) / 1000)} s`);
  expect(sh(GW, 'uci export network')).toBe(kept);
  expect(kernelMap()['1']?.[mine]).toBe('Direct');
  expect(kernelMap()[String(VLAN)]).toBeUndefined();
  proof('SEG-03', 'applied anyway: the router takes it back after the time and the laptop is connected again');
});

const ASK = `#!/bin/sh
[ "$1" = bound ] && echo "$ip|$router" >> /tmp/hil-ask.log
exit 0
`;
/** R2 as a switch: the VLAN of the segment as a device of its own on R2. */
function tagOnR2(): void {
  shIn(
    AP,
    'cat > /tmp/hil-ask.uc; ucode /tmp/hil-ask.uc && ip link set ' + TAGGED + ' up',
    `let r = require('rtnl'), c = r.const;
r.request(c.RTM_NEWLINK, c.NLM_F_REQUEST | c.NLM_F_CREATE | c.NLM_F_EXCL, { ifname: '${TAGGED}', link: 'br-lan', address: '02:48:62:00:00:01', linkinfo: { type: 'vlan', id: ${VLAN} } });
let e = r.error(); if (e) { warn(e + '\\n'); exit(1); }`
  );
}
function askOn(dev: string): string {
  shIn(AP, 'cat > /tmp/hil-ask.sh; chmod +x /tmp/hil-ask.sh; rm -f /tmp/hil-ask.log', ASK);
  return sh(
    AP,
    `udhcpc -f -q -n -R -t 4 -T 3 -i ${dev} -s /tmp/hil-ask.sh >/dev/null 2>&1; cat /tmp/hil-ask.log 2>/dev/null; true`,
    40_000
  ).trim();
}

test('@mutate @risky @segvlan SEG-04 SEG-05 A tagged port, the port map, one untagged network for each port', async ({
  page
}) => {
  await signIn(page, GW);
  await enableVlan(page);
  const d = await toPorts(page, 'HilTag', VLAN, null);
  const spare = ports.find((p) => p !== mine && p !== r2)!;
  await mode(d, r2, 'Trunk').click();
  await mode(d, spare, 'Direct').click();
  await next(d).click();
  await applyWizard(page, d);
  const gw = uciGet(GW, 'network.seg_hiltag.ipaddr').split('/')[0]!;
  const net = gw.replace(/\.\d+$/, '.');
  expect(reachable(AP), 'R2 stays on the main network').toBe(true);
  tagOnR2();
  const got = askOn(TAGGED);
  expect(got.startsWith(net) && got.endsWith(`|${gw}`), `tagged at R2: ${got}`).toBe(true);
  expect(askOn('br-lan'), 'untagged at R2').toContain(`|${GW}`);
  proof('SEG-04', 'a port tagged: the main network stays on it and the segment comes tagged (R2 as the switch)');
  proof('SEG-05', 'the network reaches R2 tagged over the cable');
  await openSegments(page);
  const kernel = kernelMap();
  expect(kernel[String(VLAN)]).toEqual({ [r2]: 'Trunk', [spare]: 'Direct' });
  expect(kernel['1']).toEqual(Object.fromEntries(ports.filter((p) => p !== spare).map((p) => [p, 'Direct'])));
  expect(await pageMap(page)).toEqual(kernel);
  proof('SEG-04', 'bridge vlan show equals the port map');
  const two = await toPorts(page, 'HilTwo', VLAN + 1, null);
  if (await mode(two, spare, 'Direct').isEnabled()) {
    await mode(two, spare, 'Direct').click();
    await expect(two).toContainText('Only one untagged network per port is allowed');
    await expect(next(two)).toBeDisabled();
  }
  await two.getByRole('button', { name: 'Cancel' }).click();
  expect(kernelMap()).toEqual(kernel);
  proof('SEG-04', 'a port cannot be untagged in two networks');
});

test('@mutate @risky @segvlan SEG-04 An untagged port: the device there is in the segment', async ({ page }) => {
  await signIn(page, GW);
  await enableVlan(page);
  // R2 is the device. It is out of reach then, so it asks by itself every few seconds and writes down what it got.
  shIn(AP, 'cat > /tmp/hil-ask.sh; chmod +x /tmp/hil-ask.sh; rm -f /tmp/hil-ask.log', ASK);
  sh(
    AP,
    `(i=0; while [ $i -lt 60 ]; do udhcpc -f -q -n -R -t 2 -T 2 -i br-lan -s /tmp/hil-ask.sh >/dev/null 2>&1; sleep 3; i=$((i+1)); done) >/dev/null 2>&1 & echo $! > /tmp/hil-ask.pid`
  );
  const d = await toPorts(page, 'HilDirect', VLAN, null);
  await mode(d, r2, 'Direct').click();
  await next(d).click();
  await applyWizard(page, d);
  const gw = uciGet(GW, 'network.seg_hildirect.ipaddr').split('/')[0]!;
  expect(kernelMap()['1']?.[r2], 'no longer on the main network').toBeUndefined();
  await page.waitForTimeout(30_000);
  expect(trySh(GW, `ping -c1 -W2 ${AP} >/dev/null && echo ok`)).not.toBe('ok');
  await unpackRouter(GW);
  expect(await waitFor(() => reachable(AP), 90_000)).toBe(true);
  const log = sh(AP, 'cat /tmp/hil-ask.log').split('\n');
  expect(
    log.some((l) => l.startsWith(gw.replace(/\.\d+$/, '.')) && l.endsWith(`|${gw}`)),
    log.slice(-12).join(' ')
  ).toBe(true);
  await packRouter(GW, 12);
  proof('SEG-04', "a port untagged: a device there gets the segment's address");
});

test('@mutate @risky @segvlan SEG-05 The Wi-Fi name of a segment at the access point', async ({ page }) => {
  await signIn(page, GW);
  await enableVlan(page);
  const ssid = 'FluxHIL-AtAp';
  const d = await toPorts(page, 'HilAtAp', VLAN, ssid);
  await mode(d, r2, 'Trunk').click();
  await setRules(d, { lan: 'none' });
  await next(d).click();
  await applyWizard(page, d);
  await expect(cardOf(page, 'HilAtAp')).toBeVisible();
  expect(await waitFor(() => apBssidOf(AP, ssid) !== '', 120_000, 4000), 'on the air at R2').toBe(true);
  const dev = sh(AP, `iw dev | awk '/Interface/{i=$2} /ssid ${ssid}$/{print i}' | head -1`);
  const bridge = sh(AP, `basename $(readlink /sys/class/net/${dev}/master)`);
  expect(sh(AP, `ls /sys/class/net/${bridge}/brif`)).toContain(dev);
  expect(bridge, 'not in the main network').not.toBe('br-lan');
  proof('SEG-05', 'the Wi-Fi name is on air at R2, in the right bridge');
  const gw = uciGet(GW, 'network.seg_hilatap.ipaddr').split('/')[0]!;
  const p = probeWifi(GW, 'phy0', ssid, KEY, 'psk', true, apBssidOf(AP, ssid), '02:48:62:00:00:05', {
    out: '1.1.1.1',
    pc: onLan().address
  });
  expect(p.lease.startsWith(gw.replace(/\.\d+$/, '.')), p.detail.slice(-200)).toBe(true);
  expect(p.reach).toEqual({ out: true, pc: false });
  proof('SEG-05', "a device at R2 gets the segment's address and its rules");
});
test('@mutate @risky @segvlan SEG-05 The page says where the Wi-Fi of a segment is', async ({ page }) => {
  await signIn(page, GW);
  await enableVlan(page);
  const d = await toPorts(page, 'HilSays', VLAN, 'FluxHIL-Says');
  await next(d).click();
  const wizard = await d.innerText();
  await applyWizard(page, d);
  if (!(await waitFor(() => apBssidOf(AP, 'FluxHIL-Says') !== '', 60_000, 4000)))
    expect(`${wizard}\n${await main(page).innerText()}`).toMatch(
      /(this router only|only on this router|not on (the|your) access point|access points? (do|does) not)/i
    );
  proof('SEG-05', "if Flux does not do this, the page says that the segment's Wi-Fi is on this router only");
});
test('@mutate @risky @segvlan SEG-06 VLAN numbers that are in use', async ({ page }) => {
  await signIn(page, GW);
  await enableVlan(page);
  let d = await toPorts(page, 'HilNum', VLAN, null);
  await next(d).click();
  await applyWizard(page, d);
  d = await toPorts(page, 'HilNumB', VLAN + 1, null);
  const vlan = setting(d, 'VLAN Number');
  const said = d.locator('.notice', { hasText: 'To continue:' });
  const refused = async (id: number, why: RegExp) => {
    await vlan.fill(String(id));
    await expect(said).toContainText(why);
    await expect(next(d)).toBeDisabled();
    await vlan.fill(String(VLAN + 1));
    await expect(next(d)).toBeEnabled();
  };
  await refused(VLAN, new RegExp(`VLAN ${VLAN} is already in use \\(.*hilnum`, 'i'));
  proof('SEG-06', 'a VLAN number of another segment is refused and names it');
  await refused(1, /VLAN 1 is (already in use|used by your current management session)/);
  await d.getByRole('button', { name: 'Cancel' }).click();
  expect(Object.keys(kernelMap()), 'nothing changed').toEqual(['1']);
  proof('SEG-06', 'the number of the main network is refused');
});
test('@mutate @risky @segvlan SEG-13 Used templates offer VLANs nobody uses, each its own', async ({ page }) => {
  await signIn(page, GW);
  await enableVlan(page);
  const template = (name: string) =>
    page.locator('.seg-preset-btn').filter({ has: page.getByText(name, { exact: true }) });
  const offer = async (name: string) => Number(/VLAN (\d+)/.exec(await template(name).innerText())?.[1] ?? 0);
  const allDifferent = async (names: string[], when: string) => {
    const offers: number[] = [];
    for (const name of names) offers.push(await offer(name));
    expect(new Set(offers).size, `${when}: ${offers.join(', ')}`).toBe(names.length);
    expect(
      offers.filter((v) => !v || Object.keys(kernelMap()).includes(String(v))),
      `${when}: free numbers`
    ).toEqual([]);
  };
  for (const [name, slug] of [
    ['Guest', 'guest'],
    ['IoT', 'iot'],
    ['Guest 2', 'guest_2']
  ] as const) {
    await openSegments(page);
    const vlan = await offer(name);
    expect(vlan, `${name} promises a number`).toBeGreaterThan(1);
    expect(Object.keys(kernelMap()), 'nobody uses it').not.toContain(String(vlan));
    // Nothing is typed: name and number come from the template.
    await template(name).click();
    const d = page.getByRole('dialog', { name: 'New Network Segment' });
    await next(d).click();
    await wifiBox(d).fill(`FluxHIL-${slug}`);
    await keyBox(d).fill(KEY);
    await unfold(d);
    await expect(setting(d, 'VLAN Number')).toHaveValue(String(vlan));
    await next(d).click();
    await applyWizard(page, d);
    expect(uciGet(GW, `network.seg_${slug}_vlan.vlan`)).toBe(String(vlan));
    await openSegments(page);
    if (slug === 'iot') await allDifferent(['Guest 2', 'IoT 2', 'Kids', 'Cameras', 'Servers'], 'Guest and IoT used');
  }
  proof('SEG-13', 'with VLAN Mode a used template offers a VLAN nobody uses, and exactly that one is written');
  await allDifferent(['Guest 3', 'IoT 2', 'Kids', 'Cameras', 'Servers'], 'Guest used twice, IoT once');
  proof('SEG-13', 'with VLAN Mode no two templates offer the same VLAN, also after several of them were used');
});
