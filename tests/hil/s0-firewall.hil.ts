// Firewall & Offload with real packets: a device of the LAN (an address on R2) asks servers on this computer, which is in
// front of the Gateway. FW-02 every field | FW-03 bad input | FW-04 rules of LuCI | FW-05 hardware offloading | FW-06 what
// offloading breaks | FW-07 contradicting rules | FW-08 open ports seen from outside | FW-09 order, off, delete.
// FW-01 (rules that lock out) is in x-firewall-lockout.
import { outside } from './lib/laptop';
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, expectColumn, uplinkOf } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { addForward, deleteForward, said, settle } from './lib/forwards';
import {
  addRule,
  deleteRule,
  fillRule,
  liveOrder,
  liveRules,
  openFirewall,
  ruleId,
  ruleRow,
  saveDraft
} from './lib/fwRules';
import { lanServer, stopLanServers, tcpOpen, askOutside } from './lib/outside';
import {
  deviceReaches,
  forgetOutsideRoute,
  outsideServers,
  scanGateway,
  stopOutsideServers
} from './lib/outsideServer';
import { dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { expectRefused } from './lib/refused';
import { changedConfigs, configSnapshot, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { confirmPending, openRoute, signIn } from './lib/ui';
import { createWgServer } from './lib/vpnPage';
import { WG_PKG, wgInstall } from './lib/wgPeer';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
let before: Both | undefined;
let pkgs: PackageState | undefined;
let usage = false;

test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
  pkgs = packageState(DUT);
  usage = trySh(DUT, 'pidof nlbwmon >/dev/null && echo y') === 'y';
});
test.afterEach(() => {
  test.setTimeout(900_000);
  stopOutsideServers();
  forgetOutsideRoute();
  stopLanServers();
  trySh(DUT, 'ip link del hilnohw 2>/dev/null; true');
  if (!before || !pkgs) return; // the start was refused: nothing was changed
  dropPackages(pkgs, [WG_PKG]);
  putBoth(before);
  sh(DUT, `fw4 -q reload; ${usage ? '/etc/init.d/nlbwmon enable; /etc/init.d/nlbwmon start' : 'true'}; true`);
  if (usage)
    expect(
      await0(() => trySh(DUT, 'pidof nlbwmon >/dev/null && echo y') === 'y'),
      'nlbwmon runs again'
    ).toBe(true);
});
/** A short wait without a promise, for the clean-up. */
function await0(ok: () => boolean): boolean {
  for (let i = 0; i < 10; i++) {
    if (ok()) return true;
    sh(DUT, 'sleep 1');
  }
  return false;
}
const asBefore = () => changedConfigs(before![DUT]!, configSnapshot(DUT));
const lanMac = (ip: string) => sh(ip, 'cat /sys/class/net/br-lan/address').toUpperCase();

