// Devices with a real Wi-Fi device (lib/lanDevice.ts: R2's 2.4 GHz radio as a client of R1):
// DEV-01 panel buttons | DEV-02 Kick | DEV-03 Kick on an access point that is not signed in | DEV-04 private address |
// DEV-05 IPv6 only / no address | DEV-09 names | DEV-11 Delete static IP of a blocked, limited device | DEV-12 Wake.
// DEV-06, 07, 08: s0-limits. DEV-10: s0-gw-more. DEV-13: s0-cut-now.
import { test, expect, type Locator, type Page } from '@playwright/test';
import { DUT, ON_AP, apBssidOf, expectColumn, rowId } from './lib/dut';
import { joinLan, type LanDevice } from './lib/lanDevice';
import { proof } from './lib/proof';
import { dnsmasqUp } from './lib/refused';
import {
  AP,
  changedConfigs,
  configSnapshot,
  dropLease,
  GW,
  mainWifi,
  restoreConfigs,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { openRoute, signIn, useGatewayPassword } from './lib/ui';
import { cleanupProbe, probeWifiHeld, releaseProbe } from './lib/wifiClient';

test.skip(ON_AP, 'Gateway rows');

const main = (page: Page) => page.locator('.main');
const LAPTOP = '80:CA:52:FD:54:6B';
let before: Record<string, string> = {};

test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(() => {
  const left = restoreConfigs(DUT, before);
  if (left.length) console.log(`devices: ${left.join(', ')} put back`);
  expect(dnsmasqUp(), 'DNS and DHCP run at the end').toBe('up');
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

/** Seconds this device has been on the router's Wi-Fi, -1 when it is not. */
const connectedFor = (ip: string, mac: string) =>
  Number(
    sh(
      ip,
      `for i in $(iw dev | sed -n 's/.*Interface \\(.*-ap[0-9]*\\)$/\\1/p'); do iw dev $i station get ${mac.toLowerCase()} 2>/dev/null | sed -n 's/.*connected time:[^0-9]*\\([0-9]*\\).*/\\1/p'; done | head -1`
    ) || -1
  );
/** Presses `kick` and proves that the router dropped the device, that it came back and that nothing was written. */
async function kicked(page: Page, ip: string, mac: string, kick: Locator, said: RegExp) {
  expect(await waitFor(() => connectedFor(ip, mac) > 15, 60_000), 'on the Wi-Fi for a while').toBe(true);
  const old = connectedFor(ip, mac);
  await kick.click();
  await expect(page.locator('.toast-msg').filter({ hasText: said }).first()).toBeVisible({ timeout: 30_000 });
  expect(
    await waitFor(
      () => {
        const t = connectedFor(ip, mac);
        return t >= 0 && t < old;
      },
      60_000,
      1000
    ),
    'dropped, and back with a new connection'
  ).toBe(true);
  expect(changedConfigs(before, configSnapshot(DUT)), 'a kick writes nothing').toEqual([]);
}
const said = (page: Page, re: RegExp) => page.locator('.toast-msg').filter({ hasText: re }).first();
const rowOf = (page: Page, mac: string) => main(page).locator('tbody tr').filter({ hasText: mac.toUpperCase() });

async function listed(page: Page, mac: string): Promise<Locator> {
  const row = rowOf(page, mac);
  await expect(async () => {
    await page.reload();
    await signIn(page, DUT, 'devices');
    await openRoute(page, 'devices');
    await expect(row).toHaveCount(1, { timeout: 20_000 });
  }).toPass({ timeout: 120_000 });
  return row;
}
async function openPanel(page: Page, mac: string): Promise<Locator> {
  await (
    await listed(page, mac)
  )
    .locator('td')
    .first()
    .click({ position: { x: 12, y: 12 } }); // the name cell; the middle holds "Reserve <ip>"
  const panel = page.getByRole('dialog', { name: 'Device details' });
  await expect(panel.locator('#dr-name')).toBeVisible({ timeout: 30_000 });
  return panel;
}
/** Names of the Flux firewall rules that hold this MAC (block, pause). */
const rulesFor = (mac: string) =>
  sh(DUT, `nft list table inet fw4 | grep -i '${mac}' | grep -ciE 'drop|reject' || true`);

test.describe('with a device on the Gateway', () => {
  let dev: LanDevice;
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    dev = await joinLan();
  });
  test.afterAll(async () => {
    test.setTimeout(120_000);
    await dev?.stop();
  });

  test(`@mutate @devs ${rowId('DEV-01')} Buttons in the device panel: Wi-Fi and wired device`, async ({ page }) => {
    test.setTimeout(500_000);
    await signIn(page, DUT);
    const panel = await openPanel(page, dev.mac);
    const b = (name: RegExp) => panel.getByRole('button', { name });
    for (const name of [/^Pause Internet$/, /^Block Internet$/, /^Kick$/, /^Wake$/])
      await expect(b(name)).toBeEnabled();
    expect(rulesFor(dev.mac), 'no rule yet').toBe('0');
    for (const [on, off] of [
      [/^Pause Internet$/, /^Resume Internet$/],
      [/^Block Internet$/, /^Unblock Internet$/]
    ] as const) {
      await b(on).click();
      await expect(b(off), 'the button turns round').toBeEnabled({ timeout: 90_000 });
      expect(dev.online(), 'no internet').toBe(false);
      await b(off).click();
      await expect(b(on)).toBeEnabled({ timeout: 90_000 });
      expect(await waitFor(() => dev.online(), 20_000), 'internet again').toBe(true);
    }
    proof('DEV-01', 'Wi-Fi device: Pause, Block, Kick and Wake; the buttons follow the state at once');
    const wired = await openPanel(page, LAPTOP);
    await expect(wired.getByRole('button', { name: /^Wake$/ })).toBeEnabled();
    await expect(wired.getByRole('button', { name: /^Pause Internet$/ })).toBeVisible();
    await expect(wired.getByRole('button', { name: /^Kick$/ }), 'a cable cannot be kicked').toHaveCount(0);
    proof('DEV-01', 'wired device: no Kick, Wake is there');
  });

  test(`@mutate @devs ${rowId('DEV-02')} Kick in the row and in the device panel`, async ({ page }) => {
    test.setTimeout(500_000);
    await signIn(page, DUT);
    const row = await listed(page, dev.mac);
    await kicked(page, DUT, dev.mac, row.getByRole('button', { name: 'Kick' }), /^Disconnected .* from Wi-Fi/);
    expect(await waitFor(() => dev.online(), 30_000), 'online again, not blocked').toBe(true);
    expect(rulesFor(dev.mac)).toBe('0');
    proof('DEV-02', 'Kick in the row: the router drops it, it comes back, nothing is blocked or written');
    const panel = await openPanel(page, dev.mac);
    await kicked(page, DUT, dev.mac, panel.getByRole('button', { name: 'Kick' }), /^Disconnected .* from Wi-Fi/);
    proof('DEV-02', 'Kick in the device panel');
  });

  test(`@mutate @devs ${rowId('DEV-09')} Device names at the limit`, async ({ page }) => {
    test.setTimeout(900_000);
    const answers = (name: string) =>
      sh(
        DUT,
        `nslookup -type=a ${name}.lan 127.0.0.1 2>/dev/null | sed -n '/^Name/,$ s/^Address[^:]*: *//p' | tr '\\n' ' '`
      ).trim();
    const saved = () => sh(DUT, `uci show dhcp | grep '\\.name=' | sed "s/.*='\\(.*\\)'/\\1/"`);
    await signIn(page, DUT);
    const save = async (mac: string, name: string) => {
      await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
      const row = await listed(page, mac);
      await row.getByRole('button', { name: 'Rename device', exact: true }).click();
      await row.getByRole('textbox', { name: 'Device name' }).fill(name);
      await row.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.locator('.toast').first()).toBeVisible({ timeout: 120_000 });
      await page.waitForTimeout(1500);
      const text = (await page.locator('.toast').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
      console.log(
        `DEV-09 "${name.slice(0, 70)}" (${name.length}): page "${text}"; saved "${saved()}"; DNS ${dnsmasqUp()}`
      );
      return text;
    };
    const wrong: string[] = [];
    const check = (ok: boolean, what: string) => {
      if (!ok) wrong.push(what);
      return ok;
    };

    const long = `a${'b'.repeat(61)}c`;
    await save(dev.mac, long);
    if (
      check(saved() === long && answers(long) === dev.ip, `63 characters: saved "${saved()}", DNS "${answers(long)}"`)
    )
      proof('DEV-09', '63 characters: saved, DNS answers it');

    let text = await save(dev.mac, `${long}d`);
    if (
      check(
        saved() === long && dnsmasqUp() === 'up' && /63/.test(text),
        `64 characters: saved "${saved()}", DNS ${dnsmasqUp()}, page "${text}"`
      )
    )
      proof('DEV-09', '64 characters: refused, nothing written, DNS and DHCP keep running');
    if (dnsmasqUp() !== 'up') restoreConfigs(DUT, before);

    text = await save(dev.mac, 'Müllers Küche');
    if (
      check(
        saved() === 'Mullers-Kuche' && text.includes('Mullers-Kuche'),
        `umlauts: saved "${saved()}", page "${text}"`
      )
    )
      proof('DEV-09', 'umlauts and spaces: saved as a valid name and the page says which');

    const old = saved();
    text = await save(dev.mac, '😀🎉');
    if (
      check(
        old !== '' && saved() === old && !/renamed/i.test(text),
        `only emoji: "${old}" became "${saved()}", page "${text}"`
      )
    )
      proof('DEV-09', 'only emoji: refused, the old name stays');

    await save(dev.mac, 'hil-same');
    text = await save(LAPTOP, 'hil-same');
    if (
      check(
        saved() === 'hil-same\nhil-same' && dnsmasqUp() === 'up' && /also/i.test(text),
        `two with one name: saved "${saved()}", DNS ${dnsmasqUp()}, page "${text}"`
      )
    )
      proof('DEV-09', 'two devices with one name: saved and said, DNS keeps running');
    expect(wrong, 'device names').toEqual([]);
  });

  test(`@mutate @devs ${rowId('DEV-11')} Delete static IP of a blocked and limited device`, async ({ page }) => {
    test.setTimeout(700_000);
    await signIn(page, DUT);
    const row = await listed(page, dev.mac);
    await row.getByRole('button', { name: `Reserve ${dev.ip}`, exact: true }).click();
    await expect(said(page, /^Static IP .* set for/)).toBeVisible({ timeout: 120_000 });
    let panel = await openPanel(page, dev.mac);
    await panel
      .locator('label.toggle')
      .filter({ has: page.getByLabel('Enable bandwidth limit') })
      .click();
    await panel.locator('#dr-bw-down').fill('5');
    await panel.locator('#dr-bw-up').fill('5');
    const saveLimit = panel
      .locator('#dr-bw-up')
      .locator('xpath=ancestor::div[contains(@class,"panel-b")]')
      .getByRole('button', { name: 'Save' });
    await saveLimit.click();
    await expect(saveLimit, 'saved: nothing left to save').toBeDisabled({ timeout: 90_000 });
    await expect(panel.getByRole('button', { name: /^Block Internet$/ })).toBeEnabled({ timeout: 60_000 });
    await panel.getByRole('button', { name: /^Block Internet$/ }).click();
    await expect(panel.getByRole('button', { name: /^Unblock Internet$/ })).toBeEnabled({ timeout: 90_000 });
    const others = (c: Record<string, string>) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'dhcp'));
    const limited = others(configSnapshot(DUT));
    expect(changedConfigs(others(before), limited).length, 'the block and the limit are written').toBeGreaterThan(0);
    expect(dev.online(), 'blocked').toBe(false);

    panel = await openPanel(page, dev.mac);
    await panel.getByRole('button', { name: /^Delete static IP/ }).click();
    const confirmModal = page.getByRole('dialog', { name: /^Delete static IP for / });
    await expect(confirmModal).toBeVisible({ timeout: 10_000 });
    await confirmModal.getByRole('button', { name: 'Delete static IP', exact: true }).click();
    await expect(said(page, /^Static IP removed/)).toBeVisible({ timeout: 120_000 });
    expect(sh(DUT, `uci show dhcp | grep -c "\\.ip='${dev.ip}'" || true`), 'no reservation left').toBe('0');
    expect(changedConfigs(limited, others(configSnapshot(DUT))), 'block and limit untouched').toEqual([]);
    expect(dev.online(), 'still blocked').toBe(false);
    await expect(panel.getByRole('button', { name: /^Unblock Internet$/ })).toBeVisible();
    await expect(panel.locator('#dr-bw-down')).toHaveValue('5');
    proof('DEV-11', 'blocked and limited device: Delete static IP leaves block and limit in place');
  });

  test(`@mutate @devs ${rowId('DEV-12')} Wake: one packet on the LAN; without the package a hint`, async ({ page }) => {
    test.setTimeout(300_000);
    await signIn(page, DUT);
    const row = await listed(page, dev.mac);
    const wake = row.getByRole('button', { name: 'Wake' });
    try {
      sh(
        DUT,
        'nft add table netdev hilwol && nft add chain netdev hilwol eg "{ type filter hook egress device \\"br-lan\\" priority 0; }" && nft add rule netdev hilwol eg ether type 0x0842 counter'
      );
      await wake.click();
      await expect(said(page, /^Wake signal sent to/)).toBeVisible({ timeout: 30_000 });
      expect(sh(DUT, 'nft list chain netdev hilwol eg | sed -n "s/.*counter packets \\([0-9]*\\) .*/\\1/p"')).toBe('1');
      proof('DEV-12', 'Wake sends one magic packet on the LAN');
      // As on a router without the package: the program is out of the way for a moment.
      sh(DUT, 'mv /usr/bin/etherwake /usr/bin/etherwake.hil');
      await wake.click();
      await expect(said(page, /etherwake.*installed|install.*etherwake/i)).toBeVisible({ timeout: 30_000 });
      proof('DEV-12', 'without the package: a clear hint');
    } finally {
      sh(
        DUT,
        '[ ! -e /usr/bin/etherwake.hil ] || mv /usr/bin/etherwake.hil /usr/bin/etherwake; nft delete table netdev hilwol; ls /usr/bin/etherwake'
      );
    }
  });

  test(`@mutate @devs ${rowId('DEV-05')} A device with IPv6 only, then without any address`, async ({ page }) => {
    test.setTimeout(400_000);
    const mac = dev.mac.toLowerCase();
    const lease = sh(DUT, `grep -i '${mac}' /tmp/dhcp.leases`);
    const forget = () =>
      sh(
        DUT,
        `for a in $(ip -4 neigh show dev br-lan | awk '/${mac}/{print $1}'); do ip neigh del $a dev br-lan; done; true`
      );
    try {
      dropLease(DUT, mac);
      sh(AP, `ip addr del ${dev.ip}/32 dev hilsta`);
      forget();
      const v6 = sh(AP, "ip -6 addr show dev hilsta scope link | sed -n 's/.*inet6 \\([^/]*\\).*/\\1/p'");
      expect(v6, 'the device has an IPv6 address').toMatch(/^fe80:/);
      // From the device: R2's own firewall answers nobody on its test interface, but R1 learns the address this way.
      const gw6 = sh(DUT, "ip -6 addr show dev br-lan scope link | sed -n 's/.*inet6 \\([^/]*\\).*/\\1/p' | head -1");
      trySh(AP, `ping -6 -c 3 -W 2 ${gw6}%hilsta; true`);
      expect(
        sh(DUT, `ip -6 neigh show dev br-lan | grep -i '${mac}' || true`),
        'the Gateway knows the IPv6 device'
      ).not.toBe('');
      for (const [what, name] of [
        ['IPv6 only', 'IPv6 only: listed, no Reserve that cannot work'],
        ['no address', 'no address at all: listed, no Reserve that cannot work']
      ] as const) {
        if (what === 'no address') {
          sh(AP, 'ip -6 addr flush dev hilsta');
          sh(
            DUT,
            `for a in $(ip -6 neigh show dev br-lan | awk '/${mac}/{print $1}'); do ip -6 neigh del $a dev br-lan; done; true`
          );
        }
        forget();
        const row = await listed(page, dev.mac);
        const text = (await row.innerText()).replace(/\s+/g, ' ');
        console.log(`DEV-05 ${what}: ${text}`);
        expect(text).not.toMatch(/undefined|null|NaN/);
        await expect(row.getByRole('button', { name: /^Reserve/ })).toHaveCount(0);
        await expect(row.getByRole('button', { name: /^No (IPv4 address|address yet)$/ })).toBeDisabled();
        proof('DEV-05', name);
      }
    } finally {
      trySh(
        AP,
        `ip addr add ${dev.ip}/32 dev hilsta 2>/dev/null; ip route replace ${GW}/32 dev hilsta src ${dev.ip} table 177; ip route replace default via ${GW} dev hilsta src ${dev.ip} onlink table 177; true`
      );
      sh(DUT, `grep -qi '${mac}' /tmp/dhcp.leases || echo '${lease}' >> /tmp/dhcp.leases`);
    }
  });

  test(`@mutate @devs ${rowId('DEV-04')} A phone with a private address: marked; with the next address a new device`, async ({
    page
  }) => {
    test.setTimeout(700_000);
    await signIn(page, DUT);
    const panel = await openPanel(page, dev.mac);
    const note = (await panel.innerText()).match(/[^\n]*private[^\n]*(\n[^\n]*){0,2}/i)?.[0] ?? '';
    console.log(`DEV-04 the panel says: ${note.replace(/\s+/g, ' ') || 'nothing'}`);
    await panel.getByRole('button', { name: /^Block Internet$/ }).click();
    await expect(panel.getByRole('button', { name: /^Unblock Internet$/ })).toBeEnabled({ timeout: 90_000 });
    expect(dev.online()).toBe(false);
    const first = dev.mac;
    await dev.stop();
    dev = await joinLan('06:00:5e:44:55:77');
    expect(dev.online(), 'the new address is not blocked').toBe(true);
    await expect(await listed(page, dev.mac)).not.toContainText(/blocked/i);
    await expect(rowOf(page, first), 'the old one is still listed as blocked').toContainText(/blocked/i);
    proof('DEV-04', 'with a new address it is a new device: not blocked, another lease');
    expect(note, 'the panel says that the address can change and what then stops working').toMatch(/static IP|block/i);
    proof('DEV-04', 'marked as a private address, with what that means for a static IP or a block');
  });
});

