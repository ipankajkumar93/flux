// Network Doctor finds each fault: DOC-01 on the Gateway, DOC-02 on an access point. Every fault is real and made on the
// router: names, route, line, memory, a radio. All but the radio are runtime only and end by themselves after some
// minutes, also when this run dies. The provider's modem in front of R1 is a router itself (double NAT).
import { expect, test, type Locator, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn, uplinkOf } from './lib/dut';
import { proof } from './lib/proof';
import { GW, configSnapshot, restoreConfigs, runningAps, sh, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const rows = (page: Page) => main(page).locator('.doc-row');
const row = (page: Page, text: string | RegExp) => rows(page).filter({ hasText: text });
let before: Record<string, string> = {};
let aps = '';
const onAir = () => runningAps(DUT).split('\n').sort().join('\n');

test.beforeEach(async ({ page }) => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
  aps = onAir();
  await signIn(page, DUT);
});
test.afterEach(async () => {
  mend();
  if (restoreConfigs(DUT, before).includes('wireless')) sh(DUT, 'wifi reload');
  expect(await waitFor(() => onAir() === aps, 90_000), 'every Wi-Fi is back').toBe(true);
});

/** Breaks something now and mends it after `sec` seconds by itself; mend() does it at once. */
function breakIt(cmd: string, back: string, sec = 240): void {
  sh(
    DUT,
    `cat > /tmp/hil-doc-back <<'X'\n${back}\nX\n${cmd}\n(sleep ${sec}; [ -e /tmp/hil-doc-back ] && sh /tmp/hil-doc-back; rm -f /tmp/hil-doc-back) >/dev/null 2>&1 </dev/null &`
  );
}
const mend = () => trySh(DUT, '[ ! -e /tmp/hil-doc-back ] || { sh /tmp/hil-doc-back; rm -f /tmp/hil-doc-back; }; true');
const dropOut = (rule: string) =>
  `nft add table inet hil_doc; nft add chain inet hil_doc out '{ type filter hook output priority 0; }'; nft add rule inet hil_doc out ${rule} drop`;

async function look(page: Page): Promise<void> {
  if (!page.url().includes('#network-doctor')) await openRoute(page, 'network-doctor');
  const b = main(page).getByRole('button', { name: 'Re-run', exact: true });
  await expect(b).toBeEnabled({ timeout: 90_000 });
  await b.click();
  await expect(b).toBeEnabled({ timeout: 90_000 });
}
const bad = async (r: Locator) => {
  await expect(r).toHaveCount(1);
  await expect(r).toContainText(/Critical|Warning/);
};
const names = 'Names do not resolve (DNS).';
/** Names cannot be asked for any more, addresses still answer. dnsmasq forgets what it knows. */
const noNames = () => {
  breakIt(
    `${dropOut('oifname != "lo" meta l4proto { tcp, udp } th dport { 53, 853 }')}; /etc/init.d/dnsmasq restart; sleep 2`,
    'nft delete table inet hil_doc'
  );
  expect(trySh(DUT, 'nslookup openwrt.org 127.0.0.1 >/dev/null 2>&1 && echo yes'), 'names are dead').not.toBe('yes');
  expect(sh(DUT, 'ping -c2 -W3 1.1.1.1'), 'addresses answer').toMatch(/[1-9] packets received/);
};