test('@mutate @fwmore FW-02 A rule with every field blocks exactly that traffic', async ({ page }) => {
  test.setTimeout(900_000);
  const dev = lanServer();
  const other = lanServer();
  await outsideServers([18443, 18444]);
  const reach = () => [
    deviceReaches(dev.ip, 18443, 25_001),
    deviceReaches(other.ip, 18443, 25_002),
    deviceReaches(dev.ip, 18444, 25_003),
    deviceReaches(dev.ip, 18443, 41_004)
  ];
  expect(reach(), 'everything passes before').toEqual([true, true, true, true]);
  await signIn(page, DUT);
  const form = {
    name: 'hil-every',
    from: 'lan',
    to: 'wan',
    proto: 'tcp',
    ports: '18443',
    action: 'DROP',
    mac: lanMac(PEER),
    ip: `${dev.ip}/32`,
    sport: '20000-30000'
  };
  const id = await addRule(page, form);
  const get = (o: string) => uciGet(DUT, `firewall.${id}.${o}`);
  expect(
    ['name', 'src', 'dest', 'proto', 'dest_port', 'target', 'src_ip', 'src_port'].map(get),
    'the settings'
  ).toEqual([form.name, form.from, form.to, form.proto, form.ports, form.action, form.ip, form.sport]);
  expect(get('src_mac').toUpperCase()).toBe(form.mac);
  proof('FW-02', 'every field of the form is in the settings');
  expect(await waitFor(() => liveRules(form.name).length > 0, 30_000)).toBe(true);
  const live = liveRules(form.name).join('\n').toLowerCase();
  for (const part of [dev.ip, form.mac.toLowerCase(), 'tcp dport 18443', 'tcp sport 20000-30000', 'drop'])
    expect(live, 'the live rule').toContain(part);
  proof('FW-02', 'every field is in the live rule');
  const now = reach();
  expect(now[0], 'the traffic of the rule').toBe(false);
  proof('FW-02', 'matching traffic is blocked');
  expect(now[1], 'another source address').toBe(true);
  proof('FW-02', 'another source address gets through');
  expect([now[2], now[3]], 'another port, another source port').toEqual([true, true]);
  proof('FW-02', 'another port gets through');

  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 850 });
    await openRoute(page, 'overview');
    await openFirewall(page);
    const row = width > 600 ? ruleRow(page, form.name) : main(page).locator('.mcard').filter({ hasText: form.name });
    await row.getByRole('button', { name: 'Edit' }).click();
    const text = (n: string) => main(page).getByRole('textbox', { name: n, exact: true });
    await expect(text('Rule name')).toHaveValue(form.name);
    await expect(main(page).getByRole('combobox', { name: 'From zone', exact: true })).toHaveValue('lan');
    await expect(main(page).getByRole('combobox', { name: 'To zone', exact: true })).toHaveValue('wan');
    await expect(main(page).getByRole('combobox', { name: 'Protocol', exact: true })).toHaveValue('tcp');
    await expect(main(page).getByRole('combobox', { name: 'Action', exact: true })).toHaveValue('DROP');
    await expect(main(page)).toContainText(form.ports);
    await expect(text('Source MAC'), `the MAC address at ${width} px`).toHaveValue(new RegExp(form.mac, 'i'));
    await expect(text('Source IP or CIDR')).toHaveValue(form.ip);
    await expect(main(page)).toContainText(form.sport);
    await main(page).getByRole('button', { name: 'Cancel', exact: true }).first().click();
  }
  proof('FW-02', 'Edit shows every field as it was saved, also on a phone');

  // HW-123: a rule without a protocol would let ping through.
  await page.setViewportSize({ width: 1440, height: 850 });
  const ping = () => trySh(PEER, `ping -c 2 -W 2 ${outside().address} >/dev/null && echo y`, 20_000) === 'y';
  deviceReaches(PEER, 18443); // sets the way to this computer through the Gateway
  expect(ping(), 'ping before').toBe(true);
  await addRule(page, { name: 'hil-any', from: 'lan', to: 'wan', proto: 'all', action: 'DROP', ip: PEER });
  expect(await waitFor(() => !ping(), 30_000), 'ping is blocked too').toBe(true);
  expect(deviceReaches(PEER, 18444)).toBe(false);
  proof('FW-02', 'protocol Any blocks everything, ping too');
});

