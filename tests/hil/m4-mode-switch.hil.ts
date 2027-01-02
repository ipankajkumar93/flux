// Gateway + Monitored AP, from the Gateway: Beacons > Manage (R2) > Overview > Beacon mode (user request).
//  MODE-UP-1          "Upgrade to Adopted AP" > Adopt & Sync Wi-Fi: R2 becomes adopt (its uci and the Gateway's
//                     node list), runs the Gateway's SSIDs with the Gateway's keys and country, keeps its LAN
//                     address, DHCP + firewall off at boot (the dialog says so); the Gateway's config untouched.
//  MODE-DOWN-RESTORE  "Switch to Monitored AP" with "Also reset to pre-Adopt backup settings": monitor again and
//                     R2's network / dhcp / firewall / wireless + service boot state exactly as before MODE-UP-1.
//  MODE-UP-2          upgrade again (same checks).
//  MODE-DOWN          switch back without the reset: monitor, keeps the Gateway's Wi-Fi as its own.
//  MODE-RESET         (ssh) R2's own Wi-Fi + services back to the MODE-UP-1 baseline, still Monitored.
// "Clean" (user requirement): after every switch R2 is listed once on the Gateway, carries no data of its other
// mode (no own SSIDs left beside the Gateway's after an upgrade; profile_rev = the Gateway's while adopted,
// empty when monitored; no "Managed by Gateway" pages once monitored). Between the switches the column's own
// rows run against R2 (HIL_COLUMN=adopted lock rows after an upgrade, monitored rows after a switch back).
// Run each row with its own --grep, in order; the baseline is kept in tests/hil/.results/mode-base.json.
import { test, expect, type Page } from '@playwright/test';
import {
  GW,
  AP,
  sh,
  trySh,
  uciGet,
  uciChanges,
  waitFor,
  configSnapshot,
  changedConfigs,
  runningAps,
  restoreConfigs
} from './lib/router';
import { signIn, openRoute, useGatewayPassword } from './lib/ui';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { uciFlat, diffFlat, printDiff } from './lib/diff';
import { proof } from './lib/proof';
import { proofAs } from './lib/proofAs';
import { makeNet, onAirAt } from './lib/ownNet';

test.describe.configure({ mode: 'serial' });
const OWN = ['network', 'dhcp', 'firewall', 'wireless'];
const ssidsOn = (ip: string) =>
  runningAps(ip)
    .split('\n')
    .map((l) => l.trim().split(' ').slice(1).join(' '))
    .filter(Boolean);
const enabledAtBoot = (svc: string) => trySh(AP, `/etc/init.d/${svc} enabled && echo y`) === 'y';
const bootState = () =>
  ['firewall', 'odhcpd', 'dnsmasq'].map((v) => `${v}=${enabledAtBoot(v) ? 'on' : 'off'}`).join(' ');
const gwSsids = () =>
  sh(GW, 'uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network=\'lan\'$/\\1/p"')
    .trim()
    .split('\n')
    .filter(Boolean)
    .filter((s) => uciGet(GW, `wireless.${s}.mode`) === 'ap' && uciGet(GW, `wireless.${s}.disabled`) !== '1')
    .map((s) => ({ ssid: uciGet(GW, `wireless.${s}.ssid`), key: uciGet(GW, `wireless.${s}.key`) }));
const nodeMode = () => {
  const n = (
    JSON.parse(sh(GW, `ubus call flux.mesh nodes '{"refresh":true}'`)) as {
      nodes: { ip: string; mode: string; online: boolean }[];
    }
  ).nodes;
  return n
    .filter((x) => x.ip === AP)
    .map((x) => `${x.mode}${x.online ? '' : ' offline'}`)
    .join(',');
};

const BASE = 'tests/hil/.results/mode-base.json';
type Base = { own: [string, string][]; wireless: string; boot: string; names: string[] };
const sameNames = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const base = (): Base => JSON.parse(readFileSync(BASE, 'utf8')) as Base;
const listedOnce = () => {
  const n = (
    JSON.parse(sh(GW, `ubus call flux.mesh nodes '{"refresh":true}'`)) as { nodes: { ip: string; mac: string }[] }
  ).nodes;
  const mac = n.find((x) => x.ip === AP)?.mac ?? '';
  return n.filter((x) => x.ip === AP || (mac && x.mac === mac)).length === 1;
};
test.beforeAll(() => {
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is in the mesh (run M1 first)').toBe('agent');
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
});

