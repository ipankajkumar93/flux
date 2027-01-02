// Protection & Adblock beyond install and switch (s0-pkg-adblock, s0-pkg-protection2): who is protected, list servers
// that do not answer, the LAN range on the banIP list, odd entries in the domain lists, and two DNS blockers at once.
// PROT-01 | PROT-03 | PROT-04 | PROT-05 | PROT-06. Gateway column; this computer is the LAN device, R2 the guest.
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, apBssidOf, expectColumn, uplinkOf } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { dropClients, joinClient } from './lib/guests';
import { askDns, onLan, run } from './lib/laptop';
import { laptopBehindGateway, laptopOnline, relayFromOutside, stopRelays } from './lib/outside';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { mainWifi, reachable, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { WG_PKG, dropWgPeers, seenByGateway, wgInstall, wgPeer } from './lib/wgPeer';
import { addWgDevice, createWgServer } from './lib/vpnPage';
import { cleanupProbe, probeWifiHeld, releaseProbe } from './lib/wifiClient';

test.skip(ON_AP, 'Gateway rows: DNS for the LAN is the Gateway');

const AD = 'doubleclick.net';
const NORMAL = 'neverssl.com';
const ALLOWED = 'example.com';
const main = (page: Page) => page.locator('.main');
const toast = (page: Page, text: string | RegExp) => page.locator('.toast').filter({ hasText: text }).first();
const status = () => trySh(DUT, '/etc/init.d/adblock status 2>&1; true', 30_000) ?? '';
const lastRun = () => /last_run\s*:\s*(.*)/.exec(status())?.[1]?.trim() ?? '';
let before: Both;
let pkgs: PackageState;
let pkgsPeer: PackageState;

test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
  pkgs = packageState(DUT);
  pkgsPeer = packageState(PEER);
  expect(askDns(AD), `${AD} resolves before the test`).toBe('address');
});
test.afterEach(() => {
  test.setTimeout(900_000);
  trySh(DUT, 'nft delete table inet hil_nolists 2>/dev/null; true');
  laptopBehindGateway(false);
  stopRelays();
  dropWgPeers();
  dropClients(PEER);
  releaseProbe(DUT);
  cleanupProbe(DUT);
  trySh(DUT, 'rm -f /tmp/hil-lease.sh /tmp/hilsta.stop');
  dropPackages(pkgs, ['adblock', 'banip', 'adguardhome', WG_PKG], ['/etc/adblock', '/etc/banip', '/etc/adguardhome']);
  dropPackages(pkgsPeer, [WG_PKG]);
  putBoth(before);
  trySh(DUT, 'rm -f /tmp/dnsmasq.*.d/adb_list.*');
  sh(DUT, '/etc/init.d/dnsmasq restart; sleep 3; true');
  expect(askDns(AD), 'names resolve as before').toBe('address');
});

const card = (page: Page, text: string) => main(page).locator('.gcard').filter({ hasText: text });
async function turn(page: Page, label: string, on: boolean) {
  const box = main(page).getByRole('checkbox', { name: label });
  await box.setChecked(on, { force: true });
  await expect(toast(page, `Turned ${on ? 'on' : 'off'}: ${label}`)).toBeVisible({ timeout: 180_000 });
}
/** adblock installed and running with its own lists, as Flux shows it. */
async function adblockOn(page: Page) {
  addPackage(DUT, 'adblock');
  await openRoute(page, 'protection-adblock');
  await page.reload();
  await expect(card(page, 'Block ads & trackers').locator('.statechip')).toBeVisible({ timeout: 30_000 });
  if (uciGet(DUT, 'adblock.global.adb_enabled') !== '1') await turn(page, 'Block ads & trackers', true);
  await settled();
  expect(await waitFor(() => askDns(AD) === 'blocked', 120_000, 5000), `${AD} is blocked\n${status()}`).toBe(true);
}
const settled = async () =>
  expect(
    await waitFor(() => /status\s*:\s*enabled/.test(status()) && lastRun().length > 3, 300_000, 5000),
    `adblock has finished its run\n${status()}`
  ).toBe(true);

const area = (page: Page, label: string) =>
  main(page).locator('.form-row').filter({ hasText: label }).locator('textarea');
async function saveLists(page: Page, allow: string, block: string) {
  await area(page, 'Always allow domains').fill(allow);
  await area(page, 'Always block domains').fill(block);
  await main(page).getByRole('button', { name: 'Save domain lists' }).click();
}
const ownBlock = () => sh(DUT, 'cat /etc/adblock/adblock.blocklist /etc/adblock/adblock.blacklist 2>/dev/null; true');

