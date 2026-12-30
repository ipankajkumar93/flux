// PK-PBR (Gateway R1, uplink = Wi-Fi STA `wwan` on phy1-sta0): VPN → VPN Routing without pbr →
// not-installed panel → Software Install pbr → one policy for ONE unused LAN address (192.168.1.250)
// through the live uplink wwan → uci pbr policy + pbr service status + its nft rule for that address +
// its ip rule/table → R1's own internet keeps working → Remove → pbr uci byte-exact, the rule is gone →
// Software Remove → world back, no pbr chains/rules left, fw4 still loads; a leftover /etc/config/pbr
// must read as not installed (HW-36 pattern; vpn.ts treats "config readable" as installed).
// SAFETY: never route the management path (the laptop, the LAN subnet) or the router's own traffic.
// Only the single unused address below is ever written; nothing else in pbr is touched.
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { laptopBehindGateway, laptopOnline } from './lib/outside';
import { signIn, openRoute, pickTab } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const world = () => sh(GW, 'cat /etc/apk/world');
const configs = () => sh(GW, 'ls /etc/config');
const SRC = '192.168.1.250';
const UPLINK = 'wwan';
const netOk = () => /[1-9] packets received/.test(trySh(GW, 'ping -c 2 -W 3 1.1.1.1', 20_000) ?? '');
const pbrStatus = () => trySh(GW, '/etc/init.d/pbr status 2>&1; true', 60_000) ?? '';
const nftSrc = () => (trySh(GW, `nft list ruleset 2>/dev/null | grep -c '${SRC}'; true`) ?? '0').trim();
const pbrChains = () => (trySh(GW, "nft list ruleset 2>/dev/null | grep -cE 'chain pbr_'; true") ?? '0').trim();
const pbrRules = () =>
  trySh(GW, "ip rule show | grep -i pbr; ip -4 rule show | grep -E 'fwmark 0x[0-9a-f]+/0x[0-9a-f]+ lookup'; true") ??
  '';
