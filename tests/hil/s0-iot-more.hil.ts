// IoT network: real TCP between the LAN and an IoT device in both directions (IOT-01), searching for devices across
// networks (IOT-02) and what old 2.4 GHz devices need (IOT-04). Gateway column; R2 is the IoT device, the laptop the
// LAN device. The laptop has no route to the IoT range (its own default route is its Wi-Fi), so R1 lends it an address
// that is translated to the IoT device; whether the connection may pass is still up to R1's firewall policy.
import { execFileSync } from 'node:child_process';
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, expectColumn } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { dropClients, joinClient, type Client } from './lib/guests';
import { proof } from './lib/proof';
import { sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'the IoT device is R2: Gateway rows');
const main = (page: Page) => page.locator('.main');
const LAPTOP = '192.168.1.132';
const ALIAS = '192.168.1.250';
let before: Both;

const undo = () => {
  trySh(DUT, `nft delete table ip hil; ip addr del ${ALIAS}/32 dev br-lan`);
  trySh(
    PEER,
    `h=$(nft -a list chain inet fw4 input 2>/dev/null | sed -n 's/.*comment "hil" # handle \\([0-9]*\\)$/\\1/p'); [ -z "$h" ] || nft delete rule inet fw4 input handle $h; while ip rule del prio 177 2>/dev/null; do :; done; ip route flush table 177 2>/dev/null; true`
  );
  dropClients(PEER);
};
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  expect(uciGet(DUT, 'network.iot'), 'no IoT network yet').toBe('');
  expect(sh(DUT, `ping -c1 -W1 ${ALIAS} >/dev/null && echo used || echo free`), `${ALIAS}`).toBe('free');
  before = takeBoth();
});
test.afterAll(() => {
  undo();
  putBoth(before);
});

/** HTTP status a program on the laptop gets, '000' when nothing answers. */
const fromLaptop = (url: string) => {
  try {
    return execFileSync(
      'curl',
      ['-sk', '-m', '6', '--interface', LAPTOP, '-o', '/dev/null', '-w', '%{http_code}', url],
      {
        encoding: 'utf8'
      }
    );
  } catch {
    return '000';
  }
};

test('@mutate @iotmore IOT-01 IOT-02 IOT-04 The LAN opens the IoT device, never the other way round; joins as plain WPA2', async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openRoute(page, 'iot-wi-fi');
  await main(page).getByRole('button', { name: 'Create IoT Wi-Fi' }).click();
  await keepChanges(page, 120_000);
  const secs = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='iot'$/\\1/p"`).split('\n');
  const sec = secs.find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0')!;
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  const key = uciGet(DUT, `wireless.${sec}.key`);
  const gw = uciGet(DUT, 'network.iot.ipaddr');
  const net = gw.split('.').slice(0, 3).join('.');
  const bss = () =>
    sh(DUT, `iw dev | awk '/Interface/{i=$2} /addr/{a=$2} /ssid ${ssid}$/{if (i ~ /^phy0/) print a}'`).split('\n')[0]!;
  expect(await waitFor(() => bss() !== '', 90_000), 'on 2.4 GHz').toBe(true);

  // Old devices know neither WPA3, nor 802.11r, nor protected management frames.
  expect([uciGet(DUT, `wireless.${sec}.encryption`), uciGet(DUT, `wireless.${sec}.ieee80211r`)]).toEqual(['psk2', '0']);
  const blocks = sh(DUT, 'cat /var/run/hostapd-phy0.conf').split(/^(?=(?:interface|bss)=)/m);
  const conf = blocks.find((b) => b.includes(`bssid=${bss()}`)) ?? '';
  expect(
    /^wpa_key_mgmt=(.*)$/m.exec(conf)?.[1]?.trim(),
    `what hostapd really offers\n${conf.replace(/passphrase=.*/g, '')}`
  ).toBe('WPA-PSK');
  proof('IOT-04', 'plain WPA2 without 802.11r is what is really on the air');

  const c: Client = joinClient(PEER, 0, 'phy0', bss(), ssid, key, net);
  const ip = `${net}.240`;
  sh(
    PEER,
    `ip rule add from ${ip} lookup 177 prio 177; ip route add default via ${gw} dev ${c.dev} onlink table 177; nft insert rule inet fw4 input iifname "${c.dev}" accept comment '"hil"'; true`
  );
  const fromR1 = trySh(DUT, `wget --no-check-certificate -q -T 5 -O /dev/null http://${ip}/ && echo ok`);
  expect(fromR1, 'control: the IoT device has a page that answers').toBe('ok');
  sh(
    DUT,
    `ip addr add ${ALIAS}/32 dev br-lan; nft add table ip hil; nft 'add chain ip hil pre { type nat hook prerouting priority -110; }'; nft add rule ip hil pre iifname br-lan ip daddr ${ALIAS} tcp dport 80 dnat to ${ip}:80`
  );
  expect(fromLaptop(`http://${ALIAS}/`), 'the LAN opens the page of the IoT device').toMatch(/^[23]\d\d$/);
  proof('IOT-01', 'the LAN opens a connection to an IoT device and gets its answer');

  const lan = (cmd: string) => trySh(PEER, `${cmd} >/dev/null 2>&1 && echo reached || echo blocked`, 30_000);
  expect(trySh(DUT, `ping -c1 -W2 ${LAPTOP} >/dev/null && echo ok`), 'control: the laptop answers pings').toBe('ok');
  const back = {
    ping: lan(`ping -c 3 -W 2 -I ${ip} ${LAPTOP}`),
    'admin page': lan(`curl -sk -m 6 --interface ${ip} -o /dev/null http://192.168.1.1/`),
    internet: lan(`ping -c 3 -W 2 -I ${ip} 1.1.1.1`)
  };
  console.log(`IOT-01 from the IoT device: ${JSON.stringify(back)}`);
  expect(back.ping, 'the IoT device does not reach the LAN').toBe('blocked');
  expect(back['admin page'], 'nor the admin page').toBe('blocked');
  expect(back.internet, 'control: the same way out works for the internet').toBe('reached');
  proof('IOT-01', 'the IoT device reaches neither the LAN nor the admin page');
  const text = (await main(page).innerText()).replace(/\s+/g, ' ');
  expect.soft(text, 'the page says that searching apps do not find devices here').toMatch(/cast|AirPlay|printer/i);
  proof('IOT-02', 'the page explains that casting and printer search do not cross networks');
});
