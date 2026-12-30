// S0 writes, Guest Wi-Fi: one-click guest network on a standalone Gateway. Rollback (not confirmed)
// must restore every config byte-for-byte; confirmed, a real client joins and gets a guest-subnet lease.
// HIL_COLUMN=monitored re-runs these rows on R2 (tests/hil/lib/dut.ts; R1 is the probe client, pinned to
// R2's guest BSSID). R2 is a Wired AP with its WAN off: the rows assert what Flux writes there, what R2
// really runs for it (hostapd, dnsmasq, fw4) and that a guest never reaches R2 or the LAN; whether the
// guest gets internet is logged (product question). The Adopted column skips: Guest Wi-Fi is Managed by
// Gateway there (nav.ts). Unset HIL_COLUMN = the Gateway, exactly as before.
import { test, expect } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, configSnapshot, changedConfigs, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openRoute, keepChanges, confirmPending } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn, apBssidOf, apServiceState } from './lib/dut';

test.skip(COLUMN === 'adopted', 'Guest Wi-Fi is Managed by Gateway on an Adopted AP (nav.ts GATEWAY_ONLY_PAGES)');
test.describe.configure({ mode: 'serial' });
test.beforeAll(expectColumn);
test.afterAll(() => cleanupProbe(PEER)); // R2 on the Gateway column, R1 on the AP columns

const CFGS = ['network', 'dhcp', 'firewall', 'wireless'];
const hasGuest = () => uciGet(DUT, 'network.guest.proto') !== '';

// AP columns only: R2's configs and fw4 state at the start, put back if a row died half-way.
let ap0: Record<string, string> = {};
let apFw0 = false;
test.beforeAll(() => {
  if (!ON_AP) return;
  ap0 = configSnapshot(DUT);
  apFw0 = apServiceState(DUT).fw4;
  console.log(`${rowId('W7')}: R2 services at the start ${JSON.stringify(apServiceState(DUT))}`);
});
test.afterAll(() => {
  if (!ON_AP) return;
  const diff = changedConfigs(ap0, configSnapshot(DUT)).filter((c) => CFGS.includes(c));
  if (diff.length) {
    console.log(`W7 afterAll: restoring ${diff.join(', ')} on R2`);
    for (const c of diff) sh(DUT, `uci import ${c} <<'EOF'\n${ap0[c]}\nEOF\nuci commit ${c}; true`);
    sh(DUT, '/etc/init.d/network reload; wifi reload; /etc/init.d/dnsmasq reload; true', 120_000);
  }
  // A firewall reload from the guest apply loads fw4 even where it was stopped: put the runtime back.
  if (!apFw0 && apServiceState(DUT).fw4) {
    console.log('W7 afterAll: fw4 was not loaded on R2 at the start; fw4 flush');
    trySh(DUT, 'fw4 -q flush; true');
  }
  expect(uciChanges(DUT), 'nothing staged on R2').toBe('');
});

test(`@mutate @s0w ${rowId('W7-RB')} Guest create, NOT confirmed: rpcd rolls back every config byte-exact; UI says so`, async ({
  page
}) => {
  test.setTimeout(420_000);
  expect(hasGuest(), 'precondition: no guest network').toBe(false);
  expect(uciChanges(DUT)).toBe('');
  const before = configSnapshot(DUT);
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await page.getByRole('button', { name: 'Create guest network' }).click();
  await expect.poll(() => confirmPending(page), { timeout: 60_000 }).toBe(true);
  expect(hasGuest(), 'applied while the countdown runs').toBe(true);
  proof(rowId('W7-RB'), 'applied while the countdown runs');
  if (ON_AP) expect(uciGet(DUT, 'network.lan.ipaddr').split('/')[0], 'the management address is untouched').toBe(DUT);
  // Do not press Keep. rpcd's own timer must restore the old configs (Flux's countdown may revert sooner).
  expect(await waitFor(() => !hasGuest(), 240_000, 5000), 'rolled back').toBe(true);
  await page.waitForTimeout(5000);
  expect(changedConfigs(before, configSnapshot(DUT)), 'configs byte-identical after rollback').toEqual([]);
  proof(rowId('W7-RB'), 'not kept: every setting is as before');
  expect(uciChanges(DUT)).toBe('');
  expect(sh(DUT, `iw dev | grep -c 'ssid OpenWrt-Guest' || true`)).toBe('0');
  await expect(page.locator('.main')).toContainText(/No guest network yet/, { timeout: 30_000 });
  proof(rowId('W7-RB'), 'the page shows no guest network again');
});

