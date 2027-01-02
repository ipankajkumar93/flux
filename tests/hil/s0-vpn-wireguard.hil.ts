// WireGuard on the Gateway (R1), with R2 as the real other end (set up over SSH with wg/ip; R2's own
// config is never touched, its runtime links and the package are removed afterwards).
//  VPN0 (HW-33) No wireguard-tools: Server shows the "not installed" card (no Create), Client > WireGuard
//       config keeps Add connection disabled with Open Software. Screens at 320/375/1024/1440, light + dark.
//  VPN1 Install wireguard-tools from that card → Software; Create WireGuard server → wg0 up in netifd,
//       `wg` listens on 51820, wg0 in the LAN zone, Allow-WireGuard-wg0 rule; chip Active. Add device →
//       the downloaded .conf brings R2 up as a peer: handshake on R1, R2 pings 10.66.66.1 through it,
//       the page shows the handshake.
//  VPN2 Remove the device (handshake stops being accepted), Remove server (HW-33) → network + firewall
//       byte-exact, no wg0.
//  VPN3 Client · connect out: R2 runs a test server on 51821; Add connection (WireGuard config,
//       AllowedIPs = its tunnel address only) → R1's tunnel up, R1 pings 10.77.0.1 through it, R1's
//       default route and internet untouched. Remove → byte-exact.
//  Then Remove wireguard-tools in Software → /etc/apk/world + /etc/config byte-exact.
// HIL_COLUMN=monitored runs VPN3-MON with the roles swapped (tests/hil/lib/dut.ts): R2 (DUT) connects out
// to a test server on R1 (PEER, runtime-only link + nft accept, removed after). R2 first gets
// wireguard-tools through its own Software page and the HW-34 "Restart network service" notice (its LAN
// drops for ~20 s and comes back on the same static address). Split tunnel: R2's default route via R1 and
// its internet stay. VPN0-VPN2 (a WireGuard server on an AP) are not in this column yet (product
// question). The Adopted column skips: VPN is Managed by Gateway there (nav.ts). Unset = R1, as before.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { GW, changedConfigs, configSnapshot, sh, trySh, uciChanges, waitFor } from './lib/router';
import { expectRefused } from './lib/refused';
import { signIn, openRoute } from './lib/ui';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.skip(COLUMN === 'adopted', 'VPN is Managed by Gateway on an Adopted AP (nav.ts GATEWAY_ONLY_PAGES)');

const main = (page: Page) => page.locator('.main');
const SHOTS = process.env.SHOT_DIR || 'tests/hil/.results/shots-vpn';
const snap = () => ({ network: sh(DUT, 'uci export network'), firewall: sh(DUT, 'uci export firewall') });
const defRoute = () => /default via \S+ dev \S+/.exec(sh(DUT, 'ip route show default'))?.[0] ?? '';
const pkgState = () => sh(DUT, 'cat /etc/apk/world; ls /etc/config');
/** The other end (R2 for the Gateway column, R1 for the AP columns): runtime-only test links there. */
const r2 = (cmd: string, ms = 30_000) => trySh(PEER, cmd, ms) ?? '';
let s0 = { network: '', firewall: '' };
let p0 = '';
let r2world = '';
let route0 = '';

