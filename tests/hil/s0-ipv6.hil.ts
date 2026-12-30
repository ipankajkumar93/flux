// Internet (WAN) > IPv6 on the Gateway (R1). Each Apply confirms itself once R1 answers; then the backend is checked:
//  1. IPv6 DNS 2606:4700:4700::1111 (server mode) → dhcp.lan.dns; odhcpd announces it and the laptop
//     (a real IPv6 client of R1's LAN) picks it up as its IPv6 DNS.
//  2. Hand out IPv6 → Off → dhcp.lan ra/dhcpv6 'disabled'; odhcpd stops RA on br-lan.
//  3. Relay → lan ndp relay + a dhcp master section on wan6 (the pair odhcpd needs).
//  4. IPv6 on the internet connection off → network.wan6.disabled '1'; netifd drops the interface.
//  5. Back to Server, no DNS, IPv6 on: network + dhcp byte-exact as before.
// HIL_COLUMN=monitored runs N2-MON on R2 instead (tests/hil/lib/dut.ts). R2 is a Wired AP on R1's LAN:
// Server or Relay there would send a second set of router advertisements onto the Gateway's LAN (every
// LAN client would learn them), so N2-MON never changes "Hand out IPv6". It checks that the form shows
// R2's own uci and that odhcpd announces nothing new, then toggles "IPv6 on the internet connection"
// (wan6, R2's unused WAN port) on and off through Apply with rollback, with the management address
// untouched; network + dhcp end byte-exact (afterAll re-imports the start if only option order differs).
// The Adopted column skips: IPv6 is Managed by Gateway there (nav.ts). Unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { sh, trySh, uciGet, uciChanges, uciEquivalent, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.skip(COLUMN === 'adopted', 'IPv6 is Managed by Gateway on an Adopted AP (nav.ts GATEWAY_ONLY_PAGES)');

const DNS6 = '2606:4700:4700::1111';
const main = (page: Page) => page.locator('.main');
const raOnLan = () => /"br-lan"/.test(sh(DUT, 'ubus call dhcp ipv6ra'));
/** odhcpd's RA list ('' when odhcpd does not answer, e.g. stopped on a Wired AP). */
const raDump = () => trySh(DUT, 'ubus call dhcp ipv6ra') ?? '';
const laptopDns6 = () => execFileSync('nmcli', ['-g', 'IP6.DNS', 'dev', 'show', 'enp2s0']).toString();

let before: Record<string, string> = {};
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
  if (ON_AP) return;
  expect(uciGet(DUT, 'dhcp.lan.ra')).toBe('server');
  expect(raOnLan(), 'odhcpd announces on br-lan').toBe(true);
});
test.afterAll(() => {
  const now = configSnapshot(DUT);
  const diff = changedConfigs(before, now).filter((c) => c === 'network' || c === 'dhcp');
  if (diff.length) {
    console.log(`N2 afterAll: restoring ${diff.join(', ')}`);
    for (const c of diff) sh(DUT, `uci import ${c} <<'EOF'\n${before[c]}\nEOF\nuci commit ${c}; true`);
    // On an AP column odhcpd is only reloaded when it was running (a Wired AP may have it stopped).
    sh(
      DUT,
      ON_AP
        ? 'ubus call network reload; /etc/init.d/odhcpd running && /etc/init.d/odhcpd reload; true'
        : 'ubus call network reload; /etc/init.d/odhcpd restart; true'
    );
  }
});

async function apply(page: Page) {
  // applyWithVerifiedConfirm: confirms by itself once the router answers and the services run (no Keep).
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'IPv6 settings applied' }).first()).toBeVisible({
    timeout: 180_000
  });
  await expect(main(page).getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  expect(uciChanges(DUT), 'nothing staged').toBe('');
}
const mode = (page: Page) => main(page).getByRole('combobox', { name: 'Hand out IPv6 to devices' });