test('@mutate @prot PROT-01 Ad blocking reaches the LAN, the guest network and the clients of the access point', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await main(page).getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  await adblockOn(page);
  // An own allowed domain that is on a list too: put it on both of the user's lists.
  await saveLists(page, `${ALLOWED}\n`, `${ALLOWED}\n`);
  await expect(toast(page, 'Custom adblock domains saved')).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => askDns(AD) === 'blocked' && askDns(ALLOWED) === 'address', 300_000, 5000)).toBe(true);

  expect(askDns(AD), 'this computer on the LAN').toBe('blocked');
  proof('PROT-01', 'a domain of the block list does not resolve for a LAN device');

  const secs = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='guest'$/\\1/p"`).split('\n');
  const sec = secs.find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0');
  expect(sec, 'a guest Wi-Fi at 2.4 GHz').toBeTruthy();
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  expect(await waitFor(() => apBssidOf(DUT, ssid) !== '', 90_000), 'the guest network is on the air').toBe(true);
  const gw = uciGet(DUT, 'network.guest.ipaddr').split('/')[0]!;
  joinClient(PEER, 0, 'phy0', apBssidOf(DUT, ssid), ssid, uciGet(DUT, `wireless.${sec}.key`), gw.replace(/\.\d+$/, ''));
  const guestAsks = (name: string) =>
    trySh(PEER, `nslookup ${name} ${gw} 2>&1 | grep -v ':53' | grep -q 'Address.*[1-9]' && echo address || echo none`);
  expect(await waitFor(() => guestAsks(NORMAL) === 'address', 60_000, 4000), 'a guest gets answers').toBe(true);
  expect(guestAsks(AD), 'a guest').toBe('none');
  proof('PROT-01', 'the same for a device in the guest network');

  // A client on the access point's radio: which DNS server does it get, and what does that server say over there?
  const wifi = mainWifi(PEER);
  const name = uciGet(PEER, `${wifi}.ssid`);
  const bssid = apBssidOf(PEER, name);
  expect(bssid, 'the main Wi-Fi of the access point').not.toBe('');
  const held = probeWifiHeld(DUT, 'phy0', name, uciGet(PEER, `${wifi}.key`), 240, '', bssid);
  try {
    expect(
      await waitFor(
        () => trySh(DUT, "iw dev hilsta station dump | grep -q 'authorized:.*yes' && echo yes") === 'yes',
        60_000
      ),
      'the client joined the access point'
    ).toBe(true);
    shIn(
      DUT,
      'cat > /tmp/hil-lease.sh; chmod +x /tmp/hil-lease.sh',
      '#!/bin/sh\n[ "$1" = bound ] && echo "DNS:$dns"\ntrue\n'
    );
    // -B requests broadcast ACK on virtual STA→AP→br-lan path; dump dnsmasq log if lease fails (PROT-01).
    const lease = sh(DUT, 'udhcpc -B -i hilsta -n -q -t 5 -T 3 -s /tmp/hil-lease.sh 2>&1; true');
    if (!new RegExp(`DNS:${DUT}\\b`).test(lease)) {
      console.log('PROT-01 dnsmasq log:', trySh(DUT, 'logread -e dnsmasq | tail -20'));
    }
    expect(lease, 'the client of the access point is told to ask the Gateway').toMatch(new RegExp(`DNS:${DUT}\\b`));
  } finally {
    releaseProbe(DUT);
    await held;
  }
  const beyond = (n: string) =>
    trySh(PEER, `nslookup ${n} ${DUT} 2>&1 | grep -v ':53' | grep -q 'Address.*[1-9]' && echo address || echo none`);
  expect([beyond(AD), beyond(NORMAL)], 'asked from the access point').toEqual(['none', 'address']);
  proof('PROT-01', 'the same for a client of the access point');

  expect([askDns(ALLOWED), guestAsks(ALLOWED), beyond(ALLOWED)]).toEqual(['address', 'address', 'address']);
  expect(ownBlock(), 'it really is on a list').toContain(ALLOWED);
  proof('PROT-01', 'an allowed domain resolves although it is on a list');
  expect([askDns(NORMAL), guestAsks(NORMAL), beyond(NORMAL)]).toEqual(['address', 'address', 'address']);
  proof('PROT-01', 'a domain on no list still resolves for all three');
});