test('@mutate @fwmore FW-03 Bad input for a rule is refused and writes nothing', async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openFirewall(page);
  await main(page)
    .getByRole('button', { name: /Add rule/ })
    .click();
  const good = {
    name: 'hil-bad',
    from: 'lan',
    to: 'wan',
    proto: 'tcp',
    ports: '',
    action: 'DROP',
    mac: '',
    ip: '',
    sport: ''
  };
  const act = async (v: string) => {
    // Open again when the value before was taken by mistake.
    if (!(await main(page).getByRole('textbox', { name: 'Rule name', exact: true }).isVisible()))
      await main(page)
        .getByRole('button', { name: /Add rule/ })
        .click();
    const [k, x] = v.split('=') as [string, string];
    await fillRule(page, { ...good, [k]: x });
    await saveDraft(page);
  };
  await expectRefused(
    page,
    before![DUT]!,
    ['ip=192.168.1.5, 2001:db8::zz', 'ip=192.168.1.999', 'ip=192.168.1.0/40', 'mac=AA:BB:CC'],
    act
  );
  proof('FW-03', 'an address or MAC address that is none is refused with a message');
  await expectRefused(
    page,
    before![DUT]!,
    ['ports=http', 'ports=70000', 'ports=90-80', 'sport=x'],
    act,
    undefined,
    /port/i
  );
  proof('FW-03', 'a port that is no number is refused');
  await expectRefused(page, before![DUT]!, ['name=', 'name=   '], act, undefined, /name/i);
  proof('FW-03', 'an empty name is refused or gets a default');
  expect([asBefore(), uciChanges(DUT)]).toEqual([[], '']);
  expect(sh(DUT, 'fw4 check 2>&1; true')).toContain('passes nftables check');
  proof('FW-03', 'nothing is written, the firewall check passes');
  await main(page).getByRole('button', { name: 'Cancel', exact: true }).first().click();
  // HW-121: fw4 takes both families in one rule, but skips the whole rule when a comma is between them.
  await addRule(page, { ...good, name: 'hil-mixed', ports: '18445', ip: '192.168.1.5, 2001:db8::5' });
  expect(await waitFor(() => liveRules('hil-mixed').length === 2, 30_000), 'one live rule per family').toBe(true);
  expect(liveRules('hil-mixed').join()).toMatch(/192\.168\.1\.5.*2001:db8::5/s);
  proof('FW-03', 'an IPv4 and an IPv6 address with a comma between them: both are in the live rules');
  await addRule(page, { ...good, name: 'hil-twice', ports: '18445' });
  const with1 = configSnapshot(DUT);
  await main(page)
    .getByRole('button', { name: /Add rule/ })
    .click();
  await expectRefused(page, with1, ['name=hil-twice'], act, undefined, /hil-twice|already|name/i);
  proof('FW-03', 'a second rule with the same name is refused or named');
});

/** A rule as LuCI writes it, with options Flux has no field for, and a plain one. */
function luciRules() {
  sh(
    DUT,
    `uci batch <<'X'
set firewall.hil_set=ipset
set firewall.hil_set.name='hilset'
set firewall.hil_set.family='ipv4'
add_list firewall.hil_set.match='src_ip'
add_list firewall.hil_set.entry='203.0.113.9'
set firewall.hil_luci=rule
set firewall.hil_luci.name='hil-luci'
set firewall.hil_luci.src='lan'
set firewall.hil_luci.dest='wan'
set firewall.hil_luci.proto='tcp'
set firewall.hil_luci.dest_port='18446'
set firewall.hil_luci.ipset='hilset'
set firewall.hil_luci.start_time='01:00:00'
set firewall.hil_luci.stop_time='02:00:00'
set firewall.hil_luci.weekdays='Mon Tue'
set firewall.hil_luci.mark='0x5'
set firewall.hil_luci.limit='5/second'
set firewall.hil_luci.limit_burst='9'
set firewall.hil_luci.target='REJECT'
set firewall.hil_plain=rule
set firewall.hil_plain.name='hil-plain'
set firewall.hil_plain.src='lan'
set firewall.hil_plain.dest='wan'
set firewall.hil_plain.proto='tcp'
set firewall.hil_plain.dest_port='18447'
set firewall.hil_plain.target='REJECT'
commit firewall
X
fw4 -q reload`
  );
}

test('@mutate @fwmore FW-04 A rule of LuCI with other options stays complete', async ({ page }) => {
  test.setTimeout(600_000);
  luciRules();
  const luci = () =>
    sh(DUT, 'uci show firewall.hil_luci; uci show firewall.hil_set')
      .split('\n')
      .filter((l) => !l.startsWith('firewall.hil_luci.enabled='))
      .sort();
  const own = luci();
  expect(liveRules('hil-luci').join(), 'the firewall uses the options').toContain('5/second');
  await signIn(page, DUT);
  await openFirewall(page);
  const row = ruleRow(page, 'hil-luci');
  await expect(row).toContainText('18446');
  await expect(row).toContainText('REJECT');
  proof('FW-04', 'a rule with set, time, mark and limit is shown');

  await ruleRow(page, 'hil-plain').getByRole('button', { name: 'Edit' }).click();
  await fillRule(page, { ports: '18448' });
  await saveDraft(page);
  await settle(page);
  expect(uciGet(DUT, 'firewall.hil_plain.dest_port')).toContain('18448');
  expect(luci(), 'after saving the other rule').toEqual(own);
  proof('FW-04', 'saving another rule leaves every option of it');
  await ruleRow(page, 'hil-luci').getByRole('button', { name: 'Disable' }).click();
  await settle(page);
  expect(uciGet(DUT, 'firewall.hil_luci.enabled')).toBe('0');
  expect(liveRules('hil-luci'), 'off').toEqual([]);
  expect(luci(), 'after Disable').toEqual(own);
  await ruleRow(page, 'hil-luci').getByRole('button', { name: 'Enable' }).click();
  await settle(page);
  expect(await waitFor(() => liveRules('hil-luci').length > 0, 30_000), 'on again').toBe(true);
  expect(luci(), 'after Enable').toEqual(own);
  proof('FW-04', 'disable and enable leave its other options');
  // The row's own name and columns must not count as the word.
  expect((await ruleRow(page, 'hil-luci').innerText()).replace(/\s+/g, ' '), 'the other options by name').toMatch(
    /More conditions[^:]*: .*ipset.*start_time.*limit/
  );
  proof('FW-04', 'it is marked as having more options');
});

