// Beacons > Manage of a Monitored AP: its own Wi-Fi (BCN-16), its WAN (BCN-17, the rest is M2-IP in m-monitored), its
// firewall and VPN (BCN-18). Everything is driven on the Gateway and must land on R2 only.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { apBssidOf } from './lib/dut';
import { diffFlat, uciFlat } from './lib/diff';
import {
  letItExpire,
  main,
  manageBand,
  manageTab,
  needMode,
  openManage,
  putLab,
  rollbackDialog,
  takeLab,
  type Lab
} from './lib/manage';
import { proofAs } from './lib/proofAs';
import { endSessions, refuseWrites } from './lib/refuse';
import { AP, GW, changedConfigs, configSnapshot, runningAps, sh, uciChanges, uciGet, waitFor } from './lib/router';
import { clickIfShown, keepChanges } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';

const NAME = 'FluxHIL-own';
const NAME2 = 'FluxHIL-own-2';
const KEY = 'Hil-Own4Test#92';
const KEY2 = 'Hil-New7Test#53';
const proven = (row: string, what: string) => proofAs(row, what, 'Gateway', 'Monitored AP');
let lab: Lab;

test.beforeEach(() => {
  needMode('monitor');
  lab = takeLab();
});
test.afterEach(() => {
  if (!lab) return;
  test.setTimeout(test.info().timeout + 180_000);
  cleanupProbe(GW);
  putLab(lab);
});

interface Net {
  radio: string;
  encryption: string;
  key: string;
}
/** The networks of R2 with this name, one per band. */
function networks(name: string): Net[] {
  const out = sh(
    AP,
    `for s in $(uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p'); do [ "$(uci -q get wireless.$s.ssid)" = '${name}' ] && echo "$(uci -q get wireless.$s.device) $(uci -q get wireless.$s.encryption) $(uci -q get wireless.$s.key)"; done; true`
  );
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split(' '))
    .map(([radio, encryption, key]) => ({ radio: radio!, encryption: encryption!, key: key ?? '' }))
    .sort((a, b) => a.radio.localeCompare(b.radio));
}
const onAirBands = (name: string) =>
  runningAps(AP)
    .split('\n')
    .filter((l) => l.slice(l.indexOf(' ') + 1) === name)
    .map((l) => l.slice(0, 4))
    .sort();
const bandsAre = (name: string, bands: string[]) =>
  waitFor(() => JSON.stringify(onAirBands(name)) === JSON.stringify(bands), 90_000);
/** All settings of R2's Wi-Fi without the networks this test made. */
const others = () => {
  const own = sh(
    AP,
    `for s in $(uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.ssid='FluxHIL-own.*'$/\\1/p"); do echo $s; done; true`
  ).split('\n');
  return [...uciFlat(AP, ['wireless'])].filter(([k]) => !own.includes(k.split('.')[1]!)).map(([k, v]) => `${k}=${v}`);
};
function joins(name: string, key: string): void {
  const bssid = apBssidOf(AP, name, 'phy0');
  expect(bssid, `${name} on 2.4 GHz`).not.toBe('');
  const got = probeWifi(GW, 'phy0', name, key, 'psk', true, bssid);
  expect(got.joined && got.lease !== '', `a device joins ${name}\n${got.detail}`).toBe(true);
}
async function unified(page: Page): Promise<void> {
  await manageTab(page, 'wi-fi');
  await main(page).getByRole('tab', { name: 'Unified Wi-Fi', exact: true }).click();
  await expect(main(page).locator('#ap-all-ssid')).toBeVisible({ timeout: 30_000 });
}
const says = (page: Page, text: string | RegExp) =>
  expect(page.locator('.toast-msg').filter({ hasText: text }).first()).toBeVisible({ timeout: 20_000 });
/** The entry of one shared network: the smallest block that holds its name and its buttons. */
const entry = (page: Page, name: string): Locator =>
  main(page)
    .locator('div')
    .filter({ hasText: name })
    .filter({ has: page.getByRole('button', { name: 'Edit', exact: true }) })
    .last();

