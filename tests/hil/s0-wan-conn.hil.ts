// Internet > Connection & VLAN on the Gateway (R1). R1's internet is a Wi-Fi uplink (wwan, DHCP from
// 192.168.0.1), and the screen edits that interface. Each change goes through the review dialog and
// the rollback timer (Keep), and is checked in netifd (ubus) and the router's own resolv.conf; the
// router must still reach the internet after every step. network is byte-exact at the end.
//  N3: DNS presets (Cloudflare, Custom, Use ISP's DNS) + MTU.
//  N1: Connection type DHCP → Static (same address) → DHCP.
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, keepChanges } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const st = () => JSON.parse(sh(GW, 'ubus call network.interface.wwan status')) as { up: boolean; proto: string; 'dns-server': string[]; l3_device: string; 'ipv4-address'?: { address: string }[] };
const resolv = () => sh(GW, 'cat /tmp/resolv.conf.d/resolv.conf.auto');
const online = () => /[1-9] packets received/.test(trySh(GW, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');

let net0 = '';
let ispDns: string[] = [];
test.beforeAll(() => {
  expect(uciChanges(GW), 'start clean').toBe('');
  net0 = sh(GW, 'uci export network');
  const s = st();
  expect(s.up && s.proto === 'dhcp', 'wwan up on DHCP').toBe(true);
  ispDns = s['dns-server'];
  expect(online(), 'R1 online at the start').toBe(true);
});
test.afterAll(() => {
  if (sh(GW, 'uci export network') !== net0) {
    console.log('N afterAll: restoring network');
    sh(GW, `uci import network <<'EOF'\n${net0}\nEOF\nuci commit network; ifup wwan; true`);
  }
});

async function apply(page: Page) {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Review internet changes' });
  await review.getByRole('button', { name: 'Apply with rollback timer' }).click();
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(GW) === '', 30_000), 'nothing left staged').toBe(true);
}
const preset = (page: Page, n: string) => main(page).getByRole('group', { name: 'Upstream DNS preset' }).getByRole('button', { name: n, exact: true });

test('@mutate @n3 N3 WAN DNS presets on the Wi-Fi uplink → netifd dns-server, resolv.conf; online throughout', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await openRoute(page, 'connection-vlan');

  await preset(page, 'Cloudflare (1.1.1.1)').click();
  await apply(page);
  expect(sh(GW, 'uci get network.wwan.peerdns')).toBe('0');
  expect(sh(GW, 'uci get network.wwan.dns')).toMatch(/^1\.1\.1\.1( 1\.0\.0\.1)?/);
  expect(await waitFor(() => st()['dns-server'].includes('1.1.1.1'), 30_000), 'netifd uses 1.1.1.1').toBe(true);
  expect(resolv()).toMatch(/nameserver 1\.1\.1\.1/);
  expect(resolv()).not.toMatch(new RegExp(`nameserver ${ispDns[0].replace(/\./g, '\\.')}`));
  expect(online()).toBe(true);
  expect(sh(GW, 'nslookup openwrt.org 127.0.0.1 2>&1'), 'router resolves names').toMatch(/Address:?\s+\d+\.\d+\.\d+\.\d+/);

  await preset(page, 'Custom').click();
  const custom = main(page).getByRole('textbox', { name: 'Custom DNS servers' });
  // Custom starts from the current servers (chips): drop them, add 9.9.9.9.
  for (const ip of ['1.1.1.1', '1.0.0.1']) await main(page).getByRole('button', { name: `Remove ${ip}`, exact: true }).click();
  await custom.fill('9.9.9.9');
  await custom.press('Enter');
  await apply(page);
  expect(sh(GW, 'uci get network.wwan.dns')).toBe('9.9.9.9');
  expect(await waitFor(() => JSON.stringify(st()['dns-server']) === '["9.9.9.9"]', 30_000), 'netifd uses only 9.9.9.9').toBe(true);

  await preset(page, "Use ISP's DNS").click();
  await apply(page);
  expect(trySh(GW, 'uci -q get network.wwan.peerdns') ?? '', 'peerdns default again').not.toBe('0');
  expect(await waitFor(() => JSON.stringify(st()['dns-server']) === JSON.stringify(ispDns), 45_000), 'ISP DNS back').toBe(true);

  expect(sh(GW, 'uci export network'), 'network byte-exact').toBe(net0);
});

