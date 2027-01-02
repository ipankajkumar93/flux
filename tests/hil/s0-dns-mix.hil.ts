// Names next to other programs. DNS-01 a guest and the names of the main network | DNS-04 adblock, custom DNS, banIP and
// AdGuard Home in several mixes | DNS-06 a device that asks another DNS server. This computer and R2 are the devices.
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, apBssidOf, expectColumn } from './lib/dut';
import { dropClients, joinClient } from './lib/guests';
import { askDns, run } from './lib/laptop';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  restoreConfigs,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { clickIfShown, keepChanges, openRoute, pickTab, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows: DNS for the LAN is the Gateway');
const AD = 'doubleclick.net';
const NORMAL = 'neverssl.com';
const main = (page: Page) => page.locator('.main');
const toast = (page: Page, text: string | RegExp) => page.locator('.toast').filter({ hasText: text }).first();
const card = (page: Page, text: string) => main(page).locator('.gcard').filter({ hasText: text });
let before: Record<string, string> = {};
let packages: PackageState;

test.beforeEach(() => {
  test.setTimeout(1_800_000);
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  packages = packageState(GW);
  expect(askDns(AD), `${AD} resolves before the test`).toBe('address');
});
test.afterEach(() => {
  test.setTimeout(900_000);
  dropClients(AP);
  let dropErr: unknown;
  try {
    dropPackages(packages, ['adblock', 'banip', 'adguardhome'], ['/etc/adblock', '/etc/banip', '/etc/adguardhome']);
  } catch (e) {
    dropErr = e;
  }
  restoreConfigs(GW, before);
  sh(
    GW,
    '/etc/init.d/network reload; wifi reload; /etc/init.d/firewall restart >/dev/null 2>&1; /etc/init.d/dnsmasq restart; sleep 3; true',
    60_000
  );
  if (dropErr) throw dropErr;
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  expect(askDns(AD), 'names resolve as before').toBe('address');
});

async function turn(page: Page, label: string, on: boolean): Promise<void> {
  await openRoute(page, 'protection-adblock');
  await page.reload();
  await expect(card(page, label).locator('.statechip')).toBeVisible({ timeout: 60_000 });
  const box = main(page).getByRole('checkbox', { name: label });
  if ((await box.isChecked()) === on) return;
  await box.setChecked(on, { force: true });
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^(Turn on|Continue|Yes)/ }), 3000);
  await expect(toast(page, `Turned ${on ? 'on' : 'off'}: ${label}`)).toBeVisible({ timeout: 180_000 });
}
const blocks = async (want: boolean, when: string) =>
  expect(await waitFor(() => askDns(AD) === (want ? 'blocked' : 'address'), 300_000, 5000), `${when}: ${AD}`).toBe(
    true
  );
