// Internet > Connection & VLAN: PPPoE (WAN-01, WAN-02) with R2 as the provider (lib/ispLine.ts). R2 gets the package
// rp-pppoe-server for the time of the test. R1 runs its own pppd as on a real line.
import { expect, test, type Page } from '@playwright/test';
import { ON_AP } from './lib/dut';
import {
  LINE,
  PUBLIC_NET,
  closeLine,
  ispDhcp,
  ispPppoe,
  ispStop,
  openLine,
  pppoeSecretsBack,
  resetLine,
  wanOnline,
  wanState
} from './lib/ispLine';
import { laptopBehindGateway, laptopOnline } from './lib/outside';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import {
  applyButton,
  applyWan,
  connectionType,
  field,
  formRow,
  livePanel,
  main,
  openWan,
  reloadWan,
  review,
  wanDevice
} from './lib/wanForm';

test.skip(ON_AP, 'Gateway rows');
const USER = 'hil-line@example.net';
const PASS = 'HilLine2468';
const MSS = 'hil_mss';
let packages: PackageState | null = null;
let r2Before: Record<string, string> = {};

test.beforeAll(async () => {
  test.setTimeout(600_000);
  packages = packageState(AP);
  r2Before = configSnapshot(AP);
  addPackage(AP, 'rp-pppoe-server');
  sh(AP, '/etc/init.d/pppoe-server stop; /etc/init.d/pppoe-server disable; true');
  await openLine();
});
test.beforeEach(async () => {
  test.setTimeout(900_000);
  await resetLine();
});
test.afterAll(async () => {
  test.setTimeout(600_000);
  laptopBehindGateway(false);
  trySh(AP, `nft delete table inet ${MSS}`);
  await closeLine();
  pppoeSecretsBack();
  if (packages) dropPackages(packages, ['rp-pppoe-server']);
  expect(changedConfigs(r2Before, configSnapshot(AP)), 'R2 as before').toEqual([]);
});

const pppdRuns = () => trySh(GW, "ps w | grep '[p]ppd' | grep -c pppoe-wan; true")?.trim() !== '0';
const password = (page: Page) => formRow(page, 'Password').locator('input').first();
async function fillPppoe(page: Page, user: string, pass: string, vlan = '') {
  await openWan(page);
  await wanDevice(page).selectOption(LINE);
  await connectionType(page).selectOption('pppoe');
  await field(page, 'Username').fill(user);
  await password(page).fill(pass);
  if (vlan) await field(page, 'ISP VLAN ID').fill(vlan);
}
async function pppOnline() {
  const s = await wanOnline(PUBLIC_NET, 90_000);
  expect(s.device).toBe('pppoe-wan');
  return s;
}

test('@mutate @isppp WAN-01 PPPoE: session, route, MTU, large download, MSS clamp, password hidden, back to DHCP', async ({
  page
}) => {
  ispPppoe(USER, PASS);
  await fillPppoe(page, USER, PASS);
  await expect(password(page), 'the password is dots').toHaveAttribute('type', 'password');
  const shown = await applyWan(page);
  expect(shown).toContain(USER);
  expect(shown, 'the review does not show the password').not.toContain(PASS);
  const s = await pppOnline();
  expect(pppdRuns()).toBe(true);
  expect(sh(GW, 'ip route show default'), 'one default route, on the line').toMatch(/^default .*dev pppoe-wan/);
  expect(Number(sh(GW, 'cat /sys/class/net/pppoe-wan/mtu'))).toBe(1492);
  proof('WAN-01', 'R2 as the PPPoE provider: pppd is up, the default route is on pppoe-wan, MTU 1492');

  expect(sh(GW, 'nslookup openwrt.org 127.0.0.1 2>&1')).toMatch(/Address:?\s+\d+\.\d+\.\d+\.\d+/);
  expect(
    sh(
      GW,
      "curl -s -m 60 -o /dev/null -w '%{size_download}' 'https://speed.cloudflare.com/__down?bytes=5000000'",
      90_000
    )
  ).toBe('5000000');
  proof('WAN-01', 'a name resolves and an https download of 5 MB works through the line');

  shIn(
    AP,
    'nft -f -',
    `table inet ${MSS} {
  chain see { type filter hook prerouting priority -290; iifname "ppp*" tcp flags & (syn|ack) == syn counter comment "all"; iifname "ppp*" tcp flags & (syn|ack) == syn tcp option maxseg size > 1452 counter comment "big"; }
}
`
  );
  laptopBehindGateway(true);
  expect(laptopOnline(), 'this computer opens a page through R1').toBe(true);
  laptopBehindGateway(false);
  const count = (what: string) =>
    Number(new RegExp(`packets (\\d+) bytes \\d+ comment "${what}"`).exec(sh(AP, `nft list table inet ${MSS}`))?.[1]);
  expect(count('all'), 'new connections came through the line').toBeGreaterThan(0);
  expect(count('big'), 'connections that ask for more than the line carries').toBe(0);
  proof('WAN-01', "a device's connections get their packet size lowered to the line (MSS clamp)");

  expect(trySh(GW, `logread | grep -c '${PASS}'; true`)?.trim(), 'password in the system log').toBe('0');
  await reloadWan(page);
  await expect(password(page)).toHaveAttribute('type', 'password');
  proof('WAN-01', 'the password is masked on the page and in the review, and is not in the system log');
  await expect(connectionType(page)).toHaveValue('pppoe');
  await expect(field(page, 'Username')).toHaveValue(USER);
  await expect(livePanel(page)).toContainText(s.address);
  await expect(livePanel(page)).toContainText('PPPoE');
  proof('WAN-01', 'a reload shows PPPoE, the user name and the live address');

  // The router never sends the password to the page, so the field is empty although one is saved.
  await expect(password(page)).toHaveValue('');
  await field(page, 'MTU').fill('1480');
  await applyWan(page);
  expect(uciGet(GW, 'network.wan.mtu')).toBe('1480');
  expect(uciGet(GW, 'network.wan.password') === PASS, 'the saved password is still there').toBe(true);
  await pppOnline();
  await reloadWan(page);
  proof(
    'WAN-01',
    'another setting changed later with the password field left empty: the saved password stays and the line comes back'
  );

  ispStop();
  ispDhcp();
  await connectionType(page).selectOption('dhcp');
  await applyWan(page);
  await wanOnline(PUBLIC_NET);
  expect([uciGet(GW, 'network.wan.username'), uciGet(GW, 'network.wan.password')]).toEqual(['', '']);
  expect(await waitFor(() => !pppdRuns(), 20_000), 'pppd ended').toBe(true);
  proof('WAN-01', 'back to DHCP takes user name and password out of the configuration');
});