test(`@mutate @devs ${rowId('DEV-03')} Kick a device on an access point: asks to sign in first, then done on R2`, async ({
  browser
}) => {
  test.setTimeout(500_000);
  const mac = '02:48:03:00:00:d3';
  const beforeAp = configSnapshot(AP);
  const sec = mainWifi(AP);
  const [ssid, key] = [uciGet(AP, `${sec}.ssid`), uciGet(AP, `${sec}.key`)];
  const held = probeWifiHeld(GW, 'phy0', ssid, key, 450, mac, apBssidOf(AP, ssid)).catch((e: Error) => e);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    expect(await waitFor(() => connectedFor(AP, mac) >= 0, 90_000, 3000), 'the client is on R2').toBe(true);
    const page = await ctx.newPage();
    const direct: string[] = [];
    page.on('request', (r) => {
      const b = r.postData() ?? '';
      if (b.includes('del_client') && !b.includes('"flux.ap"')) direct.push(b.slice(0, 200));
    });
    await signIn(page, DUT, 'devices');
    await page.reload(); // the typed password is gone: no silent sign-in on R2
    const signInButton = main(page).getByRole('button', { name: /^Sign in to / });
    await expect(signInButton, 'the page asks to sign in to R2').toBeVisible({ timeout: 60_000 });
    const row = rowOf(page, mac);
    await expect(row).toHaveCount(1, { timeout: 60_000 });
    const early = row.getByRole('button', { name: 'Kick' });
    console.log(`DEV-03 before the sign-in: Kick shown ${await early.count()} times`);
    if (await early.count()) {
      const t = connectedFor(AP, mac);
      await early.click();
      await page.waitForTimeout(3000);
      console.log(
        `DEV-03 Kick without a session: "${(await page.locator('.toast').allInnerTexts()).join(' ')}", ${t} s then, ${connectedFor(AP, mac)} s now`
      );
    }
    expect(direct, "never on the Gateway's own Wi-Fi").toEqual([]);
    proof('DEV-03', "not signed in: no Kick reaches the Gateway's own Wi-Fi, the page asks to sign in");
    await signInButton.click();
    expect(await useGatewayPassword(page), 'the sign-in window').toBe(true);
    await expect(row.getByRole('button', { name: 'Kick' })).toBeEnabled({ timeout: 60_000 });
    await kicked(page, AP, mac, row.getByRole('button', { name: 'Kick' }), /^Disconnected .* from Wi-Fi/);
    expect(direct).toEqual([]);
    proof('DEV-03', 'after signing in the device is dropped on R2 and comes back');

    await openRoute(page, 'beacons');
    await main(page).locator('tr').filter({ hasText: AP }).getByRole('button', { name: 'Manage' }).click();
    await page
      .getByRole('tab', { name: /^Clients/ })
      .or(page.getByRole('button', { name: /^Clients/ }))
      .first()
      .click();
    const client = page.locator('tr').filter({ hasText: new RegExp(mac, 'i') });
    await expect(client).toHaveCount(1, { timeout: 60_000 });
    proof('BCN-14', 'a Wi-Fi device is listed although the access point knows no address of it (HW-105)');
    await kicked(page, AP, mac, client.getByRole('button', { name: 'Kick' }), /kick|disconnect/i);
    proof('DEV-02', 'Kick in Clients of an access point');
    expect(changedConfigs(beforeAp, configSnapshot(AP)), 'nothing written on R2').toEqual([]);
  } finally {
    await ctx.close();
    releaseProbe(GW);
    await held;
    cleanupProbe(GW);
    trySh(GW, 'rm -f /tmp/hilsta.stop');
  }
});
