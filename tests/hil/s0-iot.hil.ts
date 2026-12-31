// Wi-Fi & Mesh > IoT Wi-Fi on the Gateway (R1). Create in Local-only mode (Internet off, Main LAN → IoT
// on) and Keep: iot bridge/interface/dhcp/zone in UCI, no iot→wan forwarding (fw4 has no accept_to_wan
// from iot), lan→iot present; R2 joins the IoT SSID as a client and gets a lease from the IoT subnet.
// Then the policy: Internet on → iot→wan forwarding live. Delete with the IP range: network, dhcp,
// firewall, wireless byte-exact as before.
// HIL_COLUMN=monitored re-runs the row on R2 (tests/hil/lib/dut.ts; R1 is the client, pinned to R2's IoT
// BSSID). R2 is a Wired AP with its WAN off: UCI is asserted as on the Gateway; fw4 / dnsmasq / lease checks
// follow what R2 really runs (logged), Local-only must still mean no internet, no R2 admin address, no LAN
// host. The Adopted column skips: IoT Wi-Fi is Managed by Gateway there (nav.ts). Unset = the Gateway.
import { test, expect, type Page } from '@playwright/test';
import { AP, sh, trySh, uciGet, uciChanges, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openRoute, keepChanges } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn, apBssidOf, apServiceState } from './lib/dut';

test.skip(COLUMN === 'adopted', 'IoT Wi-Fi is Managed by Gateway on an Adopted AP (nav.ts GATEWAY_ONLY_PAGES)');

const CFGS = ['network', 'dhcp', 'firewall', 'wireless'];
const main = (page: Page) => page.locator('.main');
const hasIot = () => sh(DUT, 'uci -q get network.iot >/dev/null && echo y || echo n') === 'y';
const fwds = () =>
  sh(
    DUT,
    `uci show firewall | sed -n "s/^firewall\\.\\([^.]*\\)=forwarding$/\\1/p" | while read s; do echo "$(uci get firewall.$s.src)>$(uci get firewall.$s.dest)"; done`
  )
    .split('\n')
    .filter(Boolean);

let before: Record<string, string> = {};
let fw0 = true;
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  expect(hasIot(), 'no IoT network at the start').toBe(false);
  before = configSnapshot(DUT);
  if (ON_AP) fw0 = apServiceState(DUT).fw4;
});
test.afterAll(() => {
  cleanupProbe(PEER); // R2 on the Gateway column, R1 on the AP columns
  if (!ON_AP) return;
  // AP columns: if the row died half-way, put R2's configs (and a fw4 that was not loaded) back.
  const diff = changedConfigs(before, configSnapshot(DUT)).filter((c) => CFGS.includes(c));
  if (diff.length) {
    console.log(`W8 afterAll: restoring ${diff.join(', ')} on R2`);
    for (const c of diff) sh(DUT, `uci import ${c} <<'EOF'\n${before[c]}\nEOF\nuci commit ${c}; true`);
    sh(DUT, '/etc/init.d/network reload; wifi reload; /etc/init.d/dnsmasq reload; true', 120_000);
  }
  if (!fw0 && apServiceState(DUT).fw4) {
    console.log('W8 afterAll: fw4 was not loaded on R2 at the start; fw4 flush');
    trySh(DUT, 'fw4 -q flush; true');
  }
  expect(uciChanges(DUT), 'nothing staged on R2').toBe('');
});