const hardening = (page: Page) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Performance & Hardening' }) });
const flip = (page: Page, name: string, on: boolean) =>
  hardening(page).getByRole('checkbox', { name, exact: true }).setChecked(on, { force: true });
const flowtable = () => sh(DUT, 'nft list flowtables 2>/dev/null; true');

test('@mutate @fwmore FW-05 Hardware offloading, and an uplink that cannot do it', async ({ page }) => {
  test.setTimeout(600_000);
  sh(
    DUT,
    "uci set firewall.@defaults[0].flow_offloading='0'; uci set firewall.@defaults[0].flow_offloading_hw='0'; uci commit firewall; fw4 -q reload"
  );
  await signIn(page, DUT);
  await openFirewall(page);
  await flip(page, 'Software Flow Offloading', true);
  await flip(page, 'Hardware Flow Offloading', true);
  await hardening(page).getByRole('button', { name: 'Apply' }).click();
  expect(
    await waitFor(
      () => uciGet(DUT, 'firewall.@defaults[0].flow_offloading_hw') === '1' && uciChanges(DUT) === '',
      120_000
    )
  ).toBe(true);
  // Flux keeps the change after its own checks; before that the page still counts it as unsaved.
  await expect(page.locator('.toast').filter({ hasText: 'performance & hardening updated' })).toBeVisible({ timeout: 150_000 });
  expect(await waitFor(() => /flowtable ft/.test(flowtable()), 60_000), 'a flow table').toBe(true);
  const hardware = /flags offload/.test(flowtable());
  console.log(`FW-05 with the uplink ${uplinkOf(DUT).iface}: ${hardware ? 'hardware' : 'software only'}`);
  if (hardware) {
    proof('FW-05', 'on: the flow table has the hardware flag');
    // Cable to cable only: a Wi-Fi uplink passes the chip of the switch by. The device, not the interface name (wwan).
    const wired =
      trySh(DUT, "d=$(ip route show default | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p' | head -1); [ -e /sys/class/net/$d/phy80211 ] || echo y") === 'y';
    if (wired) {
      await outsideServers([18449]);
      expect(deviceReaches(PEER, 18449)).toBe(true);
      trySh(PEER, 'curl -s -m 15 -o /dev/null https://speed.cloudflare.com/__down?bytes=50000000; true', 30_000);
      expect(sh(DUT, 'grep -c HW_OFFLOAD /proc/net/nf_conntrack; true'), 'flows in the hardware').not.toBe('0');
      proof('FW-05', 'the flows are marked as offloaded by the hardware');
    }
  }
  // This router's nft takes the hardware flag for every device (even lo and wg0, 2026-12-31), so fw4 never falls back
  // here. The rules fw4 would load on a router without support: its own ones without the flag.
  sh(DUT, "fw4 -q print | sed 's/flags offload;//' | nft -f -");
  expect(await waitFor(() => /flowtable ft/.test(flowtable()) && !/flags offload/.test(flowtable()), 60_000), 'software only now').toBe(true);
  await page.reload();
  await openFirewall(page);
  await expect(hardening(page)).toBeVisible();
  const box = hardening(page).getByRole('checkbox', { name: 'Hardware Flow Offloading', exact: true });
  if ((await box.count()) > 0 && !(await box.isDisabled()))
    await expect(hardening(page), 'the page says that the hardware is not used').toContainText(
      /(hardware|router|uplink|connection).{0,60}(not support|cannot|not used|unavailable|software only)/i,
      { timeout: 20_000 }
    );
  proof('FW-05', 'a router without support has no switch or says so');
});

