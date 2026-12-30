// Main Wi-Fi > 2.4 GHz extra networks on the Gateway (R1), each verified in UCI, in the running hostapd,
// over the air (R2 listens) and with a real client (R2's 2.4 GHz radio as STA, pinned to the new BSSID):
// W4 + Add SSID → new wifi-iface + its own BSS, a client joins; Delete SSID → section, BSS and beacon gone.
// W5 Hide SSID on that extra network → hostapd ignore_broadcast_ssid, the beacon carries no name, a client
//    that knows the name still joins. The main networks are never touched.
// W9 Channel Scanner (read-only) → lists the networks the router's own iwinfo scan really sees.
// Every row restores what it changed; the afterAll removes the extra network over ssh if a row failed.
// HIL_COLUMN=monitored re-runs W4/W5/W4-DEL on R2 (tests/hil/lib/dut.ts): R2 gets the extra network,
// R1 listens on R2's 2.4 GHz frequency and is the client pinned to R2's BSSID; the afterAll also puts
// R2's wireless back byte-exact. On an Adopted AP, Add/Delete SSID do not exist (W-LOCK-ADP): those rows
// skip there. W9 (read-only) runs on both AP columns. Unset = the Gateway, exactly as before.
import { execFileSync } from 'node:child_process';
import { test, expect, type Page } from '@playwright/test';
import { changedConfigs, configSnapshot, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openBand, openRoute, keepChanges, clickIfShown } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';

test.describe.configure({ mode: 'serial' });
test.beforeAll(expectColumn);
const SSID_ROW = 'SSID settings are Managed by Gateway on an Adopted AP: W-LOCK-ADP';

const KEY = 'qv7Rk2mW#z9pLx4';
const NAME = 'FluxHIL-W4';
const main = (page: Page) => page.locator('.main');
/** The wifi-iface section carrying `ssid` on R1, or ''. */
const sectionOf = (ssid: string) =>
  sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.ssid='${ssid}'$/\\1/p"`).trim();
/** The live interface hostapd runs for `ssid` on phy0 (e.g. phy0-ap1), or ''. */
function ifaceOf(ssid: string): string {
  const out =
    trySh(
      DUT,
      `for i in $(iw dev | sed -n 's/^\\s*Interface \\(phy0-ap[0-9]*\\)$/\\1/p'); do iw dev $i info | grep -q "ssid ${ssid}$" && echo $i; done; true`
    ) ?? '';
  return out.trim().split('\n')[0] ?? '';
}
const bssidOf = (ifname: string) => sh(DUT, `cat /sys/class/net/${ifname}/address`).trim();
/** MHz the router under test runs `ifname` on (the Gateway rows listen on 2412, as before). */
const freqOf = (ifname: string) =>
  ON_AP
    ? (trySh(DUT, `iw dev ${ifname} info | sed -n 's/.*channel [0-9]* (\\([0-9]*\\) MHz.*/\\1/p'`) ?? '').trim() ||
      '2412'
    : '2412';
/**
 * The SSID the laptop's own Wi-Fi hears from a BSS (null: not heard / no Wi-Fi here). An independent listener:
 * after a client of PEER joined a hidden BSS, PEER's kernel keeps reporting that BSS's SSID as empty even once it
 * broadcasts again (seen on R1, scan flush does not clear it), while the laptop hears the name.
 */
function laptopHeard(bssid: string): string | null {
  try {
    const out = execFileSync('nmcli', ['-t', '-f', 'BSSID,SSID', 'dev', 'wifi', 'list', '--rescan', 'yes'], {
      encoding: 'utf8',
      timeout: 30_000
    });
    const line = out
      .split('\n')
      .find((l) => l.replace(/\\:/g, ':').toLowerCase().startsWith(`${bssid.toLowerCase()}:`));
    return line ? line.replace(/\\:/g, ':').slice(bssid.length + 1) : null;
  } catch {
    return null;
  }
}
const hasLaptopWifi = (() => {
  try {
    return /:wifi$/m.test(execFileSync('nmcli', ['-t', '-f', 'DEVICE,TYPE', 'dev'], { encoding: 'utf8' }));
  } catch {
    return false;
  }
})();