test.describe.configure({ mode: 'serial' });
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  s0 = snap();
  p0 = pkgState();
  r2world = sh(PEER, 'cat /etc/apk/world');
  route0 = defRoute();
  expect(
    sh(DUT, `[ -e /lib/netifd/proto/wireguard.sh ] && echo yes || echo no`).trim(),
    `${ON_AP ? 'R2' : 'R1'} starts without WireGuard`
  ).toBe('no');
});
test.beforeAll(async () => {
  // Lab reset: netifd keeps a handler it loaded earlier even after the package is gone; a stock router
  // that never had WireGuard does not. Restart it once so HW-34's "installed but not loaded" is real.
  if (sh(DUT, 'ubus call network get_proto_handlers').includes('"wireguard"')) {
    console.log('VPN beforeAll: netifd still lists wireguard from an earlier run; restarting it');
    trySh(DUT, '(/etc/init.d/network restart >/dev/null 2>&1 &)');
    await new Promise((r) => setTimeout(r, 15_000));
    expect(
      await waitFor(
        () => /[1-9] packets received/.test(trySh(DUT, 'ping -c 2 -W 3 1.1.1.1', 20_000) ?? ''),
        120_000,
        5000
      ),
      'uplink back'
    ).toBe(true);
    expect(sh(DUT, 'ubus call network get_proto_handlers').includes('"wireguard"')).toBe(false);
  }
});
test.afterAll(() => {
  r2(
    'ip link del wg-hil 2>/dev/null; ip link del wg-hilsrv 2>/dev/null; rm -f /tmp/hil-wg*; nft list chain inet fw4 input | grep -q hil-vpn3 && fw4 reload >/dev/null 2>&1; true'
  );
  if (sh(PEER, 'cat /etc/apk/world') !== r2world) {
    console.log(`VPN afterAll: ${ON_AP ? 'R1' : 'R2'} apk del wireguard-tools`);
    r2('apk del wireguard-tools', 120_000);
  }
  const now = snap();
  if (now.network !== s0.network || now.firewall !== s0.firewall) {
    console.log(`VPN afterAll: restoring network + firewall on ${ON_AP ? 'R2' : 'R1'}`);
    sh(
      DUT,
      `uci import network <<'EOF'\n${s0.network}\nEOF\nuci import firewall <<'EOF'\n${s0.firewall}\nEOF\nuci commit network; uci commit firewall; /etc/init.d/network reload; fw4 reload >/dev/null 2>&1; true`
    );
  }
  if (pkgState() !== p0) {
    console.log(`VPN afterAll: ${ON_AP ? 'R2' : 'R1'} apk del wireguard-tools`);
    trySh(DUT, 'apk del wireguard-tools', 120_000);
  }
});