test(`@mutate @s0w ${rowId('W7')} Guest create + Keep: configs, nft guest input, client joins and gets a guest lease`, async ({
  page
}) => {
  test.setTimeout(420_000);
  expect(hasGuest()).toBe(false);
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await page.getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  await page.waitForTimeout(150_000 - 120_000); // past rpcd's 120 s timer: a kept change must stay
  expect(hasGuest(), 'kept after the rollback window').toBe(true);
  expect(uciChanges(DUT)).toBe('');

  const gwIp = uciGet(DUT, 'network.guest.ipaddr');
  const guestIfaces = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='guest'$/\\1/p"`)
    .split('\n')
    .filter(Boolean);
  const ifc = guestIfaces.find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0')!;
  expect(ifc, 'a guest SSID on the 2.4 GHz radio').toBeTruthy();
  const ssid = uciGet(DUT, `wireless.${ifc}.ssid`);
  const key = uciGet(DUT, `wireless.${ifc}.key`);
  expect(uciGet(DUT, `wireless.${ifc}.isolate`), 'client isolation on').toBe('1');
  expect(uciGet(DUT, 'firewall.guest.input')).toBe('REJECT');
  expect(uciGet(DUT, 'firewall.guest.forward')).toBe('REJECT');
  proof(rowId('W7'), 'kept: still there after the countdown, nothing left staged');
  if (!ON_AP) {
    // fw4 really built the guest input chain: DHCP/DNS accepted, the rest rejected.
    const chain = sh(GW, 'nft list chain inet fw4 input_guest');
    // Everything it lets in is a question for an address (67, 68) or a name (53), and both are let in.
    const lets = chain.split('\n').filter((l) => /\baccept\b/.test(l) && !/ct status dnat/.test(l));
    const ports = lets.map((l) => /dport (\{[^}]*\}|[\d-]+)/.exec(l)?.[1]?.match(/\d+/g) ?? [l.trim()]);
    expect(
      ports.flat().filter((p) => !['53', '67', '68'].includes(p)),
      'nothing else is let in'
    ).toEqual([]);
    expect(ports.flat()).toEqual(expect.arrayContaining(['53', '67']));
    expect(chain).toMatch(/reject_from_guest|reject/);
    proof('W7', 'the firewall lets guests ask for an address and names only');
  }
  expect(await waitFor(() => sh(DUT, 'iw dev').includes(`ssid ${ssid}`), 60_000)).toBe(true);

  if (!ON_AP) {
    // W7-ISO: as a guest client (lease on R2's probe interface, source-routed), the internet answers;
    // R1's own addresses and a LAN host (the laptop) do not. Controls: both answer from the LAN side.
    expect(
      trySh(GW, 'ping -c1 -W2 192.168.1.132 >/dev/null && echo ok'),
      'control: laptop answers pings from the LAN'
    ).toBe('ok');
    const j = probeWifi(AP, 'phy0', ssid, key, 'psk', true, '', '', {
      internet: '1.1.1.1',
      r1lan: '192.168.1.1',
      r1guest: gwIp,
      lanhost: '192.168.1.132'
    });
    expect(j.joined, j.detail).toBe(true);
    const net = gwIp.split('.').slice(0, 3).join('.');
    expect(j.lease, `lease from the guest subnet ${net}.0/24\n${j.detail}`).toMatch(
      new RegExp(`^${net.replace(/\./g, '\\.')}\\.\\d+$`)
    );
    proof('W7', 'a client joins and gets a guest address');
    console.log(`W7-ISO from ${j.lease}: ${JSON.stringify(j.reach)}`);
    expect(j.reach, 'guest isolation').toEqual({ internet: true, r1lan: false, r1guest: false, lanhost: false });
    proof('W7-ISO', 'the internet answers a guest');
    proof('W7-ISO', 'the router does not answer a guest, at neither address');
    proof('W7-ISO', 'a LAN device does not answer a guest, but answers the router');
    expect(sh(AP, 'ip rule list | grep -c "lookup 177" || true'), 'R2 policy rule removed').toBe('0');
  } else {
    // What R2 (Wired AP, WAN off) really runs for the guest network.
    const svc = apServiceState(DUT);
    const range = sh(DUT, 'cat /var/etc/dnsmasq.conf.* 2>/dev/null | grep -c "^dhcp-range=set:guest" || true');
    console.log(`${rowId('W7')} R2 services ${JSON.stringify(svc)}; dnsmasq guest ranges: ${range}`);
    if (svc.dnsmasq) expect(range, 'dnsmasq on R2 serves a guest DHCP range').not.toBe('0');
    if (svc.fw4) {
      const chain = sh(DUT, 'nft list chain inet fw4 input_guest');
      expect(chain, 'fw4 built the guest input chain on R2').toMatch(/reject_from_guest|reject/);
    } else {
      console.log(`${rowId('W7')} FINDING: fw4 is not loaded on R2, so the guest zone rules are not enforced`);
    }
    // Client = R1's 2.4 GHz radio pinned to R2's guest BSSID. Targets from the guest side: the internet
    // (logged), R2's own LAN and guest addresses and a LAN host (all must stay unreachable).
    const bssid = apBssidOf(DUT, ssid);
    expect(bssid, `R2 broadcasts ${ssid}`).toMatch(/^[0-9a-f:]{17}$/);
    const j = probeWifi(PEER, 'phy0', ssid, key, 'psk', true, bssid, '', {
      internet: '1.1.1.1',
      aplan: DUT,
      apguest: gwIp,
      lanhost: '192.168.1.132'
    });
    console.log(
      `${rowId('W7')} probe: joined=${j.joined} lease=${j.lease || '-'} from ${j.leaseServer || '-'} reach=${JSON.stringify(j.reach)}`
    );
    expect(j.joined, j.detail).toBe(true);
    const net = gwIp.split('.').slice(0, 3).join('.');
    if (svc.dnsmasq) {
      expect(j.lease, `lease from R2's guest subnet ${net}.0/24\n${j.detail}`).toMatch(
        new RegExp(`^${net.replace(/\./g, '\\.')}\\.\\d+$`)
      );
      proof('W7-MON', 'a client joins and gets a guest address');
      expect(j.reach.aplan, "a guest cannot reach R2's LAN address").toBe(false);
      expect(j.reach.apguest, 'a guest cannot ping R2 (guest input REJECT)').toBe(false);
      expect(j.reach.lanhost, 'a guest cannot reach a LAN host').toBe(false);
      proof('W7-MON', 'a guest reaches neither the access point nor a LAN device');
      console.log(`${rowId('W7')} guest internet on a Wired AP with WAN off: ${j.reach.internet} (product question)`);
    } else {
      console.log(`${rowId('W7')} FINDING: no dnsmasq on R2, the guest got no lease (${j.lease || 'none'})`);
    }
    expect(sh(PEER, 'ip rule list | grep -c "lookup 177" || true'), 'R1 policy rule removed').toBe('0');
  }

  await page.reload();
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await expect(page.locator('.main')).toContainText(ssid);
  proof(rowId('W7'), 'after a reload the page shows the guest network');
});