test('@mutate @n3b N3b WAN DNS presets Quad9 / Google / AdGuard on the Wi-Fi uplink → netifd dns-server; back to ISP', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await openRoute(page, 'connection-vlan');
  for (const [label, servers] of [
    ['Quad9 Security (9.9.9.9)', ['9.9.9.9', '149.112.112.112']],
    ['Google (8.8.8.8)', ['8.8.8.8', '8.8.4.4']],
    ['AdGuard DNS (94.140.14.14)', ['94.140.14.14', '94.140.15.15']]
  ] as const) {
    await preset(page, label).click();
    await apply(page);
    expect(sh(GW, 'uci get network.wwan.peerdns'), `${label}: peerdns off`).toBe('0');
    expect(sh(GW, 'uci get network.wwan.dns'), `${label}: uci dns`).toBe(servers.join(' '));
    expect(await waitFor(() => JSON.stringify(st()['dns-server']) === JSON.stringify(servers), 30_000), `${label}: netifd dns-server`).toBe(true);
    expect(resolv(), `${label}: resolv.conf.auto`).toMatch(new RegExp(`nameserver ${servers[0].replace(/\./g, '\\.')}`));
    expect(sh(GW, 'nslookup openwrt.org 127.0.0.1 2>&1'), `${label}: router resolves`).toMatch(/Address:?\s+\d+\.\d+\.\d+\.\d+/);
  }
  await preset(page, "Use ISP's DNS").click();
  await apply(page);
  expect(await waitFor(() => JSON.stringify(st()['dns-server']) === JSON.stringify(ispDns), 45_000), 'ISP DNS back').toBe(true);
  expect(sh(GW, 'uci export network'), 'network byte-exact').toBe(net0);
});

// HW-22: a change that makes netifd restart a Wi-Fi-uplink interface (MTU, protocol) leaves it
// disabled (NO_DEVICE) on 25.12.7; Flux now brings it back (down + up) during Keep's health check.
test('@mutate @n1 N1 WAN connection type DHCP → Static (same address) → DHCP on the Wi-Fi uplink; online throughout', async ({ page }) => {
  test.setTimeout(900_000);
  const s0 = st();
  const addr = s0['ipv4-address']?.[0]?.address ?? '';
  const gw = sh(GW, 'ip route show default dev ' + s0.l3_device + ' | sed -n "s/^default via \\([0-9.]*\\).*/\\1/p" | head -1').trim();
  expect(addr && gw, 'have the DHCP address and gateway').toBeTruthy();
  await signIn(page, GW);
  await openRoute(page, 'connection-vlan');
  const type = main(page).getByRole('combobox', { name: 'Connection type' });
  await type.selectOption({ label: 'Static IP' });
  await main(page).getByRole('textbox', { name: 'IP address', exact: true }).fill(addr);
  await main(page).getByRole('textbox', { name: 'Subnet mask', exact: true }).fill('255.255.255.0');
  await main(page).getByRole('textbox', { name: 'Gateway address', exact: true }).fill(gw);
  await apply(page);
  expect(sh(GW, 'uci get network.wwan.proto')).toBe('static');
  expect(sh(GW, 'uci get network.wwan.ipaddr')).toMatch(new RegExp(`^${addr.replace(/\./g, '\\.')}`));
  expect(await waitFor(() => { const s = st(); return s.up && s.proto === 'static'; }, 45_000), 'netifd: wwan up, static').toBe(true);
  expect(sh(GW, 'pidof udhcpc >/dev/null && for p in $(pidof udhcpc); do tr "\\0" " " </proc/$p/cmdline; echo; done; true'), 'no DHCP client on the uplink').not.toContain(s0.l3_device);
  expect(await waitFor(() => online(), 30_000), 'still online on static').toBe(true);

  await type.selectOption({ label: 'Automatic (DHCP)' });
  await apply(page);
  expect(await waitFor(() => { const s = st(); return s.up && s.proto === 'dhcp'; }, 60_000), 'netifd: wwan up, DHCP').toBe(true);
  expect(await waitFor(() => online(), 30_000), 'online on DHCP').toBe(true);
  expect(sh(GW, 'uci export network'), 'network byte-exact').toBe(net0);
});