async function adblockOn(page: Page): Promise<void> {
  addPackage(GW, 'adblock');
  await turn(page, 'Block ads & trackers', true);
  const done = () => /status\s*:\s*enabled/.test(trySh(GW, '/etc/init.d/adblock status 2>&1; true', 30_000) ?? '');
  expect(await waitFor(done, 300_000, 5000), 'adblock has its lists').toBe(true);
  await blocks(true, 'adblock on');
}
/** Programs that listen on port 53 (UDP and TCP, IPv4 and IPv6). */
const owners = () => [
  ...new Set(
    sh(GW, "netstat -lntup 2>/dev/null | awk '$4 ~ /:53$/ {print $NF}'")
      .split('\n')
      .map((l) => l.trim().replace(/^\d+\//, ''))
      .filter(Boolean)
  )
];
async function customDns(page: Page, preset: string): Promise<void> {
  await openRoute(page, 'local-network');
  await pickTab(page, 'DNS & Local Names').click();
  await main(page).getByRole('button', { name: preset }).first().click();
  await main(page).getByRole('button', { name: 'Save DNS' }).click();
  await clickIfShown(
    page.locator('[role="dialog"][aria-labelledby="ca-title"]').getByRole('button', { name: /Keep/ }),
    8000
  );
  expect(await waitFor(() => uciChanges(GW) === '', 60_000)).toBe(true);
}

test('@mutate @dnsmix DNS-04 adblock, custom DNS, banIP and AdGuard Home in turn', async ({ page }) => {
  await signIn(page, GW);
  const seen: string[] = [];
  const state = async (when: string, blocked: boolean) => {
    await blocks(blocked, when);
    const who = owners();
    seen.push(`${when}: ${who.join(' + ')}`);
    expect(who, `${when}: one program on port 53`).toHaveLength(1);
    expect(askDns(NORMAL), when).toBe('address');
    const r2 = trySh(AP, `nslookup ${NORMAL} ${GW} 2>&1 | grep -v ':53' | grep -c 'Address.*[1-9]'; true`);
    expect(Number(r2), `${when}: from the access point`).toBeGreaterThan(0);
  };
  await state('nothing', false);
  await customDns(page, 'Cloudflare');
  expect(sh(GW, 'cat /var/etc/dnsmasq.conf.*')).toContain('server=1.1.1.1');
  await state('custom DNS', false);
  await adblockOn(page);
  await state('custom DNS + adblock', true);
  proof('DNS-04', 'a listed name stays blocked with custom DNS on');
  addPackage(GW, 'banip');
  await turn(page, 'Block dangerous sites', true);
  await state('custom DNS + adblock + banIP', true);
  addPackage(GW, 'adguardhome');
  sh(GW, '/etc/init.d/adguardhome start; sleep 8; true');
  await state('all four', true);
  await customDns(page, "Use ISP's DNS");
  await state('adblock + banIP + AdGuard Home', true);
  await turn(page, 'Block ads & trackers', false);
  sh(GW, '/etc/init.d/adblock stop; apk del adblock 2>&1 | tail -1; /etc/init.d/dnsmasq restart; sleep 3', 120_000);
  await state('banIP + AdGuard Home', false);
  expect(sh(GW, 'pidof AdGuardHome'), 'AdGuard Home runs').not.toBe('');
  expect(run('curl', ['-s', '-m', '8', '-o', '/dev/null', '-w', '%{http_code}', '-L', `http://${GW}:3000/`])).toBe(
    '200'
  );
  expect(sh(GW, 'nft list table inet banIP | head -3'), 'banIP filters').toContain('banIP');
  sh(GW, '/etc/init.d/adguardhome stop; apk del adguardhome 2>&1 | tail -1; true', 120_000);
  await state('banIP', false);
  await adblockOn(page);
  await state('banIP + adblock', true);
  proof('DNS-04', 'after removing one of them the others still work');
  console.log(`DNS-04\n${seen.join('\n')}`);
  proof('DNS-04', 'one program owns port 53 in every state');
  proof('DNS-04', 'names resolve in every state: adblock, custom DNS, banIP, AdGuard Home, and mixes of them');
});

test('@mutate @dnsmix DNS-06 A device that asks another DNS server is not filtered', async ({ page }) => {
  await signIn(page, GW);
  await adblockOn(page);
  // R2 is a device on the LAN; its way out is the Gateway.
  expect(sh(AP, 'ip -4 route show default')).toContain(`via ${GW}`);
  const asks = (server: string) =>
    trySh(AP, `nslookup ${AD} ${server} 2>&1 | grep -v ':53' | grep -q 'Address.*[1-9]' && echo address || echo none`);
  expect(asks(GW), 'asked at the Gateway').toBe('none');
  expect(asks('9.9.9.9'), 'asked at another server').toBe('address');
  proof('DNS-06', 'a device that asks another DNS server passes the blocklist');
});
test('@mutate @dnsmix DNS-06 The page says so', async ({ page }) => {
  await signIn(page, GW);
  await adblockOn(page);
  await expect(main(page)).toContainText(/(private DNS|own DNS|another DNS|other DNS|different DNS)/i, {
    timeout: 15_000
  });
  proof('DNS-06', 'the page that offers blocking says so');
});

test('@mutate @dnsmix DNS-01 A guest and the names of the main network', async ({ page }) => {
  expect(uciGet(GW, 'network.guest'), 'starts without a guest network').toBe('');
  sh(
    GW,
    `uci set dhcp.hilname=domain; uci set dhcp.hilname.name='hil-secret.lan'; uci set dhcp.hilname.ip='192.168.1.241'; uci commit dhcp; /etc/init.d/dnsmasq reload; sleep 3`
  );
  expect(run('dig', ['+short', `@${GW}`, 'hil-secret.lan', 'A']), 'control: the LAN gets it').toBe('192.168.1.241');
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await main(page).getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  const sec = sh(GW, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='guest'$/\\1/p"`)
    .split('\n')
    .find((s) => uciGet(GW, `wireless.${s}.device`) === 'radio0');
  expect(sec, 'a guest Wi-Fi at 2.4 GHz').toBeTruthy();
  const ssid = uciGet(GW, `wireless.${sec}.ssid`);
  expect(await waitFor(() => apBssidOf(GW, ssid) !== '', 90_000), 'the guest network is on the air').toBe(true);
  const gw = uciGet(GW, 'network.guest.ipaddr').split('/')[0]!;
  joinClient(AP, 0, 'phy0', apBssidOf(GW, ssid), ssid, uciGet(GW, `wireless.${sec}.key`), gw.replace(/\.\d+$/, ''));
  const guestAsks = (name: string) => trySh(AP, `nslookup ${name} ${gw} 2>&1; true`) ?? '';
  expect(
    await waitFor(() => /Address.*\d+\.\d+\.\d+\.\d+/.test(guestAsks(NORMAL).replace(/.*:53.*/g, '')), 60_000, 4000),
    'a guest gets answers'
  ).toBe(true);
  if (guestAsks('hil-secret.lan').includes('192.168.1.241')) {
    await openRoute(page, 'guest-wi-fi');
    await expect(main(page), 'the guest sees the name: the page must say so').toContainText(
      /names of (the|your) (main|home|own) (network|devices)/i,
      {
        timeout: 15_000
      }
    );
  }
  proof('DNS-01', 'a guest device gets no answer for names of the main network, or the page says that it does');
});
