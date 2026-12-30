// A guest or IoT network made in Flux on the Gateway, and where it is on the air.
import { expect, type Page } from '@playwright/test';
import { apBssidOf } from './dut';
import { GW, sh, uciChanges, uciGet, waitFor } from './router';
import { keepChanges, openRoute } from './ui';

export const KINDS = {
  guest: { row: 'GUEST-04', route: 'guest-wi-fi', button: 'Create guest network', name: 'Guest Wi-Fi' },
  iot: { row: 'IOT-05', route: 'iot-wi-fi', button: 'Create IoT Wi-Fi', name: 'IoT Wi-Fi' }
} as const;
export type Kind = keyof typeof KINDS;
export interface OwnNet {
  ssid: string;
  key: string;
  /** The router's address in it. */
  ip: string;
}

/** Makes the network with the values Flux suggests and keeps it. */
export async function makeNet(page: Page, kind: Kind, on = GW): Promise<OwnNet> {
  const k = KINDS[kind];
  expect(uciGet(on, `network.${kind}`), `no ${k.name} yet`).toBe('');
  await openRoute(page, k.route);
  await page.locator('.main').getByRole('button', { name: k.button }).click();
  await keepChanges(page, 120_000);
  expect(uciChanges(on)).toBe('');
  const sec = sh(on, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='${kind}'$/\\1/p"`)
    .split('\n')
    .find((s) => uciGet(on, `wireless.${s}.device`) === 'radio0');
  expect(sec, `${k.name} on 2.4 GHz`).toBeTruthy();
  const net = {
    ssid: uciGet(on, `wireless.${sec}.ssid`),
    key: uciGet(on, `wireless.${sec}.key`),
    ip: uciGet(on, `network.${kind}.ipaddr`).split('/')[0]!
  };
  expect(await waitFor(() => apBssidOf(on, net.ssid) !== '', 90_000), `${net.ssid} is on the air at ${on}`).toBe(true);
  return net;
}
/** Its 2.4 GHz access point address at this router, '' when it does not get on the air there in time. */
export const onAirAt = (ip: string, net: OwnNet): Promise<string> =>
  waitFor(() => apBssidOf(ip, net.ssid), 90_000, 5000);
