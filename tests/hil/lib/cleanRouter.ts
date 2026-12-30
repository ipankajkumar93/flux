// The Gateway right after a factory reset: internet over the line it had, and the package feed of Flux by the README.
import { expect } from '@playwright/test';
import { uplinkOf } from './dut';
import { hasInternet } from './rescue';
import { GW, reachable, sh, shIn, uciGet, waitFor } from './router';

const FEED = 'https://ipankajkumar93.github.io/flux';

/** The Wi-Fi line to the internet of before, as `uci set` lines (they hold its key: never printed). */
export function uplinkLines(): string {
  const net = uplinkOf(GW).iface;
  const wifi = sh(GW, 'uci show wireless').split('\n');
  const sec = wifi.map((l) => /^wireless\.([^.=]+)\.network='([^']+)'/.exec(l)).find((m) => m?.[2] === net)?.[1];
  if (!sec) return '';
  const radio = uciGet(GW, `wireless.${sec}.device`);
  const of = (id: string) => wifi.filter((l) => l.startsWith(`wireless.${id}.`) || l === `wireless.${id}=wifi-iface`);
  const lines = [...of(radio).filter((l) => !l.startsWith(`wireless.${radio}.path`)), ...of(sec)];
  return [...lines, `wireless.${radio}.disabled='0'`, `network.${net}=interface`, `network.${net}.proto='dhcp'`]
    .map((l) => `set ${l}`)
    .join('\n')
    .concat(`\nadd_list firewall.@zone[1].network='${net}'\ncommit wireless\ncommit network\ncommit firewall\n`);
}

/** The owner's first step in LuCI. Only for a Wi-Fi line; a cable needs nothing. */
export async function goOnline(uplink: string): Promise<void> {
  if (uplink) shIn(GW, 'uci batch >/dev/null && /etc/init.d/network reload && wifi reload', uplink, 60_000);
  expect(await waitFor(() => reachable(GW) && hasInternet(GW), 240_000, 8000), 'the clean router is online').toBe(true);
  expect(await waitFor(() => Number(sh(GW, 'date +%Y')) >= 2026, 60_000), 'its clock is right for https').toBe(true);
}

export function addFeed(): void {
  sh(
    GW,
    `mkdir -p /etc/apk/keys /etc/apk/repositories.d
wget -q -O /etc/apk/keys/flux.pem ${FEED}/keys/flux.pem && echo '${FEED}/apk/packages.adb' > /etc/apk/repositories.d/flux.list
apk update >/dev/null 2>&1; true`,
    120_000
  );
}