test('@mutate @fwmore FW-06 What offloading breaks is named before Apply', async ({ page }) => {
  test.setTimeout(1_200_000);
  await wgInstall(DUT, true);
  sh(
    DUT,
    "uci set firewall.@defaults[0].flow_offloading='0'; uci set firewall.@defaults[0].flow_offloading_hw='0'; uci commit firewall; fw4 -q reload; [ ! -x /etc/init.d/nlbwmon ] || { /etc/init.d/nlbwmon stop; /etc/init.d/nlbwmon disable; }; true"
  );
  expect(sh(DUT, 'uci -q show sqm | grep -c "enabled=\'1\'"; true'), 'SQM is off').toBe('0');
  await signIn(page, DUT);
  /** What the page says about it after the switch is on, before Apply (Apply is asked too: a window may come). */
  const warning = async (hardware = false): Promise<string> => {
    await openRoute(page, 'overview');
    await openFirewall(page);
    const calm = await hardening(page).innerText();
    await flip(page, 'Software Flow Offloading', true);
    // The conntrack counters and a tunnel suffer from the hardware only.
    if (hardware) await flip(page, 'Hardware Flow Offloading', true);
    await page.waitForTimeout(2000);
    let text = `${(await hardening(page).innerText()).replace(calm, '')} ${await said(page)}`;
    if (!text.match(/SQM|limit|usage|VPN/i)) {
      await hardening(page).getByRole('button', { name: 'Apply' }).click();
      await expect
        .poll(async () => (await said(page)) !== '' || uciGet(DUT, 'firewall.@defaults[0].flow_offloading') === '1', {
          timeout: 60_000
        })
        .toBe(true);
      text = uciGet(DUT, 'firewall.@defaults[0].flow_offloading') === '1' ? '' : await said(page);
    }
    // Flux keeps it by itself after its checks: a reload before that would leave the change waiting.
    if (uciGet(DUT, 'firewall.@defaults[0].flow_offloading') === '1')
      await expect(page.locator('.toast').filter({ hasText: 'performance & hardening updated' })).toBeVisible({ timeout: 150_000 });
    const cancel = page.getByRole('dialog').getByRole('button', { name: /^Cancel/ });
    if (await cancel.isVisible()) await cancel.click();
    await expect.poll(() => uciChanges(DUT), { timeout: 60_000 }).toBe('');
    sh(DUT, "uci set firewall.@defaults[0].flow_offloading='0'; uci set firewall.@defaults[0].flow_offloading_hw='0'; uci commit firewall; fw4 -q reload");
    await page.reload(); // drops the switch without the question about unsaved changes
    return text;
  };
  const missing: string[] = [];
  for (const hardware of [false, true]) {
    const none = await warning(hardware);
    if (none.match(/SQM|limit|usage|VPN/i)) missing.push(`a warning without a reason: ${none}`);
  }
  const cases: [string, RegExp, () => unknown, () => unknown][] = [
    [
      'with SQM on: the conflict is named before Apply',
      /SQM|Smart Queue/i,
      () =>
        sh(
          DUT,
          's=$(uci show sqm | sed -n \'s/^sqm\\.\\([^.=]*\\)=queue$/\\1/p\' | head -1); [ -n "$s" ] && uci set sqm.$s.enabled=1 && uci commit sqm'
        ),
      () =>
        sh(
          DUT,
          "s=$(uci show sqm | sed -n 's/^sqm\\.\\([^.=]*\\)=queue$/\\1/p' | head -1); uci set sqm.$s.enabled=0; uci commit sqm"
        )
    ],
    [
      'with a device limit on: named before Apply',
      /limit/i,
      () =>
        sh(
          DUT,
          "uci batch <<'X'\nset flux.bw_024849060001=bw_limit\nset flux.bw_024849060001.mac='02:48:49:06:00:01'\nset flux.bw_024849060001.name='hil-limited'\nset flux.bw_024849060001.up_mbps='5'\nset flux.bw_024849060001.enabled='1'\ncommit flux\nX"
        ),
      () => sh(DUT, 'uci delete flux.bw_024849060001; uci commit flux')
    ],
    [
      'with Usage History on: named before Apply',
      /usage/i,
      () => sh(DUT, '/etc/init.d/nlbwmon enable; /etc/init.d/nlbwmon start; sleep 2; pidof nlbwmon'),
      () => sh(DUT, '/etc/init.d/nlbwmon stop; /etc/init.d/nlbwmon disable; true')
    ],
    ['with a VPN on: named before Apply', /VPN|WireGuard/i, () => createWgServer(page), () => undefined]
  ];
  for (const [what, word, on, off] of cases) {
    await on();
    const text = await warning(/Usage|VPN/.test(what));
    console.log(`FW-06 ${what}: "${text.slice(0, 200)}"`);
    if (word.test(text)) proof('FW-06', what);
    else missing.push(what);
    off();
  }
  expect(missing, 'conflicts the page does not name').toEqual([]);
  proof('FW-06', 'without any of them: no warning');
});

