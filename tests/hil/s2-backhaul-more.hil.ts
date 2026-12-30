// Wireless Backhaul between the Gateway R1 and its Adopted AP R2, beyond the setup itself (BH1 in s2-backhaul): cable out
// and in (BHL-01, 02), no 5 GHz (BHL-05), changes of the Main Wi-Fi (BHL-06), what is refused while there is no cable
// (BHL-07, MESH-08), who may use the hidden network (BHL-09) and the automatic channel (SCAN-02).
import { createSocket } from 'node:dgram';
import { test, expect, type Page } from '@playwright/test';
import {
  ALWAYS_BUSY,
  airChannel,
  autoState,
  endAuto,
  nextNight,
  patchedScript,
  pauseCron,
  runAutoAt,
  setAutoMode,
  settleApply
} from './lib/autoChannelScript';
import { ON_AP, apBssidOf } from './lib/dut';
import { uplinkSection } from './lib/extend';
import { onLan, outside, run } from './lib/laptop';
import { apName, main, needMode, takeLab, type Lab } from './lib/manage';
import { proofBoth } from './lib/proof';
import { AP, GW, configSnapshot, changedConfigs, reachable, sh, trySh, uciGet, waitFor } from './lib/router';
import { station } from './lib/station';
import { clickIfShown, keepChanges, openBand, openRoute } from './lib/ui';
import {
  backOnCable,
  cableCarrier,
  endLink,
  linkDevice,
  linkNow,
  linkStatus,
  linkedWithoutCable,
  openLinks,
  panel,
  pullCable,
  row,
  withLink
} from './lib/wirelessLink';
import { probeWifi, cleanupProbe } from './lib/wifiClient';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let lab: Lab | undefined;
const pause = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const online = (ip: string) => trySh(ip, 'ping -c1 -W2 1.1.1.1 >/dev/null && echo ok') === 'ok';
const HIDDEN = ['flux_bh_ap', 'flux_bh_ap2'];