test(`@mutate @s0w ${rowId('W7-DEL')} Delete guest network (with IP range): no guest left anywhere; network/dhcp/firewall as before`, async ({
  page
}) => {
  test.setTimeout(300_000);
  expect(hasGuest(), 'precondition: a guest network').toBe(true);
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await page.getByRole('button', { name: 'Delete SSID' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'Delete guest Wi-Fi?' });
  await dlg.getByRole('checkbox').check();
  await dlg.getByRole('button', { name: 'Delete guest network' }).click();
  await keepChanges(page, 120_000);
  for (const c of ['network', 'dhcp', 'firewall', 'wireless']) {
    expect(sh(DUT, `uci show ${c} | grep -c guest || true`), `${c} has no guest references`).toBe('0');
  }
  proof(rowId('W7-DEL'), 'no setting names the guest network any more');
  expect(uciChanges(DUT)).toBe('');
  // netifd takes the bridge down a moment after the apply.
  const t0 = Date.now();
  const gone = () => sh(DUT, `ip link show br-guest >/dev/null 2>&1 && echo present || echo gone`) === 'gone';
  expect(await waitFor(gone, 20_000, 1000), 'the guest bridge is gone').toBe(true);
  console.log(`W7-DEL br-guest gone after ${Math.round((Date.now() - t0) / 1000)} s`);
  // fw4 reload flushes rules but keeps now-undeclared chains (upstream; LuCI leaves the same): they must be
  // empty and unreachable, so check that no rule matches br-guest or jumps into a guest chain.
  const fw = ON_AP ? (trySh(DUT, 'nft list table inet fw4') ?? '') : sh(GW, 'nft list table inet fw4');
  expect(fw.match(/br-guest/g) ?? [], 'no live rule for br-guest').toEqual([]);
  expect(fw.match(/(jump|goto) \w*guest/g) ?? [], 'no jump into a guest chain').toEqual([]);
  proof(rowId('W7-DEL'), 'the guest bridge and its live firewall rules are gone');
  if (ON_AP) {
    const after = configSnapshot(DUT);
    const diff = changedConfigs(ap0, after).filter((c) => CFGS.includes(c));
    for (const c of diff)
      console.log(`${rowId('W7-DEL')} ${c} differs:\n--- before\n${ap0[c]}\n--- after\n${after[c]}`);
    expect(diff, 'R2 network/dhcp/firewall/wireless byte-exact as before W7').toEqual([]);
    proof('W7-DEL-MON', 'settings as before the network was created');
  }
  await expect(page.locator('.main')).toContainText(/No guest network yet/, { timeout: 30_000 });
  proof(rowId('W7-DEL'), 'the page shows no guest network again');
});