let world0 = '';
let configs0 = '';
let firewall0 = '';
let network0 = '';
let route0 = '';
// pbr (like mwan3) re-adds the same default route tagged `proto static`; compare the route itself.
const defRoute = () =>
  sh(GW, 'ip -4 route show default')
    .replace(/ proto \S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

test.beforeAll(() => {
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  configs0 = configs();
  firewall0 = sh(GW, 'uci export firewall');
  network0 = sh(GW, 'uci export network');
  route0 = defRoute();
  expect(sh(GW, 'apk info -e pbr; true').trim(), 'starts without pbr').toBe('');
  expect(sh(GW, `ubus call network.interface.${UPLINK} status | jsonfilter -e '@.up'`).trim(), 'uplink wwan up').toBe(
    'true'
  );
  // The test address must be unused, so the policy can never move a real device.
  expect(
    sh(GW, `grep -c ' ${SRC} ' /tmp/dhcp.leases; ip neigh show ${SRC} | grep -c lladdr; true`).replace(/\s+/g, ''),
    `${SRC} unused`
  ).toBe('00');
  expect(netOk(), 'R1 internet before the test').toBe(true);
});
test.afterAll(() => {
  if (sh(GW, 'apk info -e pbr; true').trim()) {
    console.log('PK-PBR afterAll: stopping + removing pbr');
    trySh(GW, '/etc/init.d/pbr stop; apk del pbr', 180_000);
  }
  if (configs() !== configs0) trySh(GW, 'rm -f /etc/config/pbr');
  trySh(GW, 'fw4 reload >/dev/null 2>&1; true');
});

test('@mutate @pkpbr PK-PBR VPN policy routing: install, one unused LAN IP via wwan (uci + pbr status + nft + ip rule), uplink fine, delete byte-exact, uninstall', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  console.log(`PK-PBR network interfaces: ${sh(GW, "uci show network | grep '=interface'").replace(/\n/g, ' ')}`);
  await signIn(page, GW);
  await openRoute(page, 'wireguard-openvpn');
  await pickTab(page, 'VPN Routing').click();
  await expect(main(page)).toContainText('Per-Device VPN Routing (VPN Director)');
  await main(page).getByRole('button', { name: 'Open Software to install pbr ›' }).click();
  await main(page).getByRole('button', { name: 'Install pbr', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed pbr' }).first()).toBeVisible({ timeout: 300_000 });
  expect(netOk(), 'R1 internet right after installing pbr').toBe(true);
  const stock = sh(GW, 'uci export pbr');
  // UNVERIFIED: pbr's stock config may ship disabled (pbr.config.enabled=0); Flux never sets it.
  console.log(
    `PK-PBR stock: enabled=${sh(GW, 'uci -q get pbr.config.enabled; true')} strict=${sh(GW, 'uci -q get pbr.config.strict_enforcement; true')}; policies: ${sh(GW, "uci show pbr | grep '=policy' | wc -l")}`
  );
  console.log(`PK-PBR status after install:\n${pbrStatus()}`);
  const fwInstall = sh(GW, 'uci export firewall');
  console.log(`PK-PBR firewall changed by the install: ${fwInstall !== firewall0}`);

  await openRoute(page, 'wireguard-openvpn');
  await pickTab(page, 'VPN Routing').click();
  await expect(main(page).getByRole('heading', { name: 'Device Routing Policies' })).toBeVisible({ timeout: 30_000 });
  const through = main(page).getByRole('combobox', { name: 'Route through' });
  const targets = await through.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
  console.log(`PK-PBR 'Route through' offers: ${targets.join(', ')} (default ${await through.inputValue()})`);
  // HW-47: Route through defaults to the live uplink (wwan on R1), not a hardcoded wan.
  expect(targets, 'the live uplink is offered').toContain(UPLINK);
  expect(await through.inputValue(), 'defaults to the live uplink').toBe(UPLINK);
  const off = main(page)
    .locator('.notice')
    .filter({ hasText: 'Policy routing is off, so these rules have no effect.' });
  await expect(off, 'HW-47: pbr off is shown honestly').toBeVisible();
  proof('PK-PBR', 'installed and off: the page says that rules have no effect');
  await main(page).getByRole('textbox', { name: 'Device IP address' }).fill(SRC);
  await through.selectOption(UPLINK);
  await main(page).getByRole('button', { name: 'Add rule' }).click();
  await expect(
    page.locator('.toast').filter({ hasText: 'Rule saved. Turn on policy routing for it to take effect.' }).first(),
    'HW-47: no claim it routes yet'
  ).toBeVisible({ timeout: 240_000 });
  expect(uciChanges(GW)).toBe('');
  expect(sh(GW, `nft list ruleset | grep -c '${SRC}'; true`).trim(), 'pbr off: nothing routed yet').toBe('0');
  // HW-47: Turn on policy routing (confirm states the consequence; apply-with-rollback; verified).
  await off.getByRole('button', { name: 'Turn on policy routing' }).click();
  const conf = page.getByRole('dialog', { name: 'Turn on policy routing?' });
  console.log(`PK-PBR turn-on confirm: ${(await conf.innerText()).replace(/\s+/g, ' ')}`);
  await expect(conf).toContainText(UPLINK);
  proof('PK-PBR', 'Turn on names what it changes');
  await conf.getByRole('button', { name: 'Turn on' }).click();
  const on = page
    .locator('.toast')
    .filter({ hasText: /Policy routing is on|Policy routing is turned on, but|Could not|did not/ })
    .first();
  await expect(on).toBeVisible({ timeout: 240_000 });
  console.log(
    `PK-PBR turn-on result: "${await on.innerText()}"; service list: ${sh(GW, "ubus call service list '{\"name\":\"pbr\"}' | tr -s ' \\n' ' ' | cut -c1-300")}`
  );
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /Policy routing is on; its uplink is now wwan/ })
      .first()
  ).toBeVisible();
  expect(uciChanges(GW)).toBe('');
  expect(sh(GW, 'uci -q get pbr.config.enabled'), 'pbr enabled').toBe('1');
  expect(sh(GW, 'uci -q get pbr.config.uplink_interface'), 'pbr uplink corrected to the live one').toBe(UPLINK);
  await expect(off, 'off notice gone').toHaveCount(0);

  const pol = sh(GW, `uci -X show pbr | grep -F "'${SRC}'" | head -1 | cut -d. -f2`).trim();
  expect(pol, 'a pbr policy for the address').not.toBe('');
  const u = sh(GW, `uci show pbr.${pol}`);
  console.log(`PK-PBR uci:\n${u}`);
  expect(u).toContain(`pbr.${pol}=policy`);
  expect(u).toContain(`.src_addr='${SRC}'`);
  expect(u).toContain(`.interface='${UPLINK}'`);
  expect(u).toContain(".enabled='1'");
  expect(
    sh(GW, 'uci export pbr')
      .split('\n')
      .filter((l) => /src_addr|dest_addr/.test(l) && !stock.includes(l)),
    'only our address added'
  ).toEqual([`\toption src_addr '${SRC}'`]);
  expect(sh(GW, 'uci export network'), 'network untouched').toBe(network0);
  expect(sh(GW, 'uci export firewall'), 'firewall untouched by the policy').toBe(fwInstall);

  const st = pbrStatus();
  console.log(`PK-PBR status with the policy:\n${st}`);
  expect(st, 'pbr service running').toMatch(/running|started|is up|active/i);
  expect(await waitFor(() => Number(nftSrc()) > 0, 60_000), `nft rule for ${SRC}`).toBe(true);
  proof('PK-PBR', 'the rule is in the live rules');
  console.log(
    `PK-PBR nft: ${pbrChains()} pbr chains; lines for ${SRC}: ${sh(GW, `nft list ruleset | grep '${SRC}'`).replace(/\n/g, ' | ')}`
  );
  const rules = pbrRules();
  console.log(
    `PK-PBR ip rules:\n${rules}\ntables: ${sh(GW, 'grep -i pbr /etc/iproute2/rt_tables; true').replace(/\n/g, ' ')}`
  );
  expect(rules, 'a pbr fwmark rule').toMatch(/fwmark/);
  expect(
    sh(GW, `ip -4 route show table all | grep -c 'dev phy1-sta0 table'; true`).trim(),
    'a pbr table routes via the uplink'
  ).not.toBe('0');
  expect(defRoute(), 'main default route unchanged').toBe(route0);
  expect(netOk(), 'R1 internet before the devices').toBe(true);
  // This computer as a device of the LAN without a rule.
  laptopBehindGateway(true);
  const others = laptopOnline('http://1.1.1.1/');
  laptopBehindGateway(false);
  expect(others && netOk(), 'R1 internet with the policy').toBe(true);
  proof('PK-PBR', 'the internet of the others is not touched');
  const row = main(page).locator('.devrow2').filter({ hasText: SRC });
  await expect(row).toContainText(`${SRC} → ${UPLINK}`);

  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(
    page
      .locator('.toast-msg')
      .filter({ hasText: /^\s*Removed\s*$|pbr service did not restart|Could not/ })
      .first()
  ).toBeVisible({ timeout: 240_000 });
  expect(uciChanges(GW)).toBe('');
  // Only the two Turn-on options differ from the stock file now.
  const exp = stock
    .replace("option enabled '0'", "option enabled '1'")
    .replace("option uplink_interface 'wan'", `option uplink_interface '${UPLINK}'`);
  expect(sh(GW, 'uci export pbr'), 'pbr = stock + enabled + live uplink').toBe(exp);
  expect(await waitFor(() => nftSrc() === '0', 60_000), `no nft rule for ${SRC}`).toBe(true);
  await expect(main(page).locator('.devrow2').filter({ hasText: SRC })).toHaveCount(0);
  proof('PK-PBR', 'rule deleted: gone');
  expect(netOk(), 'R1 internet after the delete').toBe(true);

  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('pbr');
  const pkgRow = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^pbr$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await pkgRow.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed pbr' }).first()).toBeVisible({ timeout: 180_000 });
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  proof('PK-PBR', 'Remove puts the package list back');
  // pbr's own stop/uninstall leaves its chains as empty shells until the next fw4 reload (upstream; TECH_DEBT).
  // What matters: nothing jumps into them and no pbr rule is left.
  expect(
    await waitFor(() => sh(GW, `nft list ruleset | grep -cE '(jump|goto) pbr'; true`).trim() === '0', 60_000),
    'nothing routes into pbr chains'
  ).toBe(true);
  expect(
    sh(GW, `nft list ruleset | awk '/chain pbr/{p=1} p&&/}/{p=0} p' | grep -vcE 'chain pbr|^\\s*$'; true`).trim(),
    'pbr chains hold no rules'
  ).toBe('0');
  console.log(`PK-PBR empty pbr chain shells left by pbr itself: ${pbrChains()}`);
  console.log(
    `PK-PBR after removal: ip rules ${pbrRules().replace(/\n/g, ' | ') || 'none'}; firewall as at start: ${sh(GW, 'uci export firewall') === firewall0}`
  );
  expect(trySh(GW, 'fw4 check 2>&1', 60_000), 'fw4 still loads (no dangling pbr include)').not.toBeNull();
  expect(defRoute(), 'default route as at the start').toBe(route0);
  expect(netOk(), 'R1 internet after removal').toBe(true);
  console.log(`PK-PBR config left by apk: ${configs() !== configs0 ? sh(GW, 'ls -la /etc/config/pbr') : 'none'}`);
  await openRoute(page, 'wireguard-openvpn');
  await pickTab(page, 'VPN Routing').click();
  await expect(main(page), 'not installed after removal').toContainText('Per-Device VPN Routing (VPN Director)');
  await expect(main(page).getByRole('button', { name: 'Open Software to install pbr ›' })).toBeVisible();
});