test('@mutate @isppp WAN-01 PPPoE over an ISP VLAN', async ({ page }) => {
  ispPppoe(USER, PASS, 35);
  await fillPppoe(page, USER, PASS, '35');
  await applyWan(page);
  await pppOnline();
  expect(uciGet(GW, 'network.wan.device')).toBe(`${LINE}.35`);
  expect(
    sh(GW, "tr '\\0' ' ' < /proc/$(ps w | grep '[p]ppd' | grep pppoe-wan | awk '{print $1}' | head -1)/cmdline")
  ).toContain(`nic-${LINE}.35`);
  proof('WAN-01', 'with an ISP VLAN the session runs over the tagged port');
});

/** A wrong account cannot be kept: Flux takes a change back that leaves the line dead. So it is there from outside. */
function wrongAccount() {
  sh(
    GW,
    `uci batch <<'EOF'
set network.wan.proto='pppoe'
set network.wan.device='${LINE}'
set network.wan.username='${USER}'
set network.wan.password='wrong-one'
commit network
EOF
ubus call network reload`
  );
}

test('@mutate @isppp WAN-02 PPPoE with a wrong password: refused in the log; the right one works without a restart', async ({
  page
}) => {
  ispPppoe(USER, PASS);
  const t0 = sh(GW, 'date +%s');
  wrongAccount();
  const refusals = () => sh(GW, "logread | grep pppd | grep -ciE 'authentication failed|auth.*fail'; true").trim();
  expect(await waitFor(() => Number(refusals()) > 0, 60_000), `pppd reports the refusal (since ${t0})`).toBe(true);
  expect(wanState().address).toBe('');
  proof('WAN-02', 'R2 as the PPPoE provider refuses the password: no address, the refusal is in the system log');

  await openWan(page);
  await password(page).fill(PASS);
  await applyWan(page);
  await pppOnline();
  proof('WAN-02', 'with the right password the line comes up without a restart');

  const before = configSnapshot(GW);
  await field(page, 'Username').fill('');
  await applyButton(page).click();
  await expect(page.locator('.toast').filter({ hasText: 'Enter the PPPoE username' }).first()).toBeVisible();
  await expect(review(page)).toHaveCount(0);
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  expect(uciChanges(GW)).toBe('');
  proof('WAN-02', 'an empty user name is refused, nothing written');
});

test('@mutate @isppp WAN-02 The Internet page gives the reason: user name or password refused', async ({ page }) => {
  ispPppoe(USER, PASS);
  wrongAccount();
  await page.waitForTimeout(25_000);
  await openWan(page);
  await expect(main(page)).toContainText(/(did not accept|refused|rejected|wrong)[\s\S]*(user ?name|password)/i, {
    timeout: 30_000
  });
  proof('WAN-02', 'the page says that the provider refused user name or password, not only Disconnected');
});