test('@mutate @fwmore FW-07 Two rules that contradict: the first counts, and the page says so', async ({ page }) => {
  test.setTimeout(600_000);
  await outsideServers([18450]);
  await signIn(page, DUT);
  const same = { from: 'lan', to: 'wan', proto: 'tcp', ports: '18450', ip: PEER };
  await addRule(page, { ...same, name: 'hil-block', action: 'REJECT' });
  await addRule(page, { ...same, name: 'hil-allow', action: 'ACCEPT' });
  expect(await waitFor(() => liveOrder().length === 2, 30_000)).toBe(true);
  const onPage = (await main(page).locator('tbody tr td:first-child b').allInnerTexts()).filter((t) =>
    t.startsWith('hil-')
  );
  expect(onPage).toEqual(['hil-block', 'hil-allow']);
  expect(liveOrder(), 'the live rules').toEqual(onPage);
  proof('FW-07', 'the live rules have the same order as the page');
  expect(deviceReaches(PEER, 18450), 'the first one refuses').toBe(false);
  await ruleRow(page, 'hil-allow').getByTitle('Move up').click();
  await settle(page);
  expect(await waitFor(() => liveOrder().join() === 'hil-allow,hil-block', 30_000)).toBe(true);
  expect(deviceReaches(PEER, 18450), 'the first one allows').toBe(true);
  proof('FW-07', 'two rules that contradict: the first in the list counts');
  const row = `${await ruleRow(page, 'hil-block').innerText()} ${(await main(page).locator('.notice').allInnerTexts()).join(' ')}`;
  expect(row.replace(/\s+/g, ' '), 'a word at the second rule').toMatch(
    /no effect|never (used|counts|applies)|decided by|already|comes? before/i
  );
  proof('FW-07', 'the page shows that the second one has no effect');
});