test(`@mutate @w8 ${rowId('W8')} IoT Wi-Fi: create Local-only + Keep, R2 joins and gets an IoT lease, Internet on, delete byte-exact`, async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  await openRoute(page, 'iot-wi-fi');
  await main(page)
    .getByRole('checkbox', { name: /Allow Internet access/ })
    .uncheck({ force: true });
  await expect(main(page).getByRole('checkbox', { name: /Allow Main LAN → IoT/ })).toBeChecked();
  await main(page).getByRole('button', { name: 'Create IoT Wi-Fi' }).click();
  await keepChanges(page, 120_000);
  expect(uciChanges(DUT)).toBe('');
  expect(hasIot(), 'IoT network written').toBe(true);
  if (ON_AP) expect(uciGet(DUT, 'network.lan.ipaddr').split('/')[0], 'the management address is untouched').toBe(DUT);

  const ip = uciGet(DUT, 'network.iot.ipaddr');
  expect(uciGet(DUT, 'network.iot.device')).toBe('br-iot');
  expect(uciGet(DUT, 'firewall.iot.input')).toBe('REJECT');
  expect(uciGet(DUT, 'firewall.iot.forward')).toBe('REJECT');
  expect(fwds(), 'Local-only: no iot→wan').not.toContain('iot>wan');
  expect(fwds(), 'Main LAN → IoT').toContain('lan>iot');
  const svc = ON_AP ? apServiceState(DUT) : { fw4: true, dnsmasq: true, firewallEnabled: true, wanDisabled: false };
  if (ON_AP) console.log(`${rowId('W8')} R2 services ${JSON.stringify(svc)}`);
  if (svc.fw4) {
    const fw = sh(DUT, 'nft list table inet fw4');
    expect(fw, 'fw4 built the iot zone').toMatch(/chain forward_iot/);
    expect(/chain forward_iot \{[^}]*accept_to_wan/.test(fw), 'no iot→wan in fw4').toBe(false);
    expect(/chain forward_lan \{[^}]*accept_to_iot/.test(fw), 'lan→iot in fw4').toBe(true);
    proof(rowId('W8'), 'created as local only: no way to the internet in the firewall, the LAN reaches IoT');
  } else {
    console.log(`${rowId('W8')} FINDING: fw4 is not loaded on R2, so the IoT zone rules are not enforced`);
  }

  const ifc = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='iot'$/\\1/p"`)
    .split('\n')
    .find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0')!;
  expect(ifc, 'an IoT SSID on 2.4 GHz').toBeTruthy();
  const ssid = uciGet(DUT, `wireless.${ifc}.ssid`);
  const key = uciGet(DUT, `wireless.${ifc}.key`);
  expect(await waitFor(() => sh(DUT, 'iw dev').includes(`ssid ${ssid}`), 60_000)).toBe(true);
  const net = ip.split('.').slice(0, 3).join('.');
  if (!ON_AP) {
    const j = probeWifi(AP, 'phy0', ssid, key, 'psk', true, '', '', {
      internet: '1.1.1.1',
      r1lan: '192.168.1.1',
      lanhost: '192.168.1.132'
    });
    expect(j.joined, j.detail).toBe(true);
    expect(j.lease, `lease from the IoT subnet ${net}.0/24\n${j.detail}`).toMatch(
      new RegExp(`^${net.replace(/\./g, '\\.')}\\.\\d+$`)
    );
    expect(j.leaseServer).toBe(ip);
    // Local-only from a real IoT client: no internet, no router admin address, no LAN host.
    expect(j.reach, `IoT Local-only isolation ${JSON.stringify(j.reach)}`).toEqual({
      internet: false,
      r1lan: false,
      lanhost: false
    });
    proof(rowId('W8'), 'a client gets an IoT address and reaches neither the internet, the router nor a LAN device');
    console.log(`W8 ${ssid} on ${ifc}; R2 got ${j.lease} from ${j.leaseServer}`);
  } else {
    // Client = R1's 2.4 GHz radio pinned to R2's IoT BSSID; from the IoT side R2's own LAN address stands
    // in for "the router admin address" (R1's own address would answer locally on the probe router).
    const bssid = apBssidOf(DUT, ssid);
    expect(bssid, `R2 broadcasts ${ssid}`).toMatch(/^[0-9a-f:]{17}$/);
    const j = probeWifi(PEER, 'phy0', ssid, key, 'psk', true, bssid, '', {
      internet: '1.1.1.1',
      aplan: DUT,
      lanhost: '192.168.1.132'
    });
    console.log(
      `${rowId('W8')} ${ssid} on ${ifc}: joined=${j.joined} lease=${j.lease || '-'} from ${j.leaseServer || '-'} reach=${JSON.stringify(j.reach)}`
    );
    expect(j.joined, j.detail).toBe(true);
    if (svc.dnsmasq) {
      expect(j.lease, `lease from R2's IoT subnet ${net}.0/24\n${j.detail}`).toMatch(
        new RegExp(`^${net.replace(/\./g, '\\.')}\\.\\d+$`)
      );
      expect(j.leaseServer, 'R2 itself hands out the IoT lease').toBe(ip);
      expect(j.reach, `IoT Local-only isolation on R2 ${JSON.stringify(j.reach)}`).toEqual({
        internet: false,
        aplan: false,
        lanhost: false
      });
      proof(rowId('W8'), 'a client gets an IoT address and reaches neither the internet, the router nor a LAN device');
    } else {
      console.log(`${rowId('W8')} FINDING: no dnsmasq on R2, the IoT client got no lease (${j.lease || 'none'})`);
    }
    expect(sh(PEER, 'ip rule list | grep -c "lookup 177" || true'), 'R1 policy rule removed').toBe('0');
  }

  // Policy: Internet on.
  await page.reload();
  await signIn(page, DUT);
  await openRoute(page, 'iot-wi-fi');
  await main(page).getByRole('checkbox', { name: 'Internet access', exact: true }).check({ force: true });
  await main(page).getByRole('button', { name: 'Apply restrictions' }).click();
  await keepChanges(page, 120_000);
  expect(await waitFor(() => fwds().includes('iot>wan'), 30_000), 'iot→wan forwarding written').toBe(true);
  if (svc.fw4) {
    expect(sh(DUT, 'nft list chain inet fw4 forward_iot'), 'fw4 iot→wan live').toContain('accept_to_wan');
    proof(rowId('W8'), 'Internet access on: the firewall forwards to the internet');
  }
  // A Wired AP has no WAN zone device: Internet on is only a forwarding rule there (logged, product question).
  if (ON_AP)
    console.log(
      `${rowId('W8')} Internet on: wan zone networks on R2 = ${uciGet(DUT, 'firewall.@zone[1].network') || '-'}, wan.disabled=${uciGet(DUT, 'network.wan.disabled') || '-'}`
    );

  // Delete with the IP range.
  await main(page).getByRole('button', { name: 'Delete SSID' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'Delete IoT Wi-Fi?' });
  await dlg.getByRole('checkbox').check();
  await dlg.getByRole('button', { name: 'Delete IoT network' }).click();
  await keepChanges(page, 120_000);
  expect(uciChanges(DUT)).toBe('');
  const after = configSnapshot(DUT);
  const diff = changedConfigs(before, after).filter((c) => CFGS.includes(c));
  for (const c of diff) console.log(`W8 ${c} differs:\n--- before\n${before[c]}\n--- after\n${after[c]}`);
  expect(diff, 'network/dhcp/firewall/wireless byte-exact').toEqual([]);
  // netifd takes the bridge down after the reload, a moment after the settings.
  expect(
    await waitFor(() => sh(DUT, 'ip link show br-iot >/dev/null 2>&1 && echo present || echo gone') === 'gone', 60_000),
    'the bridge is gone'
  ).toBe(true);
  await expect(main(page)).toContainText(/No IoT Wi-Fi network yet/, { timeout: 30_000 });
  proof(rowId('W8'), 'deleted: settings as before, the bridge is gone');
});