test('@mutate @bcnown BCN-16 Wi-Fi of a Monitored AP: on all bands, on one band, refused values', async ({ page }) => {
  test.setTimeout(1_500_000);
  const before = others();
  const air0 = runningAps(AP).split('\n').sort();
  await openManage(page, 'overview');
  await unified(page);

  await main(page).locator('#ap-all-key').fill('short1!');
  await main(page).locator('#ap-all-ssid').fill(NAME);
  await main(page).getByRole('button', { name: 'Create on all bands' }).click();
  await says(page, /at least 12 characters/);
  await main(page).locator('#ap-all-key').fill(KEY);
  await main(page).locator('#ap-all-ssid').fill('é'.repeat(17));
  await main(page).getByRole('button', { name: 'Create on all bands' }).click();
  await says(page, /1–32 bytes/);
  await expect(rollbackDialog(page)).toHaveCount(0);
  expect(uciChanges(AP), 'nothing staged').toBe('');
  expect(changedConfigs(lab.ap, configSnapshot(AP))).toEqual([]);
  proven('BCN-16', 'a password that is too short and a name over 32 bytes are refused with the reason');

  await main(page).locator('#ap-all-ssid').fill(NAME);
  await main(page).getByRole('button', { name: 'Create on all bands' }).click();
  await keepChanges(page, 150_000);
  expect(networks(NAME)).toEqual([
    { radio: 'radio0', encryption: 'sae-mixed', key: KEY },
    { radio: 'radio1', encryption: 'sae-mixed', key: KEY }
  ]);
  expect(await bandsAre(NAME, ['phy0', 'phy1']), 'on air on both bands').toBe(true);
  joins(NAME, KEY);
  proven('BCN-16', 'Add on all bands writes the network on both radios of the access point and a client joins it');

  await unified(page);
  await entry(page, NAME).getByRole('button', { name: 'Edit', exact: true }).click();
  await main(page).locator('#ap-es-ssid').fill(NAME2);
  await main(page).locator('#ap-es-enc').selectOption('psk2');
  await main(page).locator('#ap-es-key').fill(KEY2);
  await main(page).getByRole('button', { name: 'Save across all bands' }).click();
  await keepChanges(page, 150_000);
  expect(networks(NAME)).toEqual([]);
  expect(networks(NAME2)).toEqual([
    { radio: 'radio0', encryption: 'psk2', key: KEY2 },
    { radio: 'radio1', encryption: 'psk2', key: KEY2 }
  ]);
  expect((await bandsAre(NAME2, ['phy0', 'phy1'])) && onAirBands(NAME).length === 0, 'only the new name').toBe(true);
  const block = sh(AP, 'cat /var/run/hostapd-phy0.conf')
    .split(/^(?=(?:interface|bss)=)/m)
    .find((x) => new RegExp(`^ssid2?="?${NAME2}"?$`, 'm').test(x));
  const suites = /^wpa_key_mgmt=(.*)$/m.exec(block ?? '')?.[1] ?? '';
  expect(suites, 'hostapd runs WPA2 for it').toContain('WPA-PSK');
  expect(suites, 'and no WPA3').not.toContain('SAE');
  joins(NAME2, KEY2);
  proven('BCN-16', 'a new name, security and password are on air after Keep');

  await unified(page);
  await entry(page, NAME2).getByRole('button', { name: 'Remove', exact: true }).click();
  await keepChanges(page, 150_000);
  expect(networks(NAME2)).toEqual([]);
  expect(others(), 'the other networks as before').toEqual(before);
  expect(
    await waitFor(() => JSON.stringify(runningAps(AP).split('\n').sort()) === JSON.stringify(air0), 90_000),
    'the other networks are on air'
  ).toBe(true);
  proven('BCN-16', 'Remove takes only this network away; the others stay on air');

  // One band alone.
  await manageBand(page, '2.4 GHz');
  await main(page).getByRole('button', { name: '+ Add SSID' }).click();
  await main(page).locator('#ap-pb-ssid').fill(NAME);
  await main(page).locator('#ap-pb-key').fill(KEY);
  await main(page).getByRole('button', { name: 'Create SSID' }).click();
  await keepChanges(page, 150_000);
  expect(networks(NAME).map((n) => n.radio)).toEqual(['radio0']);
  expect(await bandsAre(NAME, ['phy0'])).toBe(true);
  await manageBand(page, '2.4 GHz');
  const tabs = main(page).getByRole('tablist', { name: 'Wi-Fi networks (SSIDs)' });
  await tabs.getByRole('tab', { name: NAME, exact: true }).click();
  await expect(main(page).locator('#ap-ssid')).toHaveValue(NAME);
  await main(page).locator('#ap-ssid').fill(NAME2);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  await keepChanges(page, 150_000);
  expect(networks(NAME2).map((n) => [n.radio, n.key])).toEqual([['radio0', KEY]]);
  expect(await bandsAre(NAME2, ['phy0'])).toBe(true);
  joins(NAME2, KEY);
  await manageBand(page, '2.4 GHz');
  await tabs.getByRole('tab', { name: NAME2, exact: true }).click();
  await expect(main(page).locator('#ap-ssid')).toHaveValue(NAME2);
  await main(page).getByRole('button', { name: 'Delete SSID' }).click();
  await keepChanges(page, 150_000);
  expect(others()).toEqual(before);
  expect(networks(NAME2)).toEqual([]);
  proven('BCN-16', 'a network of one band can be added, edited and deleted alone');

  expect(changedConfigs(lab.gw, configSnapshot(GW)), "the Gateway's files").toEqual([]);
  proven('BCN-16', "the Gateway's wireless settings stay byte-identical");
});