test(`@mutate @n2 ${rowId('N2')} IPv6: DNS announce, LAN off, relay, WAN IPv6 off, back to default byte-exact`, async ({
  page
}) => {
  test.setTimeout(900_000);
  test.skip(ON_AP, "Gateway row: on an AP column N2-MON below (no router advertisements onto the Gateway's LAN)");
  await signIn(page, DUT);
  await openRoute(page, 'ipv6');

  // 1. Announced IPv6 DNS.
  await main(page).getByRole('textbox', { name: 'IPv6 DNS servers' }).fill(DNS6);
  await main(page).getByRole('button', { name: 'Add', exact: true }).click();
  await apply(page);
  expect(sh(DUT, 'uci -q get dhcp.lan.dns')).toBe(DNS6);
  expect(
    await waitFor(() => laptopDns6().includes(DNS6.replace(/:/g, '\\:')) || laptopDns6().includes(DNS6), 120_000, 5000),
    `laptop learnt ${DNS6} (${laptopDns6().trim()})`
  ).toBe(true);
  proof('N2', 'an announced DNS server reaches the laptop');
  const kept = configSnapshot(DUT);
  const box = main(page).getByRole('textbox', { name: 'IPv6 DNS servers' });
  for (const bad of [
    'dns.example',
    '1.1.1.1',
    '2606:4700:::1',
    DNS6,
    DNS6.toUpperCase().replace('::', ':0:0:0:0:0:')
  ]) {
    await box.fill(bad);
    await main(page).getByRole('button', { name: 'Add', exact: true }).click();
    await expect(main(page).locator('.u-c-crit-text'), `${bad}: says why`).toBeVisible();
    await expect(main(page).getByRole('button', { name: /^Remove / }), bad).toHaveCount(1);
    await expect(main(page).getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  }
  await box.fill('');
  expect(changedConfigs(kept, configSnapshot(DUT))).toEqual([]);
  proof('N2', 'text that is no IPv6 address, an IPv4 address and a duplicate are refused');
  await main(page)
    .getByRole('button', { name: `Remove ${DNS6}` })
    .click();
  await apply(page);
  expect(sh(DUT, 'uci -q get dhcp.lan.dns || echo none')).toBe('none');

  // 2. LAN off.
  await mode(page).selectOption('disabled');
  await apply(page);
  expect(uciGet(DUT, 'dhcp.lan.ra')).toBe('disabled');
  expect(uciGet(DUT, 'dhcp.lan.dhcpv6')).toBe('disabled');
  expect(await waitFor(() => !raOnLan(), 30_000), 'odhcpd stopped RA on br-lan').toBe(true);
  proof('N2', 'Off: no advertisements on the LAN any more');

  // 3. Relay.
  await mode(page).selectOption('relay');
  await apply(page);
  expect(uciGet(DUT, 'dhcp.lan.ra')).toBe('relay');
  expect(uciGet(DUT, 'dhcp.lan.ndp')).toBe('relay');
  const master = sh(DUT, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.master='1'$/\\1/p"`);
  expect(master, 'relay master section').toBeTruthy();
  expect(uciGet(DUT, `dhcp.${master}.interface`)).toBe('wan6');
  proof('N2', 'Relay: the LAN relays from the internet side');

  // 4. WAN IPv6 off.
  await main(page).getByRole('checkbox', { name: 'IPv6 on the internet connection' }).uncheck({ force: true });
  await apply(page);
  expect(uciGet(DUT, 'network.wan6.disabled')).toBe('1');
  expect(
    await waitFor(() => !sh(DUT, 'ubus list network.interface.wan6 2>/dev/null || true'), 30_000),
    'netifd dropped the disabled wan6'
  ).toBe(true);
  expect(sh(DUT, 'ping -c 2 -W 3 1.1.1.1 >/dev/null && echo ok'), 'IPv4 goes on').toBe('ok');
  proof('N2', 'IPv6 off on the internet connection: the interface is gone, IPv4 goes on');

  // 5. Back to the defaults.
  await main(page).getByRole('checkbox', { name: 'IPv6 on the internet connection' }).check({ force: true });
  await mode(page).selectOption('server');
  await apply(page);
  expect(await waitFor(() => raOnLan(), 60_000), 'RA back on br-lan').toBe(true);
  expect(
    await waitFor(() => Boolean(sh(DUT, 'ubus list network.interface.wan6 2>/dev/null || true')), 30_000),
    'wan6 back in netifd'
  ).toBe(true);
  const after = configSnapshot(DUT);
  for (const c of ['network', 'dhcp'])
    if (before[c] !== after[c]) console.log(`N2 ${c} differs:\n--- before\n${before[c]}\n--- after\n${after[c]}`);
  expect(
    changedConfigs(before, after).filter((c) => c === 'network' || c === 'dhcp'),
    'network + dhcp byte-exact'
  ).toEqual([]);
  proof('N2', 'back to the defaults: network and dhcp byte for byte as before');
});

const wan6Listed = () => Boolean(sh(DUT, 'ubus list network.interface.wan6 2>/dev/null || true'));

test(`@mutate @n2 ${rowId('N2')} AP IPv6: form = R2's uci, no new router advertisements, WAN IPv6 on/off with rollback, byte-exact`, async ({
  page
}) => {
  test.setTimeout(600_000);
  test.skip(!ON_AP, 'AP columns only (the Gateway column runs N2 above)');
  const ra0 = uciGet(DUT, 'dhcp.lan.ra') || 'server';
  const dh0 = uciGet(DUT, 'dhcp.lan.dhcpv6') || ra0;
  const lanMode = ra0 === dh0 ? ra0 : 'custom';
  const wanOn0 = uciGet(DUT, 'network.wan6.disabled') !== '1';
  const ras0 = raDump();
  console.log(
    `${rowId('N2')} R2: dhcp.lan ra=${ra0} dhcpv6=${dh0} ignore=${uciGet(DUT, 'dhcp.lan.ignore') || '-'}; wan6 on=${wanOn0}; odhcpd running=${trySh(DUT, '/etc/init.d/odhcpd running && echo y || echo n')}; RA on br-lan=${/"br-lan"/.test(ras0)}`
  );
  expect(uciGet(DUT, 'network.wan6.proto'), 'R2 has a wan6 interface').toBeTruthy();
  await signIn(page, DUT);
  await openRoute(page, 'ipv6');
  await expect(mode(page), "Hand out IPv6 = R2's dhcp.lan").toHaveValue(lanMode, { timeout: 30_000 });
  const wan6 = main(page).getByRole('checkbox', { name: 'IPv6 on the internet connection' });
  if (wanOn0) await expect(wan6).toBeChecked();
  else await expect(wan6).not.toBeChecked();
  proof(rowId('N2'), "the form shows the access point's own settings");
  const lanUp0 = (JSON.parse(sh(DUT, 'ubus call network.interface.lan status')) as { uptime?: number }).uptime ?? 0;

  // WAN IPv6 flipped, then back: only network.wan6 changes; lan (the management path) and dhcp stay.
  for (const on of [!wanOn0, wanOn0]) {
    if (on) await wan6.check({ force: true });
    else await wan6.uncheck({ force: true });
    await apply(page);
    expect(uciGet(DUT, 'network.wan6.disabled') === '1', `wan6 ${on ? 'on' : 'off'} in uci`).toBe(!on);
    expect(await waitFor(() => wan6Listed() === on, 30_000), `netifd ${on ? 'lists' : 'dropped'} wan6`).toBe(true);
    expect(uciGet(DUT, 'network.lan.ipaddr').split('/')[0], 'management address untouched').toBe(DUT);
    expect(uciGet(DUT, 'dhcp.lan.ra') || 'server', 'Hand out IPv6 untouched').toBe(ra0);
  }
  const lan = JSON.parse(sh(DUT, 'ubus call network.interface.lan status')) as { up: boolean; uptime?: number };
  expect(lan.up && (lan.uptime ?? 0) >= lanUp0, 'lan never restarted').toBe(true);
  proof(rowId('N2'), 'the LAN is not interrupted');
  // No new router advertisements on the Gateway's LAN from this AP.
  expect(/"br-lan"/.test(raDump()), 'odhcpd RA on br-lan as at the start').toBe(/"br-lan"/.test(ras0));
  proof(rowId('N2'), "no new advertisements reach the Gateway's LAN");
  const after = configSnapshot(DUT);
  // A non-relay save removes dhcp.lan ndp (ipv6.ts); odhcpd's default is 'disabled', so an AP's explicit
  // ndp 'disabled' (written by apMode) going away is the same setting: the only difference accepted.
  const exp: Record<string, string> = {
    ...before,
    dhcp: before.dhcp!.replace(/(config dhcp 'lan'\n(?:\t[^\n]*\n)*?)\toption ndp 'disabled'\n/, '$1')
  };
  for (const c of ['network', 'dhcp']) {
    if (exp[c] !== after[c])
      console.log(
        `${rowId('N2')} ${c}: ${uciEquivalent(exp[c]!, after[c]!) ? 'only option order differs (afterAll re-imports the start)' : `differs:\n--- expected\n${exp[c]}\n--- after\n${after[c]}`}`
      );
    expect(uciEquivalent(exp[c]!, after[c]!), `${c} as at the start (ndp 'disabled' = default removed)`).toBe(true);
  }
  proof(rowId('N2'), 'IPv6 off and on for its internet side changes only that');
  proof(rowId('N2'), 'the configuration is as before');
});