test.beforeAll(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterAll(async () => {
  test.setTimeout(600_000);
  if (lab) await endLink(lab);
});

/** What both routers got of `n` broadcasts of this computer. */
async function broadcasts(n: number): Promise<Record<string, number>> {
  const got = (ip: string) => Number(/packets (\d+)/.exec(sh(ip, 'nft list counter inet hil_bcast n'))?.[1] ?? NaN);
  for (const ip of [GW, AP])
    sh(
      ip,
      `nft delete table inet hil_bcast 2>/dev/null; nft add table inet hil_bcast && nft add counter inet hil_bcast n && nft add chain inet hil_bcast in '{ type filter hook prerouting priority -300; }' && nft add rule inet hil_bcast in udp dport 18999 counter name n`
    );
  const from = onLan().address;
  const s = createSocket('udp4');
  try {
    await new Promise<void>((r) => s.bind(0, from, r));
    s.setBroadcast(true);
    for (let i = 0; i < n; i++) {
      s.send(`hil ${i}`, 18999, from.replace(/\.\d+$/, '.255'));
      await pause(0.05);
    }
    await pause(6); // a loop would go on counting
    return { [GW]: got(GW), [AP]: got(AP) };
  } finally {
    s.close();
    for (const ip of [GW, AP]) trySh(ip, 'nft delete table inet hil_bcast');
  }
}
const loss = () => sh(GW, `ping -c 15 -q ${AP} | grep -o '[0-9]*% packet loss'`);
/** Ports of R2 that lead to the Gateway (cable and links) and forward. */
const forwarding = () =>
  sh(
    AP,
    `for p in $(ls /sys/class/net/br-lan/brif); do [ "$(cat /sys/class/net/$p/carrier 2>/dev/null)" = 1 ] || continue; [ ! -e /sys/class/net/$p/phy80211 ] || iw dev $p info | grep -q 'type managed' || continue; [ "$(cat /sys/class/net/br-lan/brif/$p/state)" = 3 ] && echo $p; done; true`
  )
    .split('\n')
    .filter(Boolean);
/** The port behind which router `ip` has learned this address. */
const learnedOn = (ip: string, mac: string) => {
  const no = sh(ip, `brctl showmacs br-lan | awk '$2 == "${mac}" && $3 == "no" { print $1 }'`)
    .split('\n')
    .filter(Boolean);
  return no.join(',');
};
const lanMac = (ip: string) => sh(ip, 'cat /sys/class/net/br-lan/address');

test('@mutate @bhmore BHL-01 the cable is pulled and put back', async ({ page }) => {
  test.setTimeout(1_200_000);
  await withLink(page, lab!);
  const ssid = uciGet(AP, 'wireless.default_radio0.ssid');
  const took = await pullCable(420);
  console.log(`BHL-01 reachable over Wi-Fi after ${took.toFixed(0)} s`);
  expect(took).toBeLessThanOrEqual(60);
  proofBoth('BHL-01', 'cable pulled: the access point answers again within 60 s');

  const sta = linkDevice(AP, 'flux_bh_sta');
  const child = sh(GW, `ls -d /sys/class/net/${linkDevice(GW, 'flux_bh_ap')}.sta* | sed 's|.*/||'`).split('\n');
  expect(child, 'one router on the link').toHaveLength(1);
  for (const [ip, dev] of [
    [AP, sta],
    [GW, child[0]!]
  ] as const) {
    expect(sh(ip, `iw dev ${dev} info`), `${dev}: 4-address mode`).toMatch(/4addr: on/);
    expect(sh(ip, 'ls /sys/class/net/br-lan/brif').split('\n'), `${dev} is in the LAN bridge`).toContain(dev);
  }
  proofBoth('BHL-01', 'the link runs in 4-address mode and is part of the LAN bridge');

  const client = await station({
    on: GW,
    ssid,
    key: uciGet(AP, 'wireless.default_radio0.key'),
    bssid: apBssidOf(AP, ssid),
    leaseFrom: GW,
    gateway: GW,
    behind: true
  });
  try {
    const rx = () => Number(sh(AP, `cat /sys/class/net/${sta}/statistics/tx_bytes`));
    const before = rx();
    expect(client.online(), `the client ${client.ip} is online`).toBe(true);
    client.sh('ping -c 20 -s 1000 -W 2 -I $L 1.1.1.1 >/dev/null 2>&1; true');
    expect(rx() - before, 'its packets went over the link').toBeGreaterThan(20_000);
    expect(cableCarrier()).toBe('0');
    proofBoth('BHL-01', 'a client of the access point is online over the link');
  } finally {
    await client.leave();
  }

  await backOnCable();
  expect(await waitFor(() => linkNow()?.cable === true, 120_000), 'the cable carries the traffic again').toBe(true);
  await pause(10);
  expect(loss()).toBe('0% packet loss');
  expect(await broadcasts(50), 'every broadcast arrives once').toEqual({ [GW]: 50, [AP]: 50 });
  proofBoth('BHL-01', 'cable back: it carries the traffic again, no packet lost, no loop');
});

test('@mutate @bhmore BHL-02 cable and link together, in and out three times', async ({ page }) => {
  test.setTimeout(1_500_000);
  await withLink(page, lab!);
  await pause(15);
  const cable = sh(
    AP,
    'ls /sys/class/net/br-lan/brif | grep \'^lan\' | while read p; do [ "$(cat /sys/class/net/$p/carrier)" = 1 ] && echo $p; done; true'
  );
  expect(cable, 'one cable in the access point').toMatch(/^lan\d$/);
  const sta = linkDevice(AP, 'flux_bh_sta');
  expect(sh(AP, `cat /sys/class/net/${sta}/carrier`), 'the link is up as well').toBe('1');
  for (let i = 0; i < 10; i++) {
    expect(forwarding(), 'only the cable forwards').toEqual([cable]);
    await pause(3);
  }
  proofBoth('BHL-02', 'cable and link together: only one path forwards');
  expect(await broadcasts(100)).toEqual({ [GW]: 100, [AP]: 100 });
  proofBoth('BHL-02', 'broadcasts do not multiply');
  const seen = { [GW]: new Set<string>(), [AP]: new Set<string>() };
  for (let i = 0; i < 20; i++) {
    sh(GW, `ping -c1 -W1 ${AP} >/dev/null; true`);
    seen[GW]!.add(learnedOn(GW, lanMac(AP)));
    seen[AP]!.add(learnedOn(AP, lanMac(GW)));
    await pause(1);
  }
  for (const ip of [GW, AP]) expect([...seen[ip]!].join(' | '), `one port at ${ip}, always the same`).toMatch(/^\d+$/);
  proofBoth('BHL-02', 'each router is learned on one port only');
  for (let i = 1; i <= 3; i++) {
    console.log(`BHL-02 out ${i}: back after ${(await pullCable(150)).toFixed(0)} s`);
    await pause(10);
    expect(loss(), `round ${i}, cable out`).toBe('0% packet loss');
    await backOnCable();
    expect(await waitFor(() => linkNow()?.cable === true, 120_000), `round ${i}: on the cable again`).toBe(true);
    await pause(10);
    expect(loss(), `round ${i}, cable in`).toBe('0% packet loss');
  }
  proofBoth('BHL-02', 'cable in and out three times: reachable each time');
});

test('@mutate @bhmore BHL-07 Remove and Turn off while there is no cable', async ({ page }) => {
  test.setTimeout(900_000);
  await withLink(page, lab!);
  const before = [GW, AP].map((ip) => configSnapshot(ip));
  try {
    await pullCable(300);
    await openLinks(page);
    await expect(row(page)).toContainText('5 GHz link to', { timeout: 60_000 });
    await row(page).getByRole('button', { name: 'Remove' }).click();
    await expect(page.locator('.toast-msg').filter({ hasText: 'connected over Wi-Fi only' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    proofBoth('BHL-07', 'Remove is refused while the access point has no cable, the reason is shown');
    await expect(panel(page).getByRole('button', { name: 'Turn off' })).toHaveCount(0);
    proofBoth('BHL-07', 'Turn off is not offered while an access point uses the link');
    await pause(20);
    expect(await linkedWithoutCable(5000), 'still linked').toBe(true);
    expect(linkStatus(GW).children).toBe(1);
    [GW, AP].forEach((ip, i) =>
      expect(changedConfigs(before[i]!, configSnapshot(ip)), `settings of ${ip}`).toEqual([])
    );
    proofBoth('BHL-07', 'nothing changes and the link stays up');
  } finally {
    await backOnCable();
  }
});

test('@mutate @bhmore MESH-08 Leave Mesh on the Gateway names the access point without a cable', async ({ page }) => {
  test.setTimeout(900_000);
  await withLink(page, lab!);
  try {
    await pullCable(300);
    await openLinks(page);
    await main(page).locator('.mx-leave').click();
    const before = [GW, AP].map((ip) => configSnapshot(ip));
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Leave the mesh?');
    const text = (await dlg.innerText()).replace(/\s+/g, ' ');
    console.log(`MESH-08 ${text}`);
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await expect(dlg).toHaveCount(0);
    await page.waitForTimeout(15_000);
    for (const [n, ip] of [GW, AP].entries())
      expect(changedConfigs(before[n]!, configSnapshot(ip)), `Cancel: ${ip} as before`).toEqual([]);
    expect([uciGet(GW, 'flux.mesh.role'), uciGet(AP, 'flux.mesh.role')]).toEqual(['controller', 'agent']);
    expect(await linkedWithoutCable(60_000), 'the link still stands').toBe(true);
    proofBoth('MESH-08', 'Cancel changes nothing');
    // Naming it as one of the "still online" ones is not the warning: that it has no cable is.
    const warning = text
      .split(/(?<=[.!?]) /)
      .filter((s) => /no (network )?cable|without (a |its )?cable|over Wi-Fi only/i.test(s));
    expect(warning.join(' '), 'the access point without a cable is named').toContain(apName());
    proofBoth('MESH-08', 'the warning names the access point that has no cable');
    expect(text).toMatch(/cut off|no longer be reach|lose its connection|unreachable/i);
    proofBoth('MESH-08', 'it says that this access point will be cut off');
  } finally {
    await backOnCable();
  }
});

test('@mutate @bhmore SCAN-02 the automatic channel leaves the radio of a wireless link alone', async ({ page }) => {
  test.setTimeout(1_200_000);
  await withLink(page, lab!);
  const snap = configSnapshot(AP);
  try {
    pauseCron(AP);
    setAutoMode(AP, 'auto');
    settleApply(AP);
    const eager = patchedScript(AP, 'eager', ALWAYS_BUSY);
    const [set, air] = [uciGet(AP, 'wireless.radio1.channel'), airChannel(AP, 'phy1-ap0')];
    const three = nextNight(AP, '03:00');
    for (const m of [-60, -45, -30, -15, 0, 15]) runAutoAt(AP, three + m * 60, eager);
    const r = autoState(AP)['radio1']!;
    expect(r.fixed).toBe('backhaul');
    expect([r.better, r.moved], 'no plan, no move').toEqual([undefined, undefined]);
    expect([uciGet(AP, 'wireless.radio1.channel'), airChannel(AP, 'phy1-ap0')]).toEqual([set, air]);
    await openRoute(page, 'channel-scanner');
    await expect(
      main(page).locator('.ac-router').nth(1).locator('.ac-radio').filter({ hasText: '5 GHz' }).locator('.ac-verdict')
    ).toHaveText('Stays: this radio links your routers over Wi-Fi', { timeout: 60_000 });
    proofBoth('SCAN-02', 'an access point that uses the wireless backhaul keeps that radio, the reason is shown');
  } finally {
    sh(
      AP,
      snap['flux']!.includes("config autochan 'autochan'")
        ? `uci set flux.autochan.mode='${/config autochan 'autochan'[^]*?option mode '(\w+)'/.exec(snap['flux']!)?.[1] ?? 'suggest'}'; uci commit flux`
        : 'uci -q delete flux.autochan; uci commit flux'
    );
    endAuto(AP);
  }
});

test('@mutate @bhmore BHL-09 the backhaul network is hidden and needs its own key', async ({ page }) => {
  test.setTimeout(900_000);
  await withLink(page, lab!);
  const name = uciGet(GW, 'wireless.flux_bh_ap.ssid');
  const key = uciGet(GW, 'wireless.flux_bh_ap.key');
  const bss = [GW, AP].flatMap((ip) =>
    HIDDEN.map((s) => sh(ip, `cat /sys/class/net/${linkDevice(ip, s)}/address`).toLowerCase())
  );
  expect(new Set(bss).size, 'two hidden networks at each router').toBe(4);
  const seen = new Map<string, string>();
  for (let i = 0; i < 8 && !bss.every((b) => seen.has(b)); i++) {
    // -t -e no: "AA:BB:CC:DD:EE:FF:name"
    const list = run(
      'nmcli',
      ['-t', '-e', 'no', '-f', 'BSSID,SSID', 'dev', 'wifi', 'list', 'ifname', outside().name, '--rescan', 'yes'],
      40_000
    );
    for (const l of list.split('\n')) seen.set(l.slice(0, 17).toLowerCase(), l.slice(18));
    expect([...seen.values()], 'no scan shows the name').not.toContain(name);
    await pause(5);
  }
  for (const b of bss) expect(seen.get(b), `this computer hears ${b}, without a name`).toBe('');
  proofBoth('BHL-09', 'the network is hidden: scans show no name');

  expect(/^[0-9a-f]{32,}$/.test(key), 'at least 32 random hex digits (128 bits)').toBe(true);
  const others = [GW, AP].flatMap((ip) =>
    sh(ip, `uci show wireless | grep '\\.key=' | grep -v flux_bh_ | cut -d= -f2-`).split('\n')
  );
  expect(others.length, 'Wi-Fi passwords to compare with').toBeGreaterThan(1);
  expect(others.includes(`'${key}'`), 'not a Wi-Fi password').toBe(false);
  proofBoth('BHL-09', 'the key is not the Wi-Fi password and has at least 128 bits');

  const wifi = uciGet(GW, 'wireless.default_radio0.key');
  for (const [at, from] of [
    [GW, AP],
    [AP, GW]
  ] as const) {
    const b = sh(at, `cat /sys/class/net/${linkDevice(at, 'flux_bh_ap2')}/address`);
    try {
      expect(probeWifi(from, 'phy0', name, key, 'sae', false, b).joined, `control: its own key joins ${at}`).toBe(true);
      expect(probeWifi(from, 'phy0', name, wifi, 'sae', false, b).joined, 'the Wi-Fi password').toBe(false);
      expect(probeWifi(from, 'phy0', name, wifi, 'psk', false, b).joined, 'the Wi-Fi password, WPA2').toBe(false);
      expect(probeWifi(from, 'phy0', name, null, 'psk', false, b).joined, 'without a password').toBe(false);
    } finally {
      cleanupProbe(from);
    }
  }
  proofBoth('BHL-09', 'the Wi-Fi password and an open join are refused');

  for (const tab of ['Unified Wi-Fi', '2.4 GHz', '5 GHz']) {
    await openBand(page, tab);
    await page.waitForTimeout(1500);
    const html = await main(page).evaluate(
      (m) => m.innerHTML + [...m.querySelectorAll('input')].map((i) => i.value).join(' ')
    );
    expect(html.includes(uciGet(GW, 'wireless.default_radio0.ssid').slice(0, 3)), `${tab}: the page is filled`).toBe(
      true
    );
    expect(html.includes(name) || html.includes('flux-bh') || html.includes('flux_bh'), `${tab} lists it`).toBe(false);
  }
  proofBoth('BHL-09', 'Main Wi-Fi does not list the backhaul network');
});

const asLuci = (cmd: string) =>
  sh(
    GW,
    `${cmd} && uci commit wireless && ubus call service event '{"type":"config.change","data":{"package":"wireless"}}'`
  );

test('@mutate @bhmore BHL-05 no 5 GHz parent: 2.4 GHz, and back by itself', async ({ page }) => {
  test.setTimeout(2_400_000);
  await withLink(page, lab!);
  try {
    await pullCable(1500);
    // Too far away for 5 GHz: the 5 GHz network of the only parent is gone, 2.4 GHz is still there.
    asLuci('uci set wireless.flux_bh_ap.disabled=1');
    expect(await linkedWithoutCable(420_000, '24'), 'linked over 2.4 GHz').toBe(true);
    expect(linkNow()!.log.map((l) => l.what)).toContain('try24');
    proofBoth('BHL-05', 'no 5 GHz parent: linked over 2.4 GHz');
    expect(await waitFor(() => online(AP), 60_000), 'online over 2.4 GHz').toBe(true);
    await openLinks(page);
    await expect(row(page)).toContainText('2.4 GHz link to', { timeout: 60_000 });
    proofBoth('BHL-05', 'online over 2.4 GHz and shown in the page');
    asLuci('uci -q delete wireless.flux_bh_ap.disabled');
    expect(await linkedWithoutCable(720_000, '5'), 'back on 5 GHz').toBe(true);
    expect(linkNow()!.log.map((l) => l.what)).toContain('back5');
    await openLinks(page);
    await expect(row(page)).toContainText('5 GHz link to', { timeout: 60_000 });
    proofBoth('BHL-05', '5 GHz is there again: back to 5 GHz by itself');
  } finally {
    await endLink(lab!);
  }
});

async function saveMain5(page: Page, change: () => Promise<void>): Promise<void> {
  await openBand(page, '5 GHz');
  const adv = main(page).locator('details', { hasText: 'Advanced radio & access settings' }).first();
  if (!(await adv.evaluate((d) => (d as HTMLDetailsElement).open))) await adv.locator('summary').click();
  await change();
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  await keepChanges(page, 180_000);
}
const linkSettings = (ip: string) =>
  sh(ip, `uci show wireless | grep -E "^wireless\\.flux_bh_[a-z0-9]+\\.(ssid|key)=" | sort`);

test('@mutate @bhmore BHL-06 changes of the Main Wi-Fi while the access point has no cable', async ({ page }) => {
  test.setTimeout(3_000_000);
  await withLink(page, lab!);
  const keys = [GW, AP].map(linkSettings);
  const back = async (what: string) => {
    await pause(15); // the radios restart now, not later
    expect(await linkedWithoutCable(420_000), `${what}: linked again, without the cable`).toBe(true);
    expect(await waitFor(() => reachable(AP), 60_000), `${what}: the access point answers`).toBe(true);
    // The Gateway copies its Main Wi-Fi to the access point, whose own radios then restart too.
    await pause(40);
    expect(await linkedWithoutCable(420_000), `${what}: linked after the copy as well`).toBe(true);
  };
  try {
    await pullCable(2400);
    const fresh = `Hil-Main-7${Date.now().toString(36)}`;
    await saveMain5(page, () => main(page).getByLabel('Password', { exact: true }).first().fill(fresh));
    expect(uciGet(GW, 'wireless.default_radio1.key') === fresh, 'the new password is saved').toBe(true);
    await back('new password');
    expect([GW, AP].map(linkSettings).join() === keys.join(), 'name and key of the link as before').toBe(true);
    proofBoth('BHL-06', 'new password of the Main Wi-Fi: the backhaul network and key stay');

    // The 5 GHz radio follows its Wi-Fi uplink: without that it uses the channel that is set.
    asLuci(`uci set wireless.${uplinkSection(GW)}.disabled=1`);
    expect(await waitFor(() => !/phy1-sta0/.test(sh(GW, 'iw dev')), 60_000), 'no Wi-Fi uplink').toBe(true);
    await pause(30);
    await saveMain5(page, async () => {
      const chan = main(page)
        .getByRole('combobox', { name: /^Channel/ })
        .first();
      const opts = (await chan.locator('option').allTextContents()).map((t) => t.trim());
      await chan.selectOption({ label: opts.find((t) => /^36 /.test(t))! });
    });
    expect(await waitFor(() => airChannel(GW, 'phy1-ap0') === 36, 120_000), 'the Gateway is on channel 36').toBe(true);
    await back('new channel');
    if (linkNow()!.link!.band === '24') expect(await linkedWithoutCable(420_000, '5'), 'on 5 GHz again').toBe(true);
    expect(sh(AP, `iw dev ${linkDevice(AP, 'flux_bh_sta')} link`), 'linked on the new channel').toMatch(/freq: 5180/);
    proofBoth('BHL-06', 'new channel on 5 GHz: the access point returns by itself');

    const country = uciGet(GW, 'wireless.radio1.country') === 'US' ? 'IN' : 'US';
    await saveMain5(page, () =>
      main(page)
        .getByRole('combobox', { name: /^Country/ })
        .first()
        .selectOption(country)
        .then(() => {})
    );
    expect(uciGet(GW, 'wireless.radio1.country')).toBe(country);
    await back('new country');
    proofBoth('BHL-06', 'new country: the access point returns by itself');
    expect(cableCarrier(), 'the cable was out the whole time').toBe('0');
    proofBoth('BHL-06', 'it returns without its cable');
  } finally {
    await endLink(lab!);
  }
});