test('@mutate @fwmore FW-08 Every TCP port of the Gateway asked from outside', async ({ page }) => {
  test.setTimeout(3_600_000);
  const srv = lanServer();
  const first = scanGateway();
  expect(first.closed, 'the router answers the scan').toBeGreaterThan(65_000);
  expect(first.open, 'open without any forward').toEqual([]);
  proof('FW-08', 'every port that answers from outside over IPv4 is one that was opened');
  expect([22, 53, 80, 443].filter(tcpOpen), 'the router itself').toEqual([]);
  proof('FW-08', 'the ports of the router pages and SSH do not answer');
  const six = scanGateway(true);
  // A link address gets no refusal from the firewall: silence, while the port let through for the scan answers.
  expect(six.closed + six.silentCount, 'over IPv6 too').toBeGreaterThan(65_000);
  expect(six.open).toEqual([]);
  proof('FW-08', 'the same over IPv6');

  await signIn(page, DUT);
  /** Everything the map says about traffic from the internet to the LAN and to the router. */
  const incoming = async () => {
    await openRoute(page, 'access-map');
    await expect(main(page).locator('.am-grid')).toBeVisible({ timeout: 60_000 });
    await main(page).getByRole('tab', { name: 'lan', exact: true }).click();
    const side = main(page).locator('.am-cols .panel').nth(1);
    return (await side.locator('.pr-exc li').allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim()).sort();
  };
  const first1 = await incoming();
  expect(first1.join('\n'), 'no TCP port on the map').not.toMatch(/\btcp\b/);
  await addForward(page, { name: 'hil-scan', ip: srv.ip, port: '18451', inside: '18451', proto: 'tcp' });
  expect(await waitFor(() => askOutside(18451) === srv.mark, 30_000)).toBe(true);
  expect(scanGateway().open).toEqual([18451]);
  const more = (await incoming()).filter((t) => !first1.includes(t));
  expect(more.length, `new on the map: ${more.join(' | ')}`).toBe(1);
  expect(more[0]).toMatch(/Allows.*tcp 18451.*hil-scan/);
  proof('FW-08', 'the Access Map shows the same open ports');
  await deleteForward(page, 'hil-scan');
  expect(await waitFor(() => !tcpOpen(18451), 30_000)).toBe(true);
  expect(scanGateway().open, 'after Delete').toEqual([]);
  proof('FW-08', 'a new forward appears in the scan and goes with it');
});

test('@mutate @fwmore FW-09 Move, disable and delete one of two contradicting rules', async ({ page }) => {
  test.setTimeout(900_000);
  await outsideServers([18452]);
  await signIn(page, DUT);
  const same = { from: 'lan', to: 'wan', proto: 'tcp', ports: '18452', ip: PEER };
  await addRule(page, { ...same, name: 'hil-allow', action: 'ACCEPT' });
  await addRule(page, { ...same, name: 'hil-block', action: 'DROP' });
  const inFile = () =>
    sh(DUT, 'uci show firewall | sed -n "s/^firewall\\.[^.]*\\.name=\'\\(hil-[a-z]*\\)\'$/\\1/p"').split('\n').join();
  const order = (want: string) => waitFor(() => inFile() === want && liveOrder().join() === want, 30_000);
  const reaches = () => deviceReaches(PEER, 18452);
  expect(await order('hil-allow,hil-block')).toBe(true);
  expect(reaches(), 'the allowing rule is first').toBe(true);
  const two = configSnapshot(DUT);

  await ruleRow(page, 'hil-block').getByTitle('Move up').click();
  await settle(page);
  expect(await order('hil-block,hil-allow'), 'both orders').toBe(true);
  proof('FW-09', 'Move up changes the order in the settings and the live rules');
  expect(reaches(), 'the blocking rule is first').toBe(false);
  proof('FW-09', 'the other rule counts from then on');
  await ruleRow(page, 'hil-block').getByTitle('Move down').click();
  await settle(page);
  expect(await order('hil-allow,hil-block')).toBe(true);
  expect(reaches()).toBe(true);
  expect(changedConfigs(two, configSnapshot(DUT)), 'as before the moves').toEqual([]);
  proof('FW-09', 'Move down puts it back');

  await ruleRow(page, 'hil-allow').getByRole('button', { name: 'Disable' }).click();
  await settle(page);
  expect(await waitFor(() => liveOrder().join() === 'hil-block', 30_000)).toBe(true);
  expect(ruleId('hil-allow'), 'still in the settings').not.toBe('');
  expect(reaches(), 'only the blocking rule is live').toBe(false);
  proof('FW-09', 'Disable takes it out of the live rules only');
  await main(page).getByRole('button', { name: 'Delete rule hil-block', exact: true }).first().click();
  await expect(page.getByRole('dialog')).toContainText('hil-block');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect(ruleId('hil-block'), 'Cancel keeps it').not.toBe('');
  await deleteRule(page, 'hil-block');
  expect(ruleId('hil-allow'), 'the other one').not.toBe('');
  expect(reaches(), 'nothing blocks any more').toBe(true);
  proof('FW-09', 'Delete asks and leaves the other rule');
  await deleteRule(page, 'hil-allow');
  expect(await confirmPending(page)).toBe(false);
  expect(asBefore()).toEqual([]);
  proof('FW-09', 'settings as before');
});