test('@mutate @n3mtu N3-MTU WAN MTU on the Wi-Fi uplink (HW-22: Flux brings wwan back)', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await openRoute(page, 'connection-vlan');
  // MTU 1400 on the uplink, then back.
  const dev = st().l3_device;
  const mtu = () => Number(/mtu (\d+)/.exec(sh(GW, `ip link show ${dev}`))?.[1]);
  const mtu0 = mtu();
  await main(page).locator('summary').filter({ hasText: /^Advanced WAN/ }).click();
  const mtuBox = main(page).getByRole('textbox', { name: 'MTU' }).or(main(page).getByRole('spinbutton', { name: 'MTU' })).first();
  await mtuBox.fill('1400');
  await apply(page);
  expect(sh(GW, 'uci get network.wwan.mtu')).toBe('1400');
  expect(await waitFor(() => st().up, 30_000), 'netifd: wwan up after Keep').toBe(true);
  expect(await waitFor(() => mtu() === 1400, 30_000), `${dev} MTU 1400`).toBe(true);
  expect(await waitFor(() => online(), 30_000), 'online with MTU 1400').toBe(true);
  await main(page).locator('summary').filter({ hasText: /^Advanced WAN/ }).click().catch(() => {});
  if (!(await mtuBox.isVisible())) await main(page).locator('summary').filter({ hasText: /^Advanced WAN/ }).click();
  await mtuBox.fill('');
  await apply(page);
  expect(trySh(GW, 'uci -q get network.wwan.mtu') ?? '', 'MTU option gone').toBe('');
  expect(await waitFor(() => st().up, 30_000), 'netifd: wwan up after Keep').toBe(true);
  expect(await waitFor(() => mtu() === mtu0, 30_000), `${dev} MTU back to ${mtu0}`).toBe(true);
  expect(await waitFor(() => online(), 30_000), 'online with the default MTU').toBe(true);
  expect(sh(GW, 'uci export network'), 'network byte-exact').toBe(net0);
});

// HW-22, rollback side: Revert restores the old network config, and that reload leaves wwan disabled
// too. Flux watches the uplink after the rollback and brings it back; the router must be online again.
test('@mutate @n3rb N3-RB WAN MTU on the Wi-Fi uplink, then Revert now → wwan back up, online, network byte-exact', async ({ page }) => {
  test.setTimeout(600_000);
  const mark = `hil-n3rb-${Date.now()}`;
  sh(GW, `logger -t hil ${mark}`);
  await signIn(page, GW);
  await openRoute(page, 'connection-vlan');
  await main(page).locator('summary').filter({ hasText: /^Advanced WAN/ }).click();
  const mtuBox = main(page).getByRole('textbox', { name: 'MTU' }).or(main(page).getByRole('spinbutton', { name: 'MTU' })).first();
  await mtuBox.fill('1400');
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await page.getByRole('dialog', { name: 'Review internet changes' }).getByRole('button', { name: 'Apply with rollback timer' }).click();
  const revert = page.getByRole('button', { name: 'Revert now', exact: true });
  await expect(revert).toBeEnabled({ timeout: 60_000 });
  // Let netifd reach the stuck state of the applied change first (as a user who waits, then reverts).
  expect(await waitFor(() => !st().up, 30_000), 'apply took wwan down').toBe(true);
  await revert.click();
  expect(await waitFor(() => (trySh(GW, 'uci -q get network.wwan.mtu') ?? '') === '', 30_000), 'MTU rolled back').toBe(true);
  expect(await waitFor(() => st().up, 60_000), 'netifd: wwan up again after the rollback').toBe(true);
  expect(await waitFor(() => online(), 30_000), 'online after the rollback').toBe(true);
  const log = sh(GW, `logread | sed -n "/${mark}/,\\$p" | grep -E "Interface 'wwan' is (disabled|enabled|now up)" | cut -c12-; true`);
  console.log(`N3-RB netifd:\n${log}`);
  expect(log, 'netifd disabled wwan (the HW-22 state was reached)').toMatch(/is disabled/);
  expect(await waitFor(() => uciChanges(GW) === '', 30_000), 'nothing left staged').toBe(true);
  expect(sh(GW, 'uci export network'), 'network byte-exact').toBe(net0);
});