test('@mutate @prot PROT-03 The list servers do not answer: the old list stays, DNS goes on, the lists come later', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await signIn(page, DUT);
  await adblockOn(page);
  // The router's own downloads fail; the LAN and DNS are not touched.
  const cut = () =>
    shIn(
      DUT,
      'nft -f -',
      'table inet hil_nolists { chain out { type filter hook output priority 0; oifname != { "lo", "br-lan" } tcp dport { 80, 443 } reject; }; }\n'
    );
  cut();
  expect(
    trySh(DUT, 'curl -s -m 5 -o /dev/null http://neverssl.com/ && echo ok'),
    'the router cannot download'
  ).toBeNull();
  const was = lastRun();
  await card(page, 'Block ads & trackers').getByRole('button', { name: 'Refresh lists' }).click();
  expect(await waitFor(() => lastRun() !== was && lastRun().length > 3, 400_000, 5000), `a new run\n${status()}`).toBe(
    true
  );
  expect(askDns(AD), `after the failed refresh\n${status()}`).toBe('blocked');
  proof('PROT-03', 'no answer from the list servers: the old list still blocks');
  expect(askDns(NORMAL)).toBe('address');
  proof('PROT-03', 'names that are not blocked still resolve');
  const said = await main(page).innerText();
  const pops = (await page.locator('.toast').allInnerTexts()).join(' ');
  expect(`${said} ${pops}`, 'no word that the lists are new').not.toMatch(
    /lists? (are |were )?(fresh|updated|refreshed|up to date)/i
  );
  proof('PROT-03', 'the page does not say that the lists are fresh');

  // As after a start: no list and no backup in memory, and still no way to load one.
  sh(
    DUT,
    '/etc/init.d/adblock stop; rm -rf /tmp/adblock-backup; /etc/init.d/dnsmasq restart; /etc/init.d/adblock boot; true',
    90_000
  );
  expect(await waitFor(() => askDns(NORMAL) === 'address', 120_000, 4000), 'DNS after a start without lists').toBe(
    true
  );
  expect(askDns('openwrt.org')).toBe('address');
  proof('PROT-03', 'after a start without internet DNS answers');

  await waitFor(() => trySh(DUT, '/etc/init.d/adblock running && echo y') !== 'y', 200_000, 5000);
  sh(DUT, 'nft delete table inet hil_nolists');
  const up = uplinkOf(DUT).iface;
  sh(DUT, `ifup ${up}`);
  expect(await waitFor(() => uplinkOf(DUT).iface === up, 90_000), 'the internet connection is back').toBe(true);
  expect(
    await waitFor(() => askDns(AD) === 'blocked', 400_000, 10_000),
    `the lists came by themselves; adb_trigger="${uciGet(DUT, 'adblock.global.adb_trigger')}"\n${status()}`
  ).toBe(true);
  proof('PROT-03', 'the lists load by themselves when the internet is back');
});