test('@mutate @bcnown BCN-16 a network of a Monitored AP that is not kept', async ({ page }) => {
  test.setTimeout(500_000);
  const air0 = runningAps(AP).split('\n').sort();
  await openManage(page, 'overview');
  await unified(page);
  await main(page).locator('#ap-all-ssid').fill(NAME);
  await main(page).locator('#ap-all-key').fill(KEY);
  await main(page).getByRole('button', { name: 'Create on all bands' }).click();
  expect(await waitFor(() => onAirBands(NAME).length > 0, 90_000), 'the new network is on air while it waits').toBe(
    true
  );
  await letItExpire(page, lab.ap);
  expect(
    await waitFor(() => JSON.stringify(runningAps(AP).split('\n').sort()) === JSON.stringify(air0), 120_000),
    'the old networks are on air'
  ).toBe(true);
  proven('BCN-16', 'not kept in time: the old networks are back');
});

test('@mutate @bcnown BCN-17 Reconnect WAN restarts the WAN of the Monitored AP', async ({ page }) => {
  test.setTimeout(300_000);
  await openManage(page, 'lan-wan');
  // "down" switches off autostart, "up" switches it on: seen by asking R2 itself again and again.
  const wans = sh(AP, "ubus list 'network.interface.w*'").split('\n').filter(Boolean);
  expect(wans.length, 'R2 has a WAN interface').toBeGreaterThan(0);
  sh(
    AP,
    `rm -f /tmp/hil-wan.seen; touch /tmp/hil-wan.run; (n=0; while [ -e /tmp/hil-wan.run ] && [ $n -lt 3000 ]; do n=$((n+1)); for i in ${wans.join(' ')}; do ubus call $i status | grep -q '"autostart": false' && echo $i >> /tmp/hil-wan.seen; done; done) >/dev/null 2>&1 &`
  );
  try {
    await main(page).getByRole('button', { name: 'Reconnect WAN' }).click();
    await says(page, 'Reconnected WAN');
    const down = sh(AP, 'sort -u /tmp/hil-wan.seen 2>/dev/null; true').split('\n').filter(Boolean);
    expect(down.length, 'one WAN interface went down').toBe(1);
    expect(sh(AP, `ubus call ${down[0]} status`), 'and was started again').toContain('"autostart": true');
    expect(changedConfigs(lab.ap, configSnapshot(AP)), 'no setting is written').toEqual([]);
    expect(changedConfigs(lab.gw, configSnapshot(GW))).toEqual([]);
    proven('BCN-17', "Reconnect WAN restarts the access point's own WAN interface and says so");
  } finally {
    sh(AP, 'rm -f /tmp/hil-wan.run; sleep 1; rm -f /tmp/hil-wan.seen; true');
  }
});