/** What the other router hears on the 2.4 GHz frequency from `bssid`: the SSID text ('' = hidden) or null = not heard. */
function heard(bssid: string, freq = '2412'): string | null {
  // flush: a hidden join leaves a cached BSS entry on the listener (its old empty SSID).
  const out = sh(
    PEER,
    `iw dev phy0-ap0 scan flush freq ${freq} ap-force 2>/dev/null | sed -n '/^BSS ${bssid}/,/^BSS /p'`
  );
  if (!out.trim()) return null;
  return (out.match(/^\s*SSID: ?(.*)$/m)?.[1] ?? '').trim();
}

let wl0 = '';
/** The router's own main 2.4 GHz network and whether it was on air at the start (checked again after each row). */
let main24 = '';
let main24On = true;
/** Every wireless setting except those of the test network, whatever the router's own networks are called. */
const otherWifi = () => {
  const sec = sectionOf(NAME);
  return sh(DUT, 'uci show wireless')
    .split('\n')
    .filter((l) => !sec || !new RegExp(`^wireless\\.${sec}[.=]`).test(l))
    .join('\n');
};
test.beforeAll(() => {
  main24 = trySh(DUT, "iw dev phy0-ap0 info | sed -n 's/^[[:space:]]*ssid //p'")?.trim() ?? '';
  if (!ON_AP) return;
  expect(uciChanges(DUT), 'start clean').toBe('');
  wl0 = sh(DUT, 'uci export wireless');
  main24 = uciGet(DUT, 'wireless.default_radio0.ssid');
  main24On = trySh(DUT, 'iw dev phy0-ap0 info >/dev/null 2>&1 && echo y') === 'y';
});
test.afterAll(() => {
  cleanupProbe(PEER);
  if (COLUMN === 'adopted') return; // nothing ran that writes
  const sec = sectionOf(NAME);
  if (sec) {
    console.log(`W4 afterAll: removing leftover ${sec} (${NAME}) over ssh`);
    sh(DUT, `uci delete wireless.${sec}; uci commit wireless; wifi reload`, 120_000);
  }
  if (!ON_AP) return;
  if (sh(DUT, 'uci export wireless') !== wl0) {
    console.log('W4 afterAll: restoring R2 wireless byte-exact');
    sh(DUT, `uci import wireless <<'EOF'\n${wl0}\nEOF\nuci commit wireless; wifi reload; true`, 120_000);
  }
  expect(sh(DUT, 'uci export wireless'), 'R2 wireless byte-exact').toBe(wl0);
  expect(uciChanges(DUT), 'nothing staged on R2').toBe('');
});
/** The main 2.4 GHz network still on air (when it was at the start). */
const mainStillOnAir = async () => {
  if (!main24On) return;
  expect(
    await waitFor(() => heard(bssidOf('phy0-ap0'), freqOf('phy0-ap0')) === main24, 60_000, 10_000),
    `${main24} still on air`
  ).toBe(true);
};

async function keep(page: Page) {
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
}

async function selectNetwork(page: Page, ssid: string) {
  await openBand(page, '2.4 GHz');
  await main(page).getByRole('tab', { name: ssid, exact: true }).click();
}

