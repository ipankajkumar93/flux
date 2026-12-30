// The guest network next to other features: the segment template Guest (GUEST-03), a DNS server of the LAN's own and
// ad blocking (GUEST-07). Gateway column; R2 is the client.
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, expectColumn } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { dropClients, joinClient } from './lib/guests';
import { proof } from './lib/proof';
import { sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';

test.skip(ON_AP, 'the client is R2: Gateway rows');
const main = (page: Page) => page.locator('.main');
let before: Both;
let world = '';

test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  expect(uciGet(DUT, 'network.guest'), 'no guest network yet').toBe('');
  before = takeBoth();
  world = sh(DUT, 'cat /etc/apk/world');
});
test.afterEach(() => {
  dropClients(PEER);
  cleanupProbe(PEER);
  if (sh(DUT, 'apk info -e adblock; true')) {
    trySh(DUT, '/etc/init.d/adblock stop; apk del adblock', 180_000);
    trySh(DUT, 'rm -f /etc/config/adblock; rm -rf /etc/adblock');
  }
  putBoth(before);
  sh(DUT, '/etc/init.d/dnsmasq restart; sleep 3; true');
  expect(sh(DUT, 'cat /etc/apk/world'), 'the same packages as before').toBe(world);
});

const net24 = (ip: string) => ip.split('.').slice(0, 3).join('.');
async function makeGuest(page: Page) {
  await openRoute(page, 'guest-wi-fi');
  await main(page).getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  return wifiOf('guest');
}
/** Name, password and 2.4 GHz address of network `net`, once it is on the air. */
async function wifiOf(net: string) {
  const secs = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='${net}'$/\\1/p"`).split('\n');
  const sec = secs.find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0')!;
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  const bssid = () =>
    sh(DUT, `iw dev | awk '/Interface/{i=$2} /addr/{a=$2} /ssid ${ssid}$/{if (i ~ /^phy0/) print a}'`).split('\n')[0]!;
  expect(await waitFor(() => bssid() !== '', 90_000), `${ssid} is on 2.4 GHz`).toBe(true);
  return { ssid, key: uciGet(DUT, `wireless.${sec}.key`), bssid: bssid(), gw: uciGet(DUT, `network.${net}.ipaddr`) };
}

test('@mutate @gwith GUEST-03 Guest Wi-Fi and the segment template Guest side by side', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  const g = await makeGuest(page);
  await openRoute(page, 'network-segments');
  await main(page).locator('.seg-preset-btn').filter({ hasText: 'Internet only' }).click();
  const dlg = page.getByRole('dialog').first();
  const name = await dlg.getByRole('textbox', { name: /Network Name/ }).inputValue();
  console.log(`GUEST-03 the template names the segment "${name}"`);
  if (!name) await dlg.getByRole('textbox', { name: /Network Name/ }).fill('Guest');
  await dlg.getByRole('button', { name: /^Next/ }).click();
  if ((await dlg.getByText('Wi-Fi Network #1').count()) === 0)
    await dlg.getByRole('button', { name: /Add Wi-Fi Name/ }).click();
  await dlg.getByRole('textbox', { name: /Wi-Fi Name/ }).fill('FluxHIL-Seg');
  await dlg.locator('.pw-wrap input').first().fill('Seg-Hil-7tr#Kq2m');
  await dlg.getByRole('button', { name: /^Next/ }).click();
  console.log(`GUEST-03 review: ${(await dlg.innerText()).replace(/\s+/g, ' ').slice(0, 700)}`);
  await dlg.getByRole('button', { name: 'Create & apply' }).click();
  await keepChanges(page, 120_000);
  const seg = sh(DUT, "uci show network | sed -n 's/^network\\.\\(seg_[a-z0-9_]*\\)=interface$/\\1/p'");
  expect(seg, 'one segment').toMatch(/^seg_[a-z0-9_]+$/);
  const s = await wifiOf(seg);
  expect(net24(s.gw), 'ranges of their own').not.toBe(net24(g.gw));
  expect(uciGet(DUT, `network.${seg}.device`), 'bridges of their own').not.toBe(uciGet(DUT, 'network.guest.device'));
  const zones = sh(DUT, 'uci show firewall | sed -n "s/.*\\.name=\'\\(.*\\)\'$/\\1/p"').split('\n');
  expect(zones.filter((z) => z === 'guest').length, 'one zone named guest').toBe(1);
  // Each has internet; neither reaches the other's router address or a LAN device.
  for (const [n, me, other] of [
    ['guest', g, s],
    ['segment', s, g]
  ] as const) {
    const r = probeWifi(PEER, 'phy0', me.ssid, me.key, 'psk', true, me.bssid, '', {
      internet: '1.1.1.1',
      dns: me.gw,
      other: other.gw,
      weboth: other.gw,
      lanhost: '192.168.1.132'
    });
    expect(r.joined, `${n} joins\n${r.detail}`).toBe(true);
    expect(net24(r.lease), `${n}: an address of its own range`).toBe(net24(me.gw));
    expect(r.reach, n).toEqual({ internet: true, dns: true, other: false, weboth: false, lanhost: false });
  }
  proof(
    'GUEST-03',
    'Guest Wi-Fi and the segment template Guest work side by side with ranges, zones and bridges of their own'
  );
  proof('GUEST-03', 'a device on one of them does not reach the other');

  await openRoute(page, 'network-segments');
  await main(page)
    .getByRole('button', { name: /^(Delete|Remove)/ })
    .first()
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Delete & Apply/ })
    .click();
  await keepChanges(page, 120_000);
  expect(sh(DUT, 'uci show | grep -c "seg_" || true'), 'nothing of the segment is left').toBe('0');
  const again = await wifiOf('guest');
  const r = probeWifi(PEER, 'phy0', again.ssid, again.key, 'psk', true, again.bssid, '', { internet: '1.1.1.1' });
  expect(r.reach, `the guest network still works\n${r.detail}`).toEqual({ internet: true });
  proof('GUEST-03', 'deleting the segment leaves the guest network working');
});