test('@mutate @prot PROT-04 banIP with the LAN range on its block list: nobody at home is locked out', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  const lan = `${DUT.replace(/\.\d+$/, '.0')}/24`;
  const OUT = '1.0.0.1'; // answers ping; only its own packets are dropped
  addPackage(DUT, 'banip');
  expect(trySh(DUT, `ping -c 2 -W 3 ${OUT} >/dev/null && echo ok`), `${OUT} answers before`).toBe('ok');
  // The page has no list of its own for banIP: the file the package reads.
  shIn(DUT, 'cat >> /etc/banip/banip.blocklist', `${lan}\n${OUT}\n`);
  await wgInstall(DUT, true);
  await wgInstall(PEER, false);
  await signIn(page, DUT);
  const port = await createWgServer(page);
  const { conf } = await addWgDevice(page, 'hil-peer');
  const relay = await relayFromOutside(port);
  const peer = wgPeer(0, conf, relay.endpoint);
  expect(await waitFor(() => peer.ping('10.66.66.1'), 60_000, 3000), 'the VPN peer works before').toBe(true);
  laptopBehindGateway(true);
  expect(await waitFor(() => laptopOnline(), 30_000), 'this computer is online through the Gateway before').toBe(true);
  await openRoute(page, 'protection-adblock');
  await turn(page, 'Block dangerous sites', true);
  const loaded = () =>
    (trySh(DUT, 'nft list table inet banIP 2>/dev/null | grep -c "set "') ?? '0') !== '0' &&
    /status\s*:\s*active/.test(trySh(DUT, '/etc/init.d/banip status 2>&1; true', 30_000) ?? '');
  expect(await waitFor(loaded, 400_000, 5000), 'banIP is active').toBe(true);
  expect(sh(DUT, 'nft list table inet banIP'), 'the block list was loaded').toContain(OUT);

  expect(laptopOnline(), 'a LAN device goes online through the Gateway').toBe(true);
  proof('PROT-04', 'the LAN range on the banIP block list: a LAN device keeps the internet');
  expect(reachable(DUT), 'SSH').toBe(true);
  expect(run('curl', ['-sk', '-m', '8', '-o', '/dev/null', '-w', '%{http_code}', `https://${DUT}/flux/`])).toBe('200');
  expect(askDns(NORMAL)).toBe('address');
  proof('PROT-04', 'the router still answers on the LAN');
  expect(trySh(DUT, `ping -c 2 -W 2 ${PEER} >/dev/null && echo ok`), 'from the Gateway').toBe('ok');
  expect(run('curl', ['-sk', '-m', '8', '-o', '/dev/null', '-w', '%{http_code}', `https://${PEER}/flux/`])).toBe('200');
  proof('PROT-04', 'the access point stays reachable');
  const from = seenByGateway(peer.ip);
  expect(peer.ping('10.66.66.1') && peer.ping(PEER.replace(/\d+$/, '1')), 'the VPN peer reaches the router').toBe(true);
  expect(from, 'a peer the Gateway has heard from').toBeGreaterThanOrEqual(0);
  proof('PROT-04', 'a VPN peer stays reachable');
  relay.stop();
  const hit = trySh(DUT, `ping -c 2 -W 3 ${OUT} >/dev/null && echo ok`);
  const fromLan = trySh(
    PEER,
    `ip route replace ${OUT}/32 via ${DUT} dev br-lan; ping -c 2 -W 3 ${OUT} >/dev/null && echo ok; ip route del ${OUT}/32`
  );
  expect([hit, fromLan?.includes('ok') ?? false], 'an outside address of the list').toEqual([null, false]);
  proof('PROT-04', 'an outside address on the block list is dropped');
});