test(`@mutate @w ${rowId('W4')} Add SSID on 2.4 GHz: new wifi-iface + its own BSS on air, a client joins with a lease; main networks untouched`, async ({
  page
}) => {
  test.skip(COLUMN === 'adopted', SSID_ROW);
  test.setTimeout(600_000);
  expect(sectionOf(NAME), 'starts without the test network').toBe('');
  const mainBefore = otherWifi();
  const apBefore = sh(PEER, 'uci export wireless');
  await signIn(page, DUT);
  await openBand(page, '2.4 GHz');
  await main(page).getByRole('button', { name: '+ Add SSID' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Network name (SSID)').fill(NAME);
  await dlg.getByLabel('Password', { exact: true }).fill(KEY);
  const enc = await dlg.getByLabel('Security').inputValue();
  await dlg.getByRole('button', { name: 'Create SSID' }).click();
  await keep(page);

  const sec = sectionOf(NAME);
  expect(sec, 'UCI wifi-iface').not.toBe('');
  const opt = (o: string) => trySh(DUT, `uci -q get wireless.${sec}.${o}`)?.trim() ?? '';
  expect([opt('device'), opt('mode'), opt('network'), opt('encryption'), opt('key'), opt('disabled')]).toEqual([
    'radio0',
    'ap',
    'lan',
    enc,
    KEY,
    ''
  ]); // HW-55b: on = no disabled option
  console.log(`W4 ${sec}: encryption=${enc} ieee80211r=${opt('ieee80211r') || '-'} isolate=${opt('isolate')}`);
  expect(
    await waitFor(() => /^ssid2?="?FluxHIL-W4"?$/m.test(sh(DUT, 'cat /var/run/hostapd-phy0.conf')), 60_000),
    'hostapd runs a BSS for it'
  ).toBe(true);
  expect(await waitFor(() => ifaceOf(NAME) !== '', 60_000), 'its own interface').toBe(true);
  const ifname = ifaceOf(NAME);
  const bssid = bssidOf(ifname);
  const freq = freqOf(ifname);
  expect(await waitFor(() => heard(bssid, freq) === NAME, 90_000, 10_000), `${PEER} hears ${NAME} from ${bssid}`).toBe(
    true
  );
  proof(rowId('W4'), 'a new network has its own section and its own BSSID on the air');
  const join = probeWifi(PEER, 'phy0', NAME, KEY, 'psk', true, bssid);
  console.log('W4 join:', JSON.stringify(join).slice(0, 220));
  expect(join.joined, 'a client joins the new network').toBe(true);
  expect(join.leaseServer, 'lease from the Gateway (bridged to lan)').toBe('192.168.1.1');
  proof(rowId('W4'), 'a client joins and gets an address from the Gateway');
  expect(otherWifi(), 'main networks untouched').toBe(mainBefore);
  await mainStillOnAir();
  // An extra network is the router's own: the other router's Wi-Fi does not change.
  expect(sh(PEER, 'uci export wireless'), `${PEER} wireless unchanged`).toBe(apBefore);
  proof(rowId('W4'), 'the main networks and the other router are not changed');
});

test(`@mutate @w ${rowId('W5')} Hide SSID on the extra network: hostapd hides it, the beacon has no name, a client that knows the name joins; then shown again`, async ({
  page
}) => {
  test.skip(COLUMN === 'adopted', SSID_ROW);
  test.setTimeout(600_000);
  const sec = sectionOf(NAME);
  test.skip(!sec, 'needs W4');
  const bssid = bssidOf(ifaceOf(NAME));
  const freq = freqOf(ifaceOf(NAME));
  await signIn(page, DUT);
  await selectNetwork(page, NAME);
  const hide = main(page).getByRole('checkbox', { name: 'Hide SSID' });
  await expect(hide).not.toBeChecked();
  await hide.locator('xpath=..').click(); // the switch (label.toggle) a user clicks
  await expect(hide).toBeChecked();
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  await keep(page);
  expect(sh(DUT, `uci get wireless.${sec}.hidden`).trim()).toBe('1');
  const conf = () => sh(DUT, `sed -n '/ssid2\\{0,1\\}="\\{0,1\\}${NAME}/,/^bss=/p' /var/run/hostapd-phy0.conf`);
  expect(
    await waitFor(() => /^ignore_broadcast_ssid=1$/m.test(conf()), 60_000),
    'hostapd ignore_broadcast_ssid=1'
  ).toBe(true);
  expect(await waitFor(() => heard(bssid, freq) === '', 90_000, 10_000), 'the beacon carries no name').toBe(true);
  proof(rowId('W5'), 'the beacon carries no name');
  const join = probeWifi(PEER, 'phy0', NAME, KEY, 'psk', false, bssid);
  console.log('W5 hidden join:', JSON.stringify(join).slice(0, 200));
  expect(join.joined, 'a client that knows the name still joins (directed probe)').toBe(true);
  proof(rowId('W5'), 'a client that knows the name joins');
  // Shown again.
  await page.reload();
  await selectNetwork(page, NAME);
  const hide2 = main(page).getByRole('checkbox', { name: 'Hide SSID' });
  await expect(hide2).toBeChecked();
  await hide2.locator('xpath=..').click();
  await expect(hide2).not.toBeChecked();
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  await keep(page);
  expect(trySh(DUT, `uci -q get wireless.${sec}.hidden`)?.trim() ?? '0').toBe('0');
  let last = '';
  const again = await waitFor(
    () => {
      const ifc = ifaceOf(NAME) || 'phy0-ap1';
      const h = hasLaptopWifi ? laptopHeard(bssidOf(ifc)) : heard(bssidOf(ifc), freq);
      last = `${ifc} ${bssidOf(ifc)} heard by ${hasLaptopWifi ? 'the laptop' : PEER}=${JSON.stringify(h)}`;
      return h === NAME;
    },
    90_000,
    10_000
  );
  console.log(
    `W5 shown again: ${last}\nuci: ${trySh(DUT, `uci show wireless.${sec}`)?.replace(/\n/g, ' | ')}\nhostapd conf: ${trySh(DUT, "grep -n '^bss=\\|^ssid2\\|ignore_broadcast' /var/run/hostapd-phy0.conf")?.replace(/\n/g, ' | ')}\nR2 beacon: ${trySh(DUT, `iw dev ${ifaceOf(NAME) || 'phy0-ap1'} info | grep -i ssid`)}\nuci changes: ${trySh(DUT, 'uci changes wireless')}; staged: ${trySh(DUT, 'cat /var/run/rpcd/uci-*/wireless 2>/dev/null')}`
  );
  expect(again, 'name broadcast again').toBe(true);
  proof(rowId('W5'), 'shown again: the name is back on the air');
});

test(`@mutate @w ${rowId('W4-DEL')} Delete SSID: section, BSS and beacon gone; main networks keep running`, async ({
  page
}) => {
  test.skip(COLUMN === 'adopted', SSID_ROW);
  test.setTimeout(600_000);
  const sec = sectionOf(NAME);
  test.skip(!sec, 'needs W4');
  const bssid = bssidOf(ifaceOf(NAME));
  const freq = freqOf(ifaceOf(NAME));
  await signIn(page, DUT);
  await selectNetwork(page, NAME);
  await main(page).getByRole('button', { name: 'Delete SSID' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete SSID' }).click();
  await keep(page);
  expect(sectionOf(NAME), 'UCI section removed').toBe('');
  expect(
    await waitFor(() => !sh(DUT, 'cat /var/run/hostapd-phy0.conf').includes(NAME), 60_000),
    'hostapd BSS removed'
  ).toBe(true);
  expect(await waitFor(() => heard(bssid, freq) === null, 120_000, 10_000), 'beacon gone').toBe(true);
  if (ON_AP) proof(rowId('W4-DEL'), 'section, BSSID and beacon are gone');
  await mainStillOnAir();
  expect(sh(DUT, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok || echo down').trim(), 'uplink still up').toBe(
    'ok'
  );
  if (ON_AP) proof(rowId('W4-DEL'), 'the main network stays on the air and the internet works');
});

test(`@w ${rowId('W9')} Channel Scanner lists what the router really hears (iwinfo scan), writes nothing`, async ({
  page
}) => {
  test.setTimeout(300_000);
  const before = configSnapshot(DUT);
  await signIn(page, DUT);
  await openRoute(page, 'channel-scanner');
  const table = main(page).locator('table').last();
  const peer24 = sh(PEER, "iw dev phy0-ap0 info | sed -n 's/^[[:space:]]*ssid //p'").trim();
  expect(peer24, 'the other router broadcasts on 2.4 GHz').not.toBe('');
  await expect(table).toContainText(peer24, { timeout: 90_000 });
  // First cell of each row (the SSID): works for the desktop table and the stacked mobile rows alike.
  const ui = [
    'header',
    ...(await table
      .locator('tbody tr')
      .evaluateAll((rows) => rows.map((r) => r.querySelector('td')?.textContent?.trim() ?? '')))
  ].filter(Boolean);
  // The router's own scan on the same radio (iwinfo is what the screen calls).
  const cli = sh(
    DUT,
    'iwinfo phy0-ap0 scan 2>/dev/null | sed -n \'s/^\\s*ESSID: "\\(.*\\)"$/\\1/p\' | sort -u',
    120_000
  )
    .split('\n')
    .filter(Boolean);
  const common = cli.filter((n) => ui.includes(n));
  console.log(
    `W9 UI 2.4 GHz rows=${ui.length - 1} | iwinfo=${cli.length} | in both=${common.length}: ${common.slice(0, 8).join(', ')}`
  );
  expect(common.length, 'most networks the router hears are listed').toBeGreaterThanOrEqual(Math.min(3, cli.length));
  expect(cli.length, 'the router hears networks').toBeGreaterThan(0);
  proof(rowId('W9'), 'the networks that the router hears are listed');
  // The other router's 2.4 GHz network: R2 on the Gateway column, R1 on an AP column.
  expect(ui, 'the other router on 2.4 GHz is listed').toContain(peer24);
  proof(rowId('W9'), 'the other router is listed');
  expect(uciChanges(DUT), 'read-only').toBe('');
  expect(changedConfigs(before, configSnapshot(DUT)), 'nothing written').toEqual([]);
  proof(rowId('W9'), 'opening the page writes nothing');
});