async function shots(page: Page, name: string, target: ReturnType<Page['locator']>) {
  mkdirSync(SHOTS, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    for (const w of [320, 375, 1024, 1440]) {
      await page.setViewportSize({ width: w, height: 900 });
      await target.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/${name}-${theme}-${w}.png` });
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(over, `${name} ${theme} ${w}px: no horizontal scroll`).toBeLessThanOrEqual(0);
    }
  }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.setViewportSize({ width: 1440, height: 900 });
}

const seg = (page: Page, name: string) =>
  main(page)
    .getByRole('tab', { name, exact: true })
    .or(main(page).getByRole('button', { name, exact: true }))
    .first();
const wgDump = () => trySh(DUT, 'wg show all dump') ?? '';

test(`@mutate @vpn ${rowId('VPN0-VPN2')} WireGuard server: not installed → install → create → R2 peer handshake + ping → remove device + server`, async ({
  page
}) => {
  test.setTimeout(1_500_000);
  test.skip(ON_AP, 'Gateway rows: a WireGuard server on an AP is a product question (VPN3-MON runs the client side)');
  await signIn(page, GW);
  await openRoute(page, 'wireguard-openvpn');

  // VPN0
  const card = main(page).locator('.not-installed');
  await expect(card).toContainText("WireGuard isn't installed yet.");
  await expect(
    main(page).getByRole('button', { name: 'Create WireGuard server' }),
    'no Create without WireGuard'
  ).toHaveCount(0);
  await shots(page, 'vpn0-server', card);
  await seg(page, 'Client · connect out').click();
  await main(page).locator('.form-row').filter({ hasText: 'Type' }).getByRole('combobox').selectOption('wg');
  await expect(main(page).getByRole('button', { name: 'Add connection' })).toBeDisabled();
  await expect(main(page).locator('.wg-missing')).toContainText('WireGuard is not installed on this router.');
  await shots(page, 'vpn0-client', main(page).locator('.wg-missing'));
  expect(snap(), 'VPN0 wrote nothing').toEqual(s0);
  proof('VPN0', 'a card that says WireGuard is not installed, with the way to Software');
  proof('VPN0', 'no Create button, Add connection locked');
  proof('VPN0', 'nothing is written');
  proof('VPN0', 'right at every width, light and dark');

  // VPN1: install through the card.
  await seg(page, 'Server · let devices in').click();
  await card.getByRole('button', { name: 'Open Software ›' }).click();
  await expect(page).toHaveURL(/software$/);
  await main(page).getByRole('button', { name: 'Install wireguard-tools', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed wireguard-tools' }).first()).toBeVisible({
    timeout: 240_000
  });
  expect(sh(GW, 'apk info -e wireguard-tools kmod-wireguard; true').trim().split('\n')).toEqual([
    'wireguard-tools',
    'kmod-wireguard'
  ]);

  // HW-34: netifd has not loaded the handler yet: the page says so, offers one restart, and blocks Create.
  await openRoute(page, 'wireguard-openvpn');
  const notice = main(page).locator('.notice', { hasText: 'WireGuard is installed but not loaded yet.' });
  await expect(notice).toContainText('WireGuard is installed but not loaded yet.');
  expect(sh(GW, 'ubus call network get_proto_handlers').includes('"wireguard"'), 'netifd really lacks it').toBe(false);
  await expect(main(page).getByRole('button', { name: 'Create WireGuard server' })).toHaveCount(0);
  await shots(page, 'vpn1-restart-notice', notice);
  await notice.getByRole('button', { name: 'Restart network service' }).click();
  const rdlg = page.getByRole('dialog', { name: 'Restart the network service?' });
  await expect(rdlg).toContainText('about 20 seconds');
  await rdlg.getByRole('button', { name: 'Restart network service' }).click();
  // restartNetworkService() allows two 90 s rounds + 8 s call (HW-143); log any toast seen if it never turns ready.
  const okToast = page.locator('.toast').filter({ hasText: 'Network service restarted: WireGuard is ready' }).first();
  const seen = await okToast
    .waitFor({ state: 'visible', timeout: 210_000 })
    .then(
      () => true,
      async () => {
        const toasts = await page.locator('.toast').allInnerTexts().catch(() => []);
        console.log(`VPN1 restart toasts: ${JSON.stringify(toasts)}; handlers=${trySh(DUT, 'ubus call network get_proto_handlers') ?? '?'}`);
        return false;
      }
    );
  expect(seen, 'Network service restarted: WireGuard is ready toast').toBe(true);
  proof('VPN1', 'after the installation the page says that a network restart is needed');
  expect(sh(GW, 'ubus call network get_proto_handlers').includes('"wireguard"'), 'netifd loaded it').toBe(true);
  expect(
    await waitFor(() => /[1-9] packets received/.test(trySh(GW, 'ping -c 2 -W 3 1.1.1.1', 20_000) ?? ''), 90_000, 5000),
    'uplink back'
  ).toBe(true);
  // HW-143: once, netifd came back without `dhcp`.
  const loaded = sh(GW, 'ubus call network get_proto_handlers');
  for (const p of ['dhcp', 'dhcpv6', 'pppoe', 'static']) expect(loaded, `${p} is loaded`).toContain(`"${p}": {`);
  proof('VPN1', 'after the restart every connection type is loaded again and the internet is back');
  expect(
    await waitFor(() => (trySh(GW, 'cat /sys/class/net/phy1-ap0/carrier') ?? '').trim() === '1', 90_000, 5000),
    '5 GHz AP back on the air'
  ).toBe(true);
  await expect(notice).toHaveCount(0);
  await main(page).getByRole('button', { name: 'Create WireGuard server' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'WireGuard server created' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(await waitFor(() => /"up": true/.test(trySh(GW, 'ifstatus wg0') ?? ''), 60_000), 'netifd: wg0 up').toBe(true);
  expect(sh(GW, 'wg show wg0 listen-port').trim()).toBe('51820');
  expect(sh(GW, 'uci -q get firewall.@zone[0].network')).toMatch(/\bwg0\b/);
  expect(sh(GW, 'uci show firewall | grep -c "name=\'Allow-WireGuard-wg0\'"').trim()).toBe('1');
  proof('VPN1', 'the server runs on its port, in the LAN zone, with the port open');
  expect(uciChanges(GW)).toBe('');
  const srvCard = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'wg0' }) });
  await expect(srvCard.locator('.statechip')).toHaveText('Active');
  const srvPub = sh(GW, 'wg show wg0 public-key').trim();

  await srvCard.getByRole('button', { name: '+ Add device' }).click();
  await srvCard.getByPlaceholder('My phone').fill('HIL-R2');
  await srvCard.getByRole('button', { name: 'Add device & get QR' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Device added' }).first()).toBeVisible({ timeout: 120_000 });
  const dl = page.waitForEvent('download');
  await page.getByRole('dialog').getByRole('button', { name: 'Download .conf file' }).click();
  const conf = readFileSync((await (await dl).path())!, 'utf8');
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  const priv = /PrivateKey = (\S+)/.exec(conf)?.[1] ?? '';
  const addr = /Address = (\S+)/.exec(conf)?.[1] ?? '';
  const endpoint = /Endpoint = (\S+)/.exec(conf)?.[1] ?? '';
  console.log(`VPN1 conf: Address=${addr} Endpoint=${endpoint} server key matches=${conf.includes(srvPub)}`);
  expect(conf, 'the .conf names this server').toContain(`PublicKey = ${srvPub}`);
  expect(addr).toBe('10.66.66.2/32');
  expect(sh(GW, 'uci show network | grep -c "description=\'HIL-R2\'"').trim()).toBe('1');

  // R2 as the device: WireGuard from the feed, the .conf's key/address/endpoint, a host route only.
  r2('apk add wireguard-tools', 180_000);
  expect(r2('command -v wg'), 'R2 has wg').toContain('/wg');
  r2(
    `umask 077; printf '%s\\n' '${priv}' > /tmp/hil-wg.key; ip link add wg-hil type wireguard && wg set wg-hil private-key /tmp/hil-wg.key peer '${srvPub}' endpoint ${endpoint} allowed-ips 10.66.66.1/32 persistent-keepalive 5 && ip addr add ${addr} dev wg-hil && ip link set wg-hil up && ip route add 10.66.66.1/32 dev wg-hil`
  );
  expect(
    await waitFor(() => /bytes from 10\.66\.66\.1/.test(r2('ping -c 2 -W 2 10.66.66.1')), 60_000, 3000),
    'R2 → 10.66.66.1 through the tunnel'
  ).toBe(true);
  proof('VPN1', 'it reaches the router through the tunnel');
  const hs = Number(
    wgDump()
      .split('\n')
      .find((l) => l.startsWith('wg0\t') && l.includes('10.66.66.2/32'))
      ?.split('\t')[5]
  );
  console.log(`VPN1 R1 handshake ${hs} (now ${Math.floor(Date.now() / 1000)})`);
  expect(hs, 'R1 saw a handshake').toBeGreaterThan(0);
  proof('VPN1', 'a device made on the page connects with its file');
  await page.reload();
  await expect(srvCard).toContainText(/HIL-R2/, { timeout: 60_000 });
  await expect(srvCard, 'the page shows the handshake').not.toContainText('no handshake');
  proof('VPN1', 'the page shows the handshake');
  await shots(page, 'vpn1-server', srvCard);

  // VPN2: remove the device, then the server.
  await srvCard.locator('.devrow2').filter({ hasText: 'HIL-R2' }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed' }).first()).toBeVisible({ timeout: 120_000 });
  expect(sh(GW, 'uci show network | grep -c "description=\'HIL-R2\'"; true').trim()).toBe('0');
  expect(wgDump(), 'peer gone from wg0').not.toContain('10.66.66.2/32');
  // The same device tries again from the start: a new handshake is needed and must not come.
  r2(
    `umask 077; printf '%s\\n' '${priv}' > /tmp/hil-wg.key; wg set wg-hil peer '${srvPub}' remove; wg set wg-hil peer '${srvPub}' endpoint ${endpoint} allowed-ips 10.66.66.1/32 persistent-keepalive 5; ip route replace 10.66.66.1/32 dev wg-hil`
  );
  expect(r2('ping -c 6 -W 2 10.66.66.1', 40_000), 'no answer without the device entry').toContain('0 packets received');
  expect(r2('wg show wg-hil latest-handshakes').split(/\s+/)[1], 'a removed device gets no answer').toBe('0');
  proof('VPN2', 'a removed device cannot connect any more');
  await srvCard.getByRole('button', { name: 'Remove server' }).click();
  const dlg = page.getByRole('dialog', { name: 'Remove WireGuard server?' });
  await expect(dlg).toContainText('udp/51820');
  await expect(dlg).toContainText('wg0');
  proof('VPN2', 'Remove server asks first and names what goes');
  await shots(page, 'vpn2-remove-dialog', dlg);
  await dlg.getByRole('button', { name: 'Remove server' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'WireGuard server removed' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(await waitFor(() => !(trySh(GW, 'ip link show wg0') ?? '').includes('wg0'), 30_000), 'wg0 gone').toBe(true);
  expect(sh(GW, 'uci -q get firewall.@zone[0].network')).not.toMatch(/\bwg0\b/);
  expect(sh(GW, 'nft list chain inet fw4 input_wan | grep -c 51820; true').trim(), 'the port is closed again').toBe(
    '0'
  );
  proof('VPN2', 'the interface, the zone entry and the open port are gone');
  expect(uciChanges(GW)).toBe('');
  const now = snap();
  for (const c of ['network', 'firewall'] as const)
    if (now[c] !== s0[c]) console.log(`VPN2 ${c} differs:\n--- start\n${s0[c]}\n--- now\n${now[c]}`);
  expect(now, 'network + firewall byte-exact').toEqual(s0);
  proof('VPN2', 'settings as before');
  r2('ip link del wg-hil; rm -f /tmp/hil-wg.key; true');
});

test(`@mutate @vpn ${rowId('VPN-03')} A VPN range equal to the LAN or the uplink's is refused and named: server and imported config`, async ({
  page
}) => {
  test.setTimeout(600_000);
  test.skip(ON_AP, 'Gateway rows');
  // HW-69 is the kind of HW-64: should a range get through, the router puts its own LAN route back (in memory only).
  const lan = sh(GW, 'ip -4 route show dev br-lan proto kernel | head -1').trim().split(' ')[0]!;
  expect(lan, 'the LAN route to repair').toBe('192.168.1.0/24');
  sh(
    GW,
    `(i=0; while [ $i -lt 100 ]; do sleep 5; i=$((i+1)); ip -4 route show ${lan} dev br-lan proto kernel | grep -q . || { sleep 20; ip link del wg0 2>/dev/null; ip route replace ${lan} dev br-lan proto kernel scope link src ${GW}; }; done) >/dev/null 2>&1 &`
  );
  const before = configSnapshot(GW);
  const uplink = sh(GW, "ip -4 route get 1.1.1.1 | sed -n 's/.* src \\([0-9.]*\\).*/\\1/p'").trim();
  expect(uplink, 'the uplink address').toMatch(/^\d+(\.\d+){3}$/);
  await signIn(page, GW);
  await openRoute(page, 'wireguard-openvpn');
  const range = main(page).locator('.form-row').filter({ hasText: 'VPN Subnet' }).getByRole('textbox');
  await expectRefused(
    page,
    before,
    [
      '192.168.1.1/24',
      '192.168.1.1/25',
      '192.168.0.1/16',
      uplink.replace(/\.\d+$/, '.254/24'),
      '10.66.66.1',
      'office',
      ''
    ],
    async (v) => {
      await range.fill(v);
      await main(page).getByRole('button', { name: 'Create WireGuard server' }).click();
    }
  );
  await seg(page, 'Client · connect out').click();
  await main(page).getByPlaceholder('e.g. Office VPN').fill('HIL clash');
  await main(page).locator('.form-row').filter({ hasText: 'Type' }).getByRole('combobox').selectOption('wg');
  const key = `${'A'.repeat(43)}=`;
  await expectRefused(page, before, ['192.168.1.77/32 0.0.0.0/0', '10.77.0.2/32 192.168.1.0/24'], async (v) => {
    const [address, allowed] = v.split(' ');
    await main(page)
      .getByRole('textbox', { name: 'Config' })
      .fill(
        `[Interface]\nPrivateKey = ${key}\nAddress = ${address}\n[Peer]\nPublicKey = ${key}\nEndpoint = 192.0.2.1:51820\nAllowedIPs = ${allowed}\n`
      );
    await main(page).getByRole('button', { name: 'Add connection' }).click();
  });
  expect(changedConfigs(before, configSnapshot(GW)), 'nothing written').toEqual([]);
});

/**
 * AP columns: wireguard-tools onto R2 through its own Flux (VPN1's path): Software > Install, then the
 * HW-34 notice's "Restart network service". R2's LAN drops for ~20 s and returns on the same static
 * address; its route via R1 and its 2.4 GHz AP must be back. Nothing is written to /etc/config.
 */
async function installOnAp(page: Page) {
  const cfg0 = snap();
  await signIn(page, DUT);
  await openRoute(page, 'software');
  await main(page).getByRole('button', { name: 'Install wireguard-tools', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed wireguard-tools' }).first()).toBeVisible({
    timeout: 240_000
  });
  expect(sh(DUT, 'apk info -e wireguard-tools kmod-wireguard; true').trim().split('\n')).toEqual([
    'wireguard-tools',
    'kmod-wireguard'
  ]);
  await openRoute(page, 'wireguard-openvpn');
  const notice = main(page).locator('.notice', { hasText: 'WireGuard is installed but not loaded yet.' });
  await expect(notice).toContainText('WireGuard is installed but not loaded yet.');
  await notice.getByRole('button', { name: 'Restart network service' }).click();
  await page
    .getByRole('dialog', { name: 'Restart the network service?' })
    .getByRole('button', { name: 'Restart network service' })
    .click();
  // restartNetworkService() allows two 90 s rounds + 8 s call (HW-143); log any toast seen if it never turns ready.
  const okToast = page.locator('.toast').filter({ hasText: 'Network service restarted: WireGuard is ready' }).first();
  const seen = await okToast
    .waitFor({ state: 'visible', timeout: 210_000 })
    .then(
      () => true,
      async () => {
        const toasts = await page.locator('.toast').allInnerTexts().catch(() => []);
        console.log(`VPN1 restart toasts: ${JSON.stringify(toasts)}; handlers=${trySh(DUT, 'ubus call network get_proto_handlers') ?? '?'}`);
        return false;
      }
    );
  expect(seen, 'Network service restarted: WireGuard is ready toast').toBe(true);
  expect(sh(DUT, 'ubus call network get_proto_handlers').includes('"wireguard"'), 'netifd on R2 loaded it').toBe(true);
  expect(sh(DUT, 'uci -q get network.lan.ipaddr').split('/')[0], 'R2 back on its own address').toBe(DUT);
  expect(await waitFor(() => defRoute() === route0, 60_000, 3000), 'R2 default route via R1 back').toBe(true);
  expect(
    await waitFor(
      () => /[1-9] packets received/.test(trySh(DUT, 'ping -c 2 -W 3 1.1.1.1', 20_000) ?? ''),
      90_000,
      5000
    ),
    'R2 online again'
  ).toBe(true);
  expect(
    await waitFor(() => (trySh(DUT, 'cat /sys/class/net/phy0-ap0/carrier') ?? '').trim() === '1', 90_000, 5000),
    'R2 2.4 GHz AP back on the air'
  ).toBe(true);
  expect(snap(), 'install + restart wrote no network/firewall config').toEqual(cfg0);
  expect(uciChanges(DUT)).toBe('');
}

test(`@mutate @vpn ${rowId('VPN3')} WireGuard client: R1 connects out to a test server on R2 (split tunnel); Remove → byte-exact; uninstall`, async ({
  page
}) => {
  test.setTimeout(900_000);
  if (ON_AP) await installOnAp(page);
  expect(sh(DUT, '[ -e /lib/netifd/proto/wireguard.sh ] && echo yes || echo no').trim(), 'needs VPN1').toBe('yes');
  // R2: a server on 51821, keys made there; it accepts R1's key once Flux shows it (set below).
  r2('apk info -e wireguard-tools >/dev/null || apk add wireguard-tools', 180_000);
  r2(
    'umask 077; wg genkey > /tmp/hil-wgsrv.key; wg genkey > /tmp/hil-wgcli.key; ip link add wg-hilsrv type wireguard && wg set wg-hilsrv listen-port 51821 private-key /tmp/hil-wgsrv.key && ip addr add 10.77.0.1/24 dev wg-hilsrv && ip link set wg-hilsrv up'
  );
  const srvPub = r2('wg pubkey < /tmp/hil-wgsrv.key').trim();
  const cliPriv = r2('cat /tmp/hil-wgcli.key').trim();
  const cliPub = r2('wg pubkey < /tmp/hil-wgcli.key').trim();
  r2(`wg set wg-hilsrv peer '${cliPub}' allowed-ips 10.77.0.2/32`);
  // R2's fw4 rejects input from interfaces in no zone (defaults input REJECT): let the test link in,
  // runtime only (no config written; `fw4 reload` in cleanup drops it).
  r2('nft insert rule inet fw4 input iifname "wg-hilsrv" accept comment "hil-vpn3"');
  const quick = `[Interface]\nPrivateKey = ${cliPriv}\nAddress = 10.77.0.2/32\n\n[Peer]\nPublicKey = ${srvPub}\nEndpoint = ${PEER}:51821\nAllowedIPs = 10.77.0.1/32\nPersistentKeepalive = 5\n`;

  await signIn(page, DUT);
  await openRoute(page, 'wireguard-openvpn');
  await seg(page, 'Client · connect out').click();
  await main(page).getByPlaceholder('e.g. Office VPN').fill('HIL R2');
  await main(page).locator('.form-row').filter({ hasText: 'Type' }).getByRole('combobox').selectOption('wg');
  await main(page).getByRole('textbox', { name: 'Config' }).fill(quick);
  await main(page).getByRole('button', { name: 'Add connection' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Connection added' }).first()).toBeVisible({
    timeout: 180_000
  });
  const ifn = sh(DUT, `uci show network | sed -n "s/^network\\.\\(vpnc_[a-z0-9_]*\\)=interface$/\\1/p"`).trim();
  console.log(`${rowId('VPN3')} client interface on ${DUT}: ${ifn}`);
  expect(ifn).toMatch(/^vpnc_/);
  const through = await waitFor(
    () => /bytes from 10\.77\.0\.1/.test(trySh(DUT, 'ping -c 2 -W 2 10.77.0.1') ?? ''),
    60_000,
    3000
  );
  if (!through) {
    console.log(
      `VPN3 DIAG client (${DUT}) ifstatus:\n${trySh(DUT, `ifstatus ${ifn}`)}\nR1 wg:\n${trySh(DUT, 'wg show all')}\nR1 routes:\n${trySh(DUT, 'ip route; ip addr show dev ' + ifn)}\nR1 uci:\n${trySh(DUT, `uci show network | grep ${ifn}`)}`
    );
    console.log(
      `VPN3 DIAG server (${PEER}) wg:\n${r2('wg show all; ip addr show dev wg-hilsrv; nft list chain inet fw4 input | grep -c hil-vpn3; true')}`
    );
  }
  expect(through, 'R1 → 10.77.0.1 through the tunnel').toBe(true);
  expect(Number(r2('wg show wg-hilsrv latest-handshakes').split(/\s+/)[1]), 'R2 saw the handshake').toBeGreaterThan(0);
  expect(defRoute(), 'default route untouched (split tunnel)').toBe(route0);
  expect(/[1-9] packets received/.test(trySh(DUT, 'ping -c 2 -W 3 1.1.1.1', 20_000) ?? ''), 'internet still up').toBe(
    true
  );
  proof(rowId('VPN3'), 'the connection from a file is up and reaches the other side');
  proof(rowId('VPN3'), 'the normal internet line is not touched');
  const row = main(page).locator('.devrow2').filter({ hasText: ifn }).first();
  await expect(row.locator('b'), 'the row carries the name that was typed in').toContainText('HIL R2');
  await expect(row.locator('.statechip')).toHaveText('Connected');
  proof(rowId('VPN3'), 'the page shows it as connected with its name');
  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed' }).first()).toBeVisible({ timeout: 180_000 });
  expect(await waitFor(() => !(trySh(DUT, `ip link show ${ifn}`) ?? '').includes(ifn), 30_000)).toBe(true);
  expect(uciChanges(GW)).toBe('');
  expect(snap(), 'network + firewall byte-exact').toEqual(s0);
  proof(rowId('VPN3'), 'Remove leaves nothing');
  r2('ip link del wg-hilsrv; rm -f /tmp/hil-wg*; fw4 reload >/dev/null 2>&1; true');

  // Uninstall through Software.
  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('wireguard-tools');
  const pkgRow = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^wireguard-tools$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await pkgRow.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed wireguard-tools' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(await waitFor(() => pkgState() === p0, 60_000), '/etc/apk/world + /etc/config as at the start').toBe(true);
  await openRoute(page, 'wireguard-openvpn');
  await expect(main(page).locator('.not-installed')).toContainText("WireGuard isn't installed yet.");
});