test('@mutate @prot PROT-05 Own domain lists: web address, wildcard, umlaut, 500 lines, text, a failed read', async ({
  page
}) => {
  test.setTimeout(1_800_000);
  await signIn(page, DUT);
  await adblockOn(page);
  const start = ownBlock();
  const problems: string[] = [];
  /** Saves one odd line: either it is refused by name with nothing written, or the clean domain is stored. */
  const odd = async (line: string, clean: string): Promise<boolean> => {
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
    await saveLists(page, '', `${line}\n`);
    await expect(page.locator('.toast').first()).toBeVisible({ timeout: 120_000 });
    const said = (await main(page).innerText()) + (await page.locator('.toast').allInnerTexts()).join(' ');
    const lines = ownBlock().split('\n').filter(Boolean);
    const stored = lines.includes(clean) && !lines.includes(line);
    const refused = !/domains saved/.test(said) && said.includes(line) && ownBlock() === start;
    if (!stored && !refused)
      problems.push(`${line}: neither stored as ${clean} nor refused; the list is "${lines.join(' ')}"`);
    if (stored) {
      await saveLists(page, '', '');
      expect(await waitFor(() => ownBlock().trim() === '', 60_000)).toBe(true);
    }
    return stored || refused;
  };
  if (await odd(`https://www.${NORMAL}/online?a=1`, `www.${NORMAL}`))
    proof('PROT-05', 'a full web address is stored as its domain or refused by name');
  if (await odd(`*.${NORMAL}`, NORMAL)) proof('PROT-05', 'a wildcard is stored as its domain or refused by name');
  if (await odd('bücher.example', 'xn--bcher-kva.example'))
    proof('PROT-05', 'an umlaut domain is stored in the form the resolver knows');

  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
  const kept = ownBlock();
  await saveLists(page, '', `good.example\nthis is no domain\n`);
  await expect(page.locator('.toast').first()).toBeVisible({ timeout: 120_000 });
  const said = (await main(page).innerText()) + (await page.locator('.toast').allInnerTexts()).join(' ');
  if (ownBlock() === kept && said.includes('this is no domain'))
    proof('PROT-05', 'a line that is no domain is named, nothing is written');
  else problems.push(`"this is no domain" was written or not named: "${ownBlock()}"`);

  const many = Array.from({ length: 500 }, (_, i) => `hil-${i}.example.org`);
  await page.reload();
  await expect(area(page, 'Always block domains')).toBeVisible({ timeout: 40_000 });
  await saveLists(page, '', many.join('\n'));
  await expect(toast(page, 'Custom adblock domains saved')).toBeVisible({ timeout: 120_000 });
  expect(
    ownBlock()
      .split('\n')
      .filter((l) => l.startsWith('hil-'))
      .sort()
  ).toEqual([...many].sort());
  const inList = () =>
    Number(
      trySh(
        DUT,
        `f=$(find /tmp -name 'adb_list.overall' 2>/dev/null | head -1); tr '/' '\\n' < "$f" | grep -c '^hil-[0-9]*\\.example\\.org$'`
      ) ?? '0'
    );
  expect(await waitFor(() => inList() >= 500, 400_000, 5000), `all 500 in the live list (now ${inList()})`).toBe(true);
  proof('PROT-05', '500 lines are all stored and blocked');

  // The page reads the lists while that call fails: an empty field must not be saved over the real list.
  const stored = ownBlock();
  await page.route('**/ubus', async (route) => {
    const body = route.request().postData() ?? '';
    if (/"file"\s*,\s*"read"/.test(body) && body.includes('/etc/adblock/')) await route.abort();
    else await route.continue();
  });
  await page.reload();
  await expect(main(page).locator('h1').first()).toBeVisible({ timeout: 40_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await expect(main(page).locator('.skel, .loading-box')).toHaveCount(0, { timeout: 40_000 });
  const field = area(page, 'Always block domains');
  const save = main(page).getByRole('button', { name: 'Save domain lists' });
  const canWipe =
    (await field.count()) > 0 &&
    (await field.inputValue()) === '' &&
    (await save.count()) > 0 &&
    (await save.isEnabled());
  await page.unroute('**/ubus');
  expect(ownBlock()).toBe(stored);
  if (canWipe) problems.push('a failed read shows an empty list, and Save is offered');
  else proof('PROT-05', 'a failed read never shows an empty list that Save would write');
  expect(problems, 'odd entries').toEqual([]);
});

test('@mutate @prot PROT-06 adblock and AdGuard Home together: a warning, and DNS keeps working', async ({ page }) => {
  test.setTimeout(1_800_000);
  await signIn(page, DUT);
  await adblockOn(page);
  addPackage(DUT, 'adguardhome');
  sh(DUT, '/etc/init.d/adguardhome start; sleep 3; true');
  await page.reload();
  await openRoute(page, 'protection-adblock');
  await expect(card(page, 'AdGuard Home').getByRole('link', { name: 'Open ›' })).toBeVisible({ timeout: 40_000 });
  expect(sh(DUT, `netstat -lnup 2>/dev/null | grep ':53 '`), 'who holds port 53').toContain('dnsmasq');
  proof('PROT-06', 'dnsmasq still answers on port 53');
  expect([askDns(NORMAL), askDns(AD)], `this computer ${onLan().address}`).toEqual(['address', 'blocked']);
  proof('PROT-06', 'names resolve for a LAN device with both on');
  await turn(page, 'Block ads & trackers', false);
  const warn = /both|two (DNS )?(block|filter)|already filter/i;
  await main(page).getByRole('checkbox', { name: 'Block ads & trackers' }).check({ force: true });
  await expect(page.locator('.toast, [role="dialog"], .main .notice').first()).toBeVisible({ timeout: 180_000 });
  const said = (await page.locator('.toast, [role="dialog"], .main .notice').allInnerTexts()).join(' | ');
  const go = page.getByRole('dialog').getByRole('button').last();
  if (await go.isVisible()) await go.click();
  await expect(card(page, 'Block ads & trackers').locator('.statechip')).toHaveText('Active', { timeout: 180_000 });
  await expect(main(page).getByRole('checkbox', { name: 'Block ads & trackers' })).toBeEnabled({ timeout: 180_000 });
  await turn(page, 'Block ads & trackers', false);
  expect(await waitFor(() => askDns(AD) === 'address', 120_000, 4000), 'adblock is off').toBe(true);
  expect(sh(DUT, 'pidof AdGuardHome'), 'the other one still runs').not.toBe('');
  expect(run('curl', ['-s', '-m', '8', '-o', '/dev/null', '-w', '%{http_code}', '-L', `http://${DUT}:3000/`])).toBe(
    '200'
  );
  proof('PROT-06', 'turning one off leaves the other working');
  expect(said, 'the page says that both filter DNS').toMatch(warn);
  proof('PROT-06', 'turning on the second blocker warns that both filter DNS');
});