test('@mutate @bcnown BCN-18 Firewall and VPN of a Monitored AP', async ({ page }) => {
  test.setTimeout(500_000);
  const offload = 'firewall.@defaults[0].flow_offloading';
  const loaded = () => sh(AP, "nft list ruleset | grep -c 'flow add @\\|flowtable'; true") !== '0';
  await openManage(page, 'firewall');
  const box = main(page).getByRole('checkbox', { name: 'Software Flow Offloading' });
  for (const zone of ['lan', 'wan']) {
    const at = sh(AP, `uci show firewall | sed -n "s/^firewall\\.\\(@zone\\[[0-9]*\\]\\)\\.name='${zone}'$/\\1/p"`);
    const row = main(page)
      .locator('table.clients tbody tr')
      .filter({ has: page.locator('b', { hasText: new RegExp(`^${zone}$`) }) });
    await expect(row.locator('td').nth(1), `${zone} incoming`).toHaveText(uciGet(AP, `firewall.${at}.input`));
    await expect(row.locator('td').nth(2), `${zone} outgoing`).toHaveText(uciGet(AP, `firewall.${at}.output`));
    await expect(row.locator('td').nth(3), `${zone} forward`).toHaveText(uciGet(AP, `firewall.${at}.forward`));
  }
  expect(await box.isChecked()).toBe(uciGet(AP, offload) === '1');
  proven('BCN-18', 'the page shows the values of its own firewall page');

  const first = await box.isChecked();
  for (const on of [!first, first]) {
    await box.setChecked(on, { force: true });
    expect(
      await waitFor(() => uciGet(AP, offload) === (on ? '1' : '0') && uciChanges(AP) === '', 60_000),
      `uci ${on}`
    ).toBe(true);
    if (sh(AP, '/etc/init.d/firewall enabled && echo y || echo n') === 'y')
      expect(await waitFor(() => loaded() === on, 60_000), `nftables ${on}`).toBe(true);
    await expect(box).toBeChecked({ checked: on, timeout: 30_000 });
  }
  proven(
    'BCN-18',
    "Software Flow Offloading off and on again is in the access point's firewall settings and in nftables"
  );
  expect(changedConfigs(lab.gw, configSnapshot(GW)), "the Gateway's files").toEqual([]);
  proven('BCN-18', "the Gateway's firewall is unchanged");

  const value = uciGet(AP, offload);
  expect(refuseWrites(AP, 'firewall'), 'sessions on R2 that may no longer write').toBeGreaterThan(0);
  try {
    await box.setChecked(!first, { force: true });
    await expect(page.locator('.toast-error .toast-msg').first(), 'the refusal is shown').toBeVisible({
      timeout: 30_000
    });
    expect(uciGet(AP, offload), 'not written').toBe(value);
    await manageTab(page, 'overview');
    await manageTab(page, 'firewall');
    await expect(box, 'the true value is shown').toBeChecked({ checked: first });
  } finally {
    endSessions(AP);
  }
  proven('BCN-18', 'an error is shown when the access point refuses the change');

  await openManage(page, 'vpn');
  expect(sh(AP, 'command -v wg openvpn; true'), 'R2 has no tunnel program').toBe('');
  await expect(main(page)).toContainText('No WireGuard or OpenVPN tunnels configured on this Monitored AP.');
  // A tunnel of R2's own settings (switched off, nothing is started) must be listed.
  sh(
    AP,
    "uci batch <<'EOF'\nset network.hilwg=interface\nset network.hilwg.proto='wireguard'\nset network.hilwg.disabled='1'\nadd_list network.hilwg.addresses='10.77.9.1/24'\nEOF\nuci commit network"
  );
  await manageTab(page, 'overview');
  await manageTab(page, 'vpn');
  await expect(main(page)).toContainText('WireGuard (hilwg)');
  await expect(main(page)).toContainText('10.77.9.1/24');
  proven('BCN-18', 'the VPN tab shows the tunnels wg reports, or that there is none');
  const d = diffFlat(new Map(), uciFlat(AP, ['network']));
  expect(d.added.some((l) => l.startsWith('network.hilwg.disabled='))).toBe(true);
});