test("@mutate @gwith GUEST-07 Guests and DNS: a DNS server of the LAN's own, then ad blocking", async ({ page }) => {
  test.setTimeout(1_200_000);
  const AD = 'doubleclick.net';
  // What an owner has with a DNS server at home: the LAN's devices are told to ask it.
  sh(DUT, "uci add_list dhcp.lan.dhcp_option='6,192.168.1.132'; uci commit dhcp; /etc/init.d/dnsmasq restart; sleep 3");
  await signIn(page, DUT);
  const g = await makeGuest(page);
  const c = joinClient(PEER, 0, 'phy0', g.bssid, g.ssid, g.key, net24(g.gw));
  sh(
    PEER,
    'printf \'#!/bin/sh\\n[ "$1" = bound ] && echo "DNS=$dns"\\nexit 0\\n\' > /tmp/hil.dhcp; chmod +x /tmp/hil.dhcp'
  );
  const lease = sh(PEER, `udhcpc -i ${c.dev} -n -q -t 5 -T 3 -s /tmp/hil.dhcp 2>&1; rm -f /tmp/hil.dhcp`, 60_000);
  expect(/DNS=(.*)/.exec(lease)?.[1]?.trim(), `the guest is told to ask the router\n${lease}`).toBe(g.gw);
  const ask = (name: string) => trySh(PEER, `nslookup ${name} ${g.gw} 2>&1; true`, 30_000) ?? '';
  // Without the server's own line: answers are the addresses after "Name:".
  const answers = (name: string) =>
    [
      ...ask(name)
        .split('Name:')
        .slice(1)
        .join('\n')
        .matchAll(/Address[^:]*: (\S+)/g)
    ].map((m) => m[1]!);
  expect(answers('openwrt.org').length, 'names resolve').toBeGreaterThan(0);
  expect(answers(AD).length, `${AD} resolves before blocking`).toBeGreaterThan(0);
  proof('GUEST-07', 'the LAN has a DNS server of its own: guests still get the router and names resolve');

  await openRoute(page, 'protection-adblock');
  const card = main(page).locator('.gcard').filter({ hasText: 'Block ads & trackers' });
  await card.getByRole('button', { name: 'Install adblock ›' }).click();
  await main(page).getByRole('button', { name: 'Install adblock', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed adblock' }).first()).toBeVisible({
    timeout: 300_000
  });
  await openRoute(page, 'protection-adblock');
  const sw = card.getByRole('checkbox', { name: 'Block ads & trackers' });
  await expect(sw).toBeEnabled({ timeout: 60_000 });
  if (!(await sw.isChecked())) await sw.check({ force: true });
  const isBlocked = () => answers(AD).every((a) => a === '0.0.0.0' || a === '::');
  expect(await waitFor(isBlocked, 300_000, 5000), `${AD} is blocked for a guest`).toBe(true);
  expect(answers('openwrt.org').length, 'other names still resolve').toBeGreaterThan(0);
  proof('GUEST-07', 'ad blocking on: a blocked name is blocked for a guest too, other names resolve');
});
