// Two internet lines on the Gateway for the Dual WAN rows: `wan` over R2 (lib/ispLine.ts) and the Wi-Fi uplink `wwan`
// with its own default route again. A device on the Wi-Fi of R1 makes the traffic; its new connections are counted on
// R1 for each line. mwan3 is installed for the test with a configuration that routes nothing.
import { expect, type Page } from '@playwright/test';
import { uplinkOf } from './dut';
import { LINE, PUBLIC_NET, closeLine, ispDead, ispDhcp, online, openLine, wanState, wayHome } from './ispLine';
import { joinLan, type LanDevice } from './lanDevice';
import { addPackage, dropPackages, packageState, type PackageState } from './packages';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  dropLease,
  restoreConfigs,
  sh,
  shIn,
  trySh,
  uciChanges,
  waitFor
} from './router';
import { openRoute } from './ui';

export const MAC = '02:48:d2:00:00:01';
export const FIRST = LINE;
const NFT = 'hil_dual';
let before: Record<string, string> = {};
let packages: PackageState | null = null;
let second = '';
export let device: LanDevice;

/** `extra`: more packages the caller added and wants removed with mwan3. */
export async function openDual(): Promise<void> {
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  second = sh(GW, `ubus call network.interface.${uplinkOf(GW).iface} status | jsonfilter -e '@.l3_device'`).trim();
  packages = packageState(GW);
  shIn(GW, 'cat > /etc/config/mwan3', "config globals 'globals'\n\toption mmx_mask '0x3F00'\n");
  addPackage(GW, 'mwan3');
  sh(GW, '/etc/init.d/mwan3 stop >/dev/null 2>&1; /etc/init.d/mwan3 disable; true', 60_000);
  await openLine();
  ispDhcp();
  sh(
    GW,
    `uci set network.wan.device='${LINE}'; uci set network.wan.proto='dhcp'; uci set network.wan.metric='10'
uci -q delete network.wwan.defaultroute; uci set network.wwan.metric='20'; uci commit network; ubus call network reload; ifup wan`
  );
  const both = () => {
    const r = sh(GW, 'ip -4 route show default');
    return r.includes(`dev ${LINE}`) && r.includes(`dev ${second}`);
  };
  expect(await waitFor(both, 90_000), 'a default route on each line').toBe(true);
  wayHome();
  device = await joinLan(MAC);
  shIn(
    GW,
    'nft -f -',
    `table inet ${NFT} {
  chain p { type filter hook postrouting priority 90;
    ip saddr ${device.ip} ct state new oifname "${LINE}" counter;
    ip saddr ${device.ip} ct state new oifname "${second}" counter;
  }
}
`
  );
}
export async function closeDual(more: string[] = []): Promise<void> {
  ispDead(false);
  trySh(GW, `nft delete table inet ${NFT}; /etc/init.d/mwan3 stop; /etc/init.d/mwan3 disable; true`, 60_000);
  if (device) await device.stop();
  if (Object.keys(before).length) {
    const own = Object.fromEntries(Object.entries(before).filter(([k]) => k !== 'mwan3'));
    restoreConfigs(GW, own);
  }
  await closeLine();
  if (packages) dropPackages(packages, ['mwan3', ...more]);
  dropLease(GW, MAC);
  sh(GW, '/etc/init.d/firewall restart >/dev/null 2>&1; true', 60_000);
  expect(sh(GW, 'ip rule show | grep -c fwmark; true'), 'no rule of mwan3 is left').toBe('0');
  expect(changedConfigs(before, configSnapshot(GW)), 'configuration as before').toEqual([]);
  expect(await waitFor(() => online(), 60_000), 'R1 online').toBe(true);
}

/** New connections of the device since the last call: [over the first line, over the second]. */
export function lines(): [number, number] {
  const n = [...sh(GW, `nft list table inet ${NFT}`).matchAll(/counter packets (\d+)/g)].map((m) => Number(m[1]));
  sh(GW, `nft reset counters table inet ${NFT} >/dev/null 2>&1; nft reset rules table inet ${NFT} >/dev/null`);
  expect(n, 'two counters').toHaveLength(2);
  return [n[0]!, n[1]!];
}
/** `n` new web connections of the device; how many were answered. */
export const connect = (n: number, host = '1.1.1.1'): number =>
  Number(
    sh(
      AP,
      `k=0; for i in $(seq ${n}); do curl -s -m 4 --interface ${device.ip} -o /dev/null http://${host}/ && k=$((k+1)); done; echo $k`,
      n * 5000 + 20_000
    )
  );
/** Which line a new connection of the device uses now; '' = no answer. */
export function lineNow(): 'first' | 'second' | '' {
  lines();
  if (connect(1) !== 1) return '';
  const [a, b] = lines();
  return a > 0 && b === 0 ? 'first' : b > 0 && a === 0 ? 'second' : '';
}

const main = (page: Page) => page.locator('.main');
export const pick = (page: Page, label: string) =>
  main(page).locator('.form-row').filter({ hasText: label }).getByRole('combobox');
export async function setDual(page: Page, mode: 'off' | 'failover' | 'balance'): Promise<void> {
  await openRoute(page, 'dual-wan');
  await expect(main(page).getByRole('heading', { name: 'Failover & Load Balancing' })).toBeVisible({ timeout: 30_000 });
  await pick(page, 'Mode').selectOption(mode);
  if (mode !== 'off') {
    await pick(page, mode === 'balance' ? 'First connection' : 'Primary').selectOption('wan');
    await pick(page, mode === 'balance' ? 'Second connection' : 'Backup').selectOption('wwan');
  }
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  const done = page.locator('.toast').filter({ hasText: mode === 'off' ? 'Dual WAN turned off' : 'Dual WAN applied' });
  await expect(done.first()).toBeVisible({ timeout: 240_000 });
  expect(uciChanges(GW)).toBe('');
  expect(await waitFor(() => wanState().up && wanState('wwan').up, 120_000), 'both lines are up').toBe(true);
  expect(wanState().address).toMatch(new RegExp(`^${PUBLIC_NET.ip.replace(/\.\d+$/, '').replace(/\./g, '\\.')}\\.`));
  wayHome();
  if (mode !== 'off') expect(await waitFor(() => lineNow() !== '', 60_000), 'the device is online').toBe(true);
}