async function manageOverview(page: Page): Promise<void> {
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  const row = page.locator('.main').locator(':is(tr, .mcard):visible').filter({ hasText: AP }).first();
  await row.getByRole('button', { name: 'Manage' }).click();
  await useGatewayPassword(page, 15_000);
  await expect(page.locator('.main').getByText('Beacon mode')).toBeVisible({ timeout: 30_000 });
}

async function upgrade(page: Page, id: string): Promise<void> {
  const gw0 = configSnapshot(GW);
  const want = gwSsids();
  const lan0 = uciGet(AP, 'network.lan.ipaddr');
  await manageOverview(page);
  await page.locator('.main').getByRole('button', { name: 'Upgrade to Adopted AP' }).click();
  const dlg = page.getByRole('dialog', { name: 'Upgrade to Adopted AP?' });
  await expect(dlg).toContainText('DHCP off, firewall off');
  await dlg.getByRole('button', { name: 'Adopt & Sync Wi-Fi' }).click();
  await expect(
    page.locator('.toast').filter({ hasText: 'to Adopted AP and synced Gateway Wi-Fi' }).first()
  ).toBeVisible({ timeout: 120_000 });
  expect(uciGet(AP, 'flux.mesh.mode'), `${id}: R2 is adopt`).toBe('adopt');
  expect(await waitFor(() => nodeMode() === 'adopt', 60_000, 5000), `${id}: the Gateway lists R2 as adopt`).toBe(true);
  expect(listedOnce(), `${id}: R2 listed once on the Gateway`).toBe(true);
  const gwRev =
    (
      JSON.parse(sh(GW, `ubus call flux.mesh nodes '{"refresh":false}'`)) as {
        nodes: { self?: boolean; profile_rev?: string }[];
      }
    ).nodes.find((x) => x.self)?.profile_rev ?? '';
  expect(gwRev, 'the Gateway has a profile revision').not.toBe('');
  expect(uciGet(AP, 'flux.mesh.profile_rev'), `${id}: R2 follows the Gateway's profile`).toBe(gwRev);
  expect(sh(AP, 'uci show wireless'), `${id}: no default-valued flags (HW-28/55)`).not.toMatch(
    /\.(disabled|hidden|isolate)='0'/
  );
  const running = ssidsOn(AP);
  const guest = uciGet(GW, 'network.flux_net_guest')
    ? sh(GW, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='guest'$/\\1/p"`)
        .split('\n')
        .map((x) => uciGet(GW, `wireless.${x}.ssid`))
    : [];
  const strays = running.filter((x) => !want.some((w) => w.ssid === x) && !guest.includes(x));
  expect(strays, `${id}: none of R2's own SSIDs left beside the Gateway's`).toEqual([]);
  for (const w of want) {
    expect(await waitFor(() => ssidsOn(AP).includes(w.ssid), 120_000, 3000), `${id}: R2 broadcasts ${w.ssid}`).toBe(
      true
    );
    expect(sh(AP, 'uci show wireless'), `${id}: ${w.ssid} carries the Gateway's key`).toContain(`.key='${w.key}'`);
  }
  expect(uciGet(AP, 'wireless.radio0.country'), `${id}: country = the Gateway's`).toBe(
    uciGet(GW, 'wireless.radio0.country')
  );
  expect(uciGet(AP, 'network.lan.ipaddr'), `${id}: LAN address kept`).toBe(lan0);
  expect(uciGet(AP, 'dhcp.lan.ignore'), `${id}: DHCP server off`).toBe('1');
  console.log(`${id} R2 after: boot ${bootState()}; SSIDs ${ssidsOn(AP).join(' ')}`);
  expect(bootState(), `${id}: DHCP + firewall off at boot (dialog)`).toMatch(/firewall=off odhcpd=off/);
  expect(uciChanges(AP), 'nothing staged on R2').toBe('');
  expect(
    changedConfigs(gw0, configSnapshot(GW)).filter((c) => c !== 'flux'),
    `${id}: the Gateway's own config untouched`
  ).toEqual([]);
}

async function downgrade(page: Page, id: string, reset: boolean): Promise<void> {
  const adopted = uciFlat(AP, OWN);
  await manageOverview(page);
  await page.locator('.main').getByRole('button', { name: 'Switch to Monitored AP' }).click();
  const dlg = page.getByRole('dialog', { name: 'Switch to Monitored AP?' });
  const box = dlg.getByRole('checkbox', { name: /Also reset to pre-Adopt backup settings/ });
  if (reset) await box.check();
  else await expect(box).not.toBeChecked();
  await dlg.getByRole('button', { name: 'Switch to Monitored AP' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({
        hasText: reset ? 'to Monitored AP and restored pre-Adopt settings' : /Switched .* to Monitored AP\.\s*$/
      })
      .first()
  ).toBeVisible({ timeout: 120_000 });
  expect(uciGet(AP, 'flux.mesh.mode'), `${id}: R2 is monitor`).toBe('monitor');
  expect(await waitFor(() => nodeMode() === 'monitor', 60_000, 5000), `${id}: the Gateway lists R2 as monitor`).toBe(
    true
  );
  expect(uciChanges(AP), 'nothing staged on R2').toBe('');
  expect(listedOnce(), `${id}: R2 listed once on the Gateway`).toBe(true);
  expect(uciGet(AP, 'flux.mesh.profile_rev'), `${id}: no Gateway profile kept`).toBe('');
  await signIn(page, AP);
  for (const r of ['parental-controls', 'wireguard-openvpn', 'local-network', 'main-wi-fi']) {
    await openRoute(page, r);
    await expect(page.locator('.main'), `${id}: ${r} is R2's own page again`).not.toContainText('Managed by Gateway', {
      timeout: 20_000
    });
  }
  if (reset) {
    const { own: own0a, wireless: wireless0, boot: boot0 } = base();
    const own0 = new Map(own0a);
    expect(
      await waitFor(() => sh(AP, 'uci export wireless') === wireless0, 60_000, 3000),
      `${id}: R2's own Wi-Fi back`
    ).toBe(true);
    const d = diffFlat(own0, uciFlat(AP, OWN));
    printDiff(`${id}: R2 network/dhcp/firewall/wireless vs before MODE-UP-1`, d);
    expect(d, `${id}: byte-exact as before the upgrade`).toEqual(diffFlat(own0, own0));
    expect(bootState(), `${id}: service boot state as before`).toBe(boot0);
    expect(
      await waitFor(() => sameNames(ssidsOn(AP), base().names), 90_000, 3000),
      `${id}: R2 broadcasts its own SSIDs again`
    ).toBe(true);
  } else {
    // A clean Monitored AP: the Gateway's names / security / keys stay as R2's own; only the mesh roaming tied
    // to the Gateway's mobility domain goes (flux.mesh _clear_mesh_roaming), as on an AP that joined as monitored.
    const ROAM =
      /\.(ieee80211r|mobility_domain|ft_over_ds|ft_psk_generate_local|ieee80211k|ieee80211v|bss_transition)$/;
    const now = uciFlat(AP, OWN);
    const d = diffFlat(adopted, now);
    printDiff(`${id}: R2 vs its adopted state`, d);
    expect(d.added, `${id}: nothing added`).toEqual([]);
    expect(d.changed, `${id}: nothing rewritten`).toEqual([]);
    expect(
      d.removed.filter((k) => !ROAM.test(k) && !/\.flux_net_/.test(k)),
      `${id}: only mesh roaming removed`
    ).toEqual([]);
    expect(
      [...now.keys()].filter((k) => k.startsWith('wireless.') && ROAM.test(k)),
      `${id}: no mesh roaming left`
    ).toEqual([]);
  }
}

test('@mutate @modeswitch MODE-UP-1 Upgrade to Adopted AP from the Gateway: adopt, Gateway Wi-Fi synced, DHCP + firewall off', async ({
  page
}) => {
  test.setTimeout(600_000);
  expect(uciGet(AP, 'flux.mesh.mode'), 'R2 is a Monitored AP').toBe('monitor');
  writeFileSync(
    BASE,
    JSON.stringify({
      own: [...uciFlat(AP, OWN)],
      wireless: sh(AP, 'uci export wireless'),
      boot: bootState(),
      names: ssidsOn(AP)
    } satisfies Base)
  );
  console.log(`MODE baseline: boot ${bootState()}; SSIDs ${ssidsOn(AP).join(' ')}`);
  await upgrade(page, 'MODE-UP-1');
  proofAs('MODE-UP-1', 'the access point is adopted on both sides and listed once', 'Monitored AP');
  proofAs('MODE-UP-1', "names, passwords and country are the Gateway's; no network of its own is left", 'Monitored AP');
  proofAs('MODE-UP-1', 'DHCP and firewall are off on it', 'Monitored AP');
});
test('@mutate @modeswitch MODE-DOWN-RESTORE Switch to Monitored AP + reset to pre-Adopt: R2 exactly as before the upgrade', async ({
  page
}) => {
  test.setTimeout(600_000);
  await downgrade(page, 'MODE-DOWN-RESTORE', true);
  proofAs(
    'MODE-DOWN-RESTORE',
    'its network, dhcp, firewall, wireless and services are byte-exact as before it was adopted',
    'Monitored AP'
  );
  proofAs('MODE-DOWN-RESTORE', 'its own pages are back', 'Monitored AP');
  proofAs('MODE-DOWN-RESTORE', 'the Gateway lists it as Monitored AP', 'Monitored AP');
});
test('@mutate @modeswitch MODE-UP-2 Upgrade to Adopted AP again', async ({ page }) => {
  test.setTimeout(600_000);
  await upgrade(page, 'MODE-UP-2');
  proofAs('MODE-UP-2', 'the access point is adopted on both sides and listed once', 'Monitored AP');
  proofAs('MODE-UP-2', "names, passwords and country are the Gateway's; no network of its own is left", 'Monitored AP');
});
test('@mutate @modeswitch MODE-DOWN Switch to Monitored AP without reset: monitor, keeps the Gateway Wi-Fi as its own', async ({
  page
}) => {
  test.setTimeout(600_000);
  await downgrade(page, 'MODE-DOWN', false);
  proofAs('MODE-DOWN', 'it keeps the names, security and passwords it has', 'Monitored AP');
  proofAs('MODE-DOWN', 'only the mesh roaming settings are gone', 'Monitored AP');
  proofAs('MODE-DOWN', 'the Gateway lists it as Monitored AP', 'Monitored AP');
});
test('@mutate @modeswitch MESH-11 The guest network of the Gateway comes and goes with the role of the access point', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  const gw0 = configSnapshot(GW);
  const own = () => sh(AP, 'uci show network | grep flux_net_; uci show wireless | grep flux_net_; true');
  try {
    await signIn(page, GW);
    const net = await makeNet(page, 'guest');
    expect(own(), 'a Monitored AP does not get it').toBe('');
    proof('MESH-11', 'a Monitored AP does not broadcast the guest network of the Gateway', 'Gateway');
    await upgrade(page, 'MESH-11');
    expect(await onAirAt(AP, net), 'adopted: on the air').not.toBe('');
    proof('MESH-11', 'when it becomes an Adopted AP, the guest network is on the air there', 'Gateway');
    await downgrade(page, 'MESH-11', false);
    expect(await waitFor(() => own() === '', 60_000), 'monitored again: nothing left').toBe(true);
    expect(sh(AP, 'ip link show br-fx-guest >/dev/null 2>&1 && echo there || echo gone')).toBe('gone');
    proof('MESH-11', 'when it becomes a Monitored AP again, nothing of the guest network is left there', 'Gateway');
  } finally {
    restoreConfigs(GW, gw0);
  }
});
test('@mutate @modeswitch MODE-RESET R2 own Wi-Fi + services back to the baseline (ssh), still Monitored', () => {
  test.setTimeout(300_000);
  expect(existsSync(BASE), 'MODE-UP-1 ran').toBe(true);
  const { wireless: wireless0, boot: boot0 } = base();
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('monitor');
  if (sh(AP, 'uci export wireless') !== wireless0)
    sh(AP, `uci import wireless <<'EOF'\n${wireless0}\nEOF\nuci commit wireless; wifi reload; true`, 120_000);
  for (const part of boot0.split(' ')) {
    const [svc, st] = part.split('=') as [string, string];
    if ((st === 'on') !== enabledAtBoot(svc))
      sh(
        AP,
        `/etc/init.d/${svc} ${st === 'on' ? 'enable' : 'disable'}; /etc/init.d/${svc} ${st === 'on' ? 'start' : 'stop'}; true`
      );
  }
  expect(sh(AP, 'uci export wireless'), 'R2 wireless as the baseline').toBe(wireless0);
  expect(bootState()).toBe(boot0);
  proofAs('MODE-RESET', 'its own Wi-Fi and services are as before the switch rows', 'Monitored AP');
});