test('@mutate @docfault DOC-01 Every fault is found and is green after the repair', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(1_200_000);
  const up = 'Internet connection is up.';
  const good = async () => {
    await look(page);
    await expect(row(page, up)).toContainText('Healthy');
  };
  await good();
  const line = uplinkOf(GW);
  const status = JSON.parse(sh(GW, `ubus call network.interface.${line.iface} status`)) as {
    device?: string;
    'ipv4-address'?: { address: string }[];
  };
  const nat = row(page, 'This router is behind another router (double NAT).');
  await expect(nat).toContainText(`WAN address ${status['ipv4-address']?.[0]?.address} comes from ${line.nexthop}`);
  proof('DOC-01', 'another router in front: found and named');

  noNames();
  await look(page);
  await bad(row(page, names));
  await row(page, names).getByRole('button', { name: /^Open/ }).click();
  await expect(page).toHaveURL(/#local-network\/dns-local-names/);
  await expect(main(page)).toContainText('DNS Resolver', { timeout: 60_000 });
  proof('DOC-01', 'names do not resolve: found, with the way to the DNS page');
  mend();
  await good();
  await expect(row(page, names)).toHaveCount(0);

  const route = sh(GW, 'ip -4 route show default | head -1').trim();
  expect(route).toMatch(/^default via /);
  breakIt(`ip route del ${route}`, `ip route replace ${route}`);
  await look(page);
  await expect(row(page, up), 'without a route').toHaveCount(0);
  await bad(row(page, /The internet does not answer\.|Internet connection \(WAN\) is down\./));
  proof('DOC-01', 'no route to the internet: found');
  mend();
  await good();

  breakIt(`ifdown ${line.iface}`, `ifup ${line.iface}`);
  await look(page);
  await bad(row(page, 'Internet connection (WAN) is down.'));
  await expect(row(page, 'Internet connection (WAN) is down.').getByRole('button', { name: /^Open/ })).toBeVisible();
  proof('DOC-01', 'the internet line is down: found');
  mend();
  expect(await waitFor(() => /[1-9] packets rec/.test(trySh(GW, 'ping -c2 -W3 1.1.1.1') ?? ''), 90_000)).toBe(true);
  await good();

  // Leaves about 7% of the memory (35 MB on the lab's routers) and gives it back after a minute and a half.
  breakIt(
    `mkdir -p /tmp/hil-mem; mount -t tmpfs -o size=95% tmpfs /tmp/hil-mem; n=$(awk '/MemAvailable/{a=$2} /MemTotal/{t=$2} END{printf "%d",(a-t*0.07)/1024}' /proc/meminfo); dd if=/dev/zero of=/tmp/hil-mem/fill bs=1M count=$n 2>/dev/null`,
    'umount /tmp/hil-mem; rmdir /tmp/hil-mem',
    90
  );
  await look(page);
  await bad(row(page, /Memory is 9\d% used/));
  proof('DOC-01', 'memory nearly full: found');
  mend();
  await look(page);
  await expect(row(page, /Memory use is healthy/)).toContainText('Healthy');

  // The 2.4 GHz radio gets a channel its driver refuses, as after a wrong hand-made change.
  const wifi = row(page, /Wi-Fi/);
  await expect(wifi).toContainText('Healthy');
  sh(GW, "uci set wireless.radio0.channel='77'; uci commit wireless; wifi reload radio0");
  expect(await waitFor(() => !/^phy0-/m.test(onAir()), 90_000), 'the radio is dead').toBe(true);
  await look(page);
  await bad(wifi);
  proof('DOC-01', 'a radio that does not start: found');
  restoreConfigs(GW, before);
  sh(GW, 'wifi reload radio0');
  expect(await waitFor(() => onAir() === aps, 90_000), 'the radio is back').toBe(true);
  await look(page);
  await expect(wifi).toContainText('Healthy');
  await expect(row(page, up)).toContainText('Healthy');
  proof('DOC-01', 'each line is green again after the repair');
});

test('@mutate @docfault DOC-02 The Doctor on an access point', async ({ page }) => {
  test.skip(!ON_AP, 'access point row');
  test.setTimeout(900_000);
  const ok = `Internet comes through the LAN from ${GW} (access point).`;
  await look(page);
  await expect(row(page, ok)).toContainText('Healthy');
  await expect(rows(page).filter({ hasText: /\bWAN\b/ }), 'no word of a WAN').toHaveCount(0);
  proof('DOC-02', 'internet through the main router: said so, no word of a WAN');

  noNames();
  await look(page);
  await bad(row(page, names));
  await row(page, names).getByRole('button', { name: /^Open/ }).click();
  await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(5000);
  await expect(main(page), 'a page this access point has').not.toContainText(/not available|page not found/i);
  await expect(main(page), 'and where its names can be set right').toContainText(/DNS/);
  proof('DOC-02', 'names do not resolve: the way leads to a page this access point has');
  mend();
  await look(page);
  await expect(row(page, ok)).toContainText('Healthy');
  await expect(row(page, names)).toHaveCount(0);

  // The cable to the Gateway out, as this access point feels it: nothing of R1 comes in, nothing gets out through it.
  // Its own devices (this computer) still reach it.
  breakIt(
    `${dropOut(`oifname "br-lan" ip daddr != ${GW.replace(/\d+$/, '0')}/24`)}; nft add rule inet hil_doc out ip daddr ${GW} drop; nft add chain inet hil_doc in '{ type filter hook input priority 0; }'; nft add rule inet hil_doc in ip saddr ${GW} drop`,
    'nft delete table inet hil_doc'
  );
  await look(page);
  await expect(row(page, ok), 'not healthy').toHaveCount(0);
  await expect(rows(page).filter({ hasText: /\bWAN\b.*down/ })).toHaveCount(0);
  await expect(rows(page).filter({ hasText: 'Critical' }).first()).toContainText(
    /(main router|gateway)\b.{0,40}(cannot be reached|not reachable|unreachable|does not answer)/i
  );
  proof('DOC-02', 'the main router cannot be reached: it says that, not that the WAN is down');
  mend();
  await look(page);
  await expect(row(page, ok)).toContainText('Healthy');
  proof('DOC-02', 'green again after the repair');
});
