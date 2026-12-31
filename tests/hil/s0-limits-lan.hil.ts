// What the forms of Internet, Local Network and local names must refuse (WAN-05, WAN-06, LAN-03, LAN-04, DNS-02): a
// message with the reason, nothing written, the old connection goes on. One test for each case, so that one gap does
// not hide the others.
import { expect, test, type Page } from '@playwright/test';
import { ON_AP, uplinkOf } from './lib/dut';
import { proof } from './lib/proof';
import { backTo, dnsmasqUp, expectRefused } from './lib/refused';
import { AP, GW, configSnapshot, restoreConfigs, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, pickTab, signIn } from './lib/ui';
import { applyButton, connectionType, field, main } from './lib/wanForm';

test.skip(ON_AP, 'Gateway rows');
let before: Record<string, string> = {};
test.beforeEach(() => {
  test.setTimeout(400_000);
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
});
test.afterEach(async ({ page }) => {
  await backTo(page, before);
  expect(uciChanges(GW), 'nothing staged').toBe('');
  expect(dnsmasqUp(), 'DNS and DHCP run at the end').toBe('up');
});

const online = () => trySh(GW, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok') === 'ok';
const cancel = async (page: Page) => {
  const c = page.getByRole('dialog').getByRole('button', { name: /^(Cancel|Back)/ });
  if (await c.count()) await c.first().click();
};
const net24 = (ip: string) => ip.replace(/\d+$/, '');

async function staticWan(page: Page, values: string[], names?: RegExp) {
  await signIn(page, GW, 'connection-vlan');
  await connectionType(page).selectOption('static');
  await expectRefused(
    page,
    before,
    values,
    async (v) => {
      const [ip, mask, gw] = v.split(' ') as [string, string, string];
      await field(page, 'IP address').fill(ip);
      await field(page, 'Subnet mask').fill(mask);
      await field(page, 'Gateway address').fill(gw);
      await applyButton(page).first().click();
    },
    () => cancel(page),
    names
  );
  expect(online(), 'the old connection goes on').toBe(true);
}

test('@mutate @limitslan WAN-05 Static WAN address in the range of the LAN', async ({ page }) => {
  const lan = net24(GW);
  await staticWan(
    page,
    [`${lan}50 255.255.255.0 ${lan}254`],
    new RegExp(`lan[\\s\\S]*${GW.replace(/\./g, '\\.')}`, 'i')
  );
  proof('WAN-05', 'an address in the LAN range is refused before anything is written');
  proof('WAN-05', 'the message names the other network and its address');
  // 192.168.0.0/16 as seen from another third number.
  const other = GW.replace(/\.\d+\.\d+$/, '.200.50');
  await page.reload();
  await staticWan(page, [`${other} 255.255.0.0 ${other.replace(/50$/, '1')}`], /lan/i);
  proof('WAN-05', 'a wider mask that takes in the LAN is refused too');
  proof('WAN-05', 'the old connection goes on');
});
test('@mutate @limitslan WAN-06 Gateway outside the subnet', async ({ page }) => {
  await staticWan(page, ['203.0.113.42 255.255.255.0 198.51.100.1', '203.0.113.42 255.255.255.252 203.0.113.46']);
  proof('WAN-06', 'a gateway outside the subnet is refused');
});
test('@mutate @limitslan WAN-06 The own address as gateway', async ({ page }) => {
  await staticWan(page, ['203.0.113.42 255.255.255.0 203.0.113.42']);
  proof('WAN-06', 'the own address as gateway is refused');
});
test('@mutate @limitslan WAN-06 Network and broadcast address; the old connection goes on', async ({ page }) => {
  await staticWan(page, [
    '203.0.113.0 255.255.255.0 203.0.113.1',
    '203.0.113.255 255.255.255.0 203.0.113.1',
    '203.0.113.127 255.255.255.128 203.0.113.1'
  ]);
  proof('WAN-06', 'network and broadcast address are refused');
  proof('WAN-06', 'the old connection goes on after every refusal');
});

const lanIp = (page: Page) => field(page, 'Router address');
async function routerAddress(page: Page, values: string[], names?: RegExp) {
  await signIn(page, GW, 'local-network');
  await expect(lanIp(page)).toHaveValue(GW, { timeout: 30_000 });
  await expectRefused(
    page,
    before,
    values,
    async (v) => {
      await lanIp(page).fill(v);
      await applyButton(page).first().click();
    },
    () => cancel(page),
    names
  );
}

test('@mutate @limitslan LAN-03 Router address in the range of the internet uplink', async ({ page }) => {
  const up = uplinkOf(GW);
  expect(up.address).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  await routerAddress(page, [`${net24(up.address)}77`], new RegExp(`${up.iface}|internet`, 'i'));
  proof('LAN-03', 'a range of the internet uplink is refused and names it');
});
test('@mutate @limitslan LAN-03 Router address in the range of a guest network, IoT or segment', async ({ page }) => {
  // Networks as the pages save them, without Wi-Fi: only their address counts here.
  sh(
    GW,
    `uci batch <<'EOF'
set network.br_hilseg=device
set network.br_hilseg.type='bridge'
set network.br_hilseg.name='br-hilseg'
set network.br_hilseg.bridge_empty='1'
set network.seg_hilrange=interface
set network.seg_hilrange.proto='static'
set network.seg_hilrange.device='br-hilseg'
set network.seg_hilrange.ipaddr='10.77.5.1'
set network.seg_hilrange.netmask='255.255.255.0'
commit network
EOF
ubus call network reload`
  );
  const start = before;
  before = configSnapshot(GW);
  try {
    await routerAddress(page, ['10.77.5.9'], /hilrange/i);
  } finally {
    before = start;
    restoreConfigs(GW, before);
  }
  proof('LAN-03', 'a range of guest, IoT or a segment is refused and names it');
});
test('@mutate @limitslan LAN-03 Router address in the range of a VPN', async ({ page }) => {
  // A tunnel that never comes up: a range that is only configured counts as well.
  sh(
    GW,
    `uci batch <<'EOF'
set network.hilvpn=interface
set network.hilvpn.proto='wireguard'
set network.hilvpn.disabled='1'
set network.hilvpn.private_key='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
add_list network.hilvpn.addresses='10.78.5.1/24'
commit network
EOF`
  );
  const start = before;
  before = configSnapshot(GW);
  try {
    await routerAddress(page, ['10.78.5.9'], /hilvpn|vpn/i);
  } finally {
    before = start;
    restoreConfigs(GW, before);
  }
  proof('LAN-03', 'a range of a VPN is refused and names it');
});
test('@mutate @limitslan LAN-03 Router address: network, broadcast, loopback, multicast, text', async ({ page }) => {
  const n = net24(GW);
  await routerAddress(page, [`${n}0`, `${n}255`, '127.0.0.1', '224.0.0.1', '0.0.0.0', '255.255.255.255', n, 'router']);
  proof('LAN-03', 'network, broadcast, loopback and multicast addresses and text are refused');
});
test('@mutate @limitslan LAN-03 After every refusal nothing is written and the page still has its address', async ({
  page
}) => {
  await routerAddress(page, ['router', '300.1.1.1']);
  await page.reload();
  await expect(lanIp(page)).toHaveValue(GW, { timeout: 30_000 });
  expect(configSnapshot(GW)).toEqual(before);
  proof('LAN-03', 'nothing is written');
});

test('@mutate @limitslan LAN-04 DHCP pool: From after To, network and broadcast address', async ({ page }) => {
  await signIn(page, GW, 'local-network');
  const from = main(page).getByLabel(/^DHCP pool From last octet/);
  const to = main(page).getByLabel(/^DHCP pool To last octet/);
  await expect(from).toBeVisible({ timeout: 30_000 });
  await expectRefused(
    page,
    before,
    ['200 100', '0 100', '100 255', '100 300', '-1 50'],
    async (v) => {
      const [a, b] = v.split(' ') as [string, string];
      await from.fill(a);
      await to.fill(b);
      await applyButton(page).first().click();
    },
    () => cancel(page)
  );
  proof('LAN-04', 'From after To, and network or broadcast address in the pool, are refused');
});

async function names(page: Page) {
  await signIn(page, GW, 'local-network');
  await pickTab(page, 'DNS & Local Names').click();
}
const box = (page: Page, name: string) => main(page).getByRole('textbox', { name, exact: true });
async function addHost(page: Page, host: string, ip: string) {
  await box(page, 'Hostname').fill(host);
  await main(page).getByRole('textbox', { name: 'IP address' }).fill(ip);
  await main(page).getByRole('button', { name: 'Add hostname' }).click();
}
async function addAlias(page: Page, alias: string, target: string) {
  await box(page, 'Alias name').fill(alias);
  await box(page, 'Points to hostname').fill(target);
  await main(page).getByRole('button', { name: 'Add alias' }).click();
}
/** What another machine on the LAN is told. */
const ask = (name: string) => trySh(AP, `nslookup ${name} ${GW} 2>&1; true`) ?? '';

test('@mutate @limitslan DNS-02 Local names, addresses and aliases that are not valid; a wildcard', async ({
  page
}) => {
  await names(page);
  await expectRefused(
    page,
    before,
    ['bad_name! 192.168.1.50', '-nas.lan 192.168.1.50', 'nas.lan 192.168.1.999', 'a b 192.168.1.50', 'nas.lan nas'],
    async (v) => {
      const at = v.lastIndexOf(' ');
      await addHost(page, v.slice(0, at), v.slice(at + 1));
    }
  );
  await expectRefused(page, before, ['plex.lan>', 'bad!>nas.lan', 'same.lan>same.lan'], async (v) => {
    const [alias, target] = v.split('>') as [string, string];
    await addAlias(page, alias, target);
  });
  proof('DNS-02', 'names, addresses and aliases that are not valid are refused');
  await expectRefused(page, before, ['*.home.lan 192.168.1.50', '* 192.168.1.50'], async (v) => {
    const at = v.lastIndexOf(' ');
    await addHost(page, v.slice(0, at), v.slice(at + 1));
  });
  proof('DNS-02', 'a wildcard is refused with a message');
});
test('@mutate @limitslan DNS-02 A real site as local name, an alias to nothing: only these change', async ({
  page
}) => {
  await names(page);
  expect(ask('example.com'), 'the real site answers at the start').toMatch(/Address[^\n]*: ?\d+\./);
  await addHost(page, 'example.com', '192.168.1.50');
  await expect(main(page)).toContainText('example.com', { timeout: 60_000 });
  expect(await waitFor(() => ask('example.com').includes('192.168.1.50'), 30_000)).toBe(true);
  expect(ask('openwrt.org')).toMatch(/Address[^\n]*: ?\d+\./);
  expect(ask('openwrt.org')).not.toContain('192.168.1.50');
  proof('DNS-02', 'a local name equal to a real site: only that name changes, other sites open');
  expect(dnsmasqUp()).toBe('up');

  await addAlias(page, 'hil-nowhere.lan', 'hil-missing.lan');
  expect(await waitFor(() => /hil-nowhere\.lan/.test(sh(GW, 'uci show dhcp')), 60_000), 'the alias is stored').toBe(
    true
  );
  await page.waitForTimeout(3000);
  // BusyBox names the alias and its target, and no address.
  expect(ask('hil-nowhere.lan')).toContain('canonical name = hil-missing.lan');
  expect(ask('hil-nowhere.lan').split('hil-nowhere.lan').slice(1).join(''), 'no address').not.toMatch(/Address/);
  expect(ask('openwrt.org')).toMatch(/Address[^\n]*: ?\d+\./);
  proof('DNS-02', 'an alias to a name that does not exist gives no answer and stops nothing');
  // The form empties itself when the alias is confirmed.
  await expect(box(page, 'Alias name')).toHaveValue('', { timeout: 60_000 });
  // Each of these stops dnsmasq when it is written: DNS and DHCP of the home are gone (HW-135).
  const start = before;
  before = configSnapshot(GW);
  try {
    await expectRefused(
      page,
      before,
      ['hil-missing.lan>hil-nowhere.lan', 'hil-nowhere.lan>other.lan', 'HIL-NOWHERE.lan>other.lan'],
      async (v) => {
        const [alias, target] = v.split('>') as [string, string];
        await addAlias(page, alias, target);
      },
      undefined,
      /point back to itself|already exists/
    );
  } finally {
    before = start;
  }
  proof('DNS-02', 'an alias that exists already, and a loop over two aliases, are refused with the reason');
  expect(dnsmasqUp()).toBe('up');
  expect(uciGet(GW, 'dhcp.lan.ignore')).not.toBe('1');
  expect(sh(GW, "netstat -lnu | grep -c ':67 '; true").trim(), 'the DHCP server listens').not.toBe('0');
  proof('DNS-02', 'DNS and DHCP run after each');
  await openRoute(page, 'overview');
});
