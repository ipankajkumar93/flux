// LIFE-06: both routers stop at the same moment without shutting down (the kernel's own reset, as near to a power cut as
// it gets without a person), and once the access point starts before its Gateway is there.
// X1: the real thing. HIL_POWER_CUT=1 and a person who pulls the plug of both routers when the test asks for it.
import { expect, test } from '@playwright/test';
import { dropApDevice, joinAp } from './lib/apDevice';
import { ON_AP, apBssidOf, expectColumn } from './lib/dut';
import { proof, proofBoth } from './lib/proof';
import { bootId, hasInternet } from './lib/rescue';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  mainWifi,
  reachable,
  runningAps,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { station, type Station } from './lib/station';
import { signIn } from './lib/ui';
import { cablePort } from './lib/wirelessLink';
import { cutCable, plugCable } from './lib/wayBack';

test.beforeAll(expectColumn);
test.skip(ON_AP, 'one run for both routers');
const BOTH = [GW, AP];
interface Mesh {
  role: string;
  mode: string;
  profile_rev: string;
}
const mesh = (ip: string): Mesh | null => {
  const t = trySh(ip, 'ubus call flux.mesh status', 10_000);
  return t ? (JSON.parse(t) as Mesh) : null;
};
const pairedNow = (): boolean => {
  const nodes = trySh(GW, 'ubus call flux.mesh nodes', 15_000);
  const gate = trySh(AP, 'ubus call flux.mesh check_gateway', 15_000);
  if (!nodes || !gate) return false;
  const list = (JSON.parse(nodes) as { nodes: { ip: string; paired?: string }[] }).nodes;
  return list.find((n) => n.ip === AP)?.paired === 'yes' && (JSON.parse(gate) as { state: string }).state === 'member';
};
interface House {
  configs: Record<string, Record<string, string>>;
  aps: Record<string, string>;
  mesh: Record<string, Mesh>;
  boots: Record<string, string>;
}
const each = <T>(fn: (ip: string) => T): Record<string, T> => Object.fromEntries(BOTH.map((ip) => [ip, fn(ip)]));
function takeHouse(): House {
  for (const ip of BOTH) expect(uciChanges(ip), `nothing staged on ${ip}`).toBe('');
  expect(hasInternet(GW), 'internet before').toBe(true);
  expect(pairedNow(), 'paired before').toBe(true);
  return { configs: each(configSnapshot), aps: each(runningAps), mesh: each((ip) => mesh(ip)!), boots: each(bootId) };
}
const started = (h: House) => BOTH.every((ip) => !['', h.boots[ip]].includes(bootId(ip)));
const onAir = (h: House) => BOTH.every((ip) => trySh(ip, 'true') !== null && runningAps(ip) === h.aps[ip]);
function sameState(h: House): void {
  for (const ip of BOTH) {
    const now = mesh(ip)!;
    expect({ role: now.role, mode: now.mode, rev: now.profile_rev }, ip).toEqual({
      role: h.mesh[ip]!.role,
      mode: h.mesh[ip]!.mode,
      rev: h.mesh[ip]!.profile_rev
    });
    expect(changedConfigs(h.configs[ip]!, configSnapshot(ip)), `/etc/config of ${ip}`).toEqual([]);
    expect(uciChanges(ip), `nothing staged on ${ip}`).toBe('');
  }
}
/** A new client on each router gets an address of the Gateway and internet. */
async function clientsWork(): Promise<void> {
  const device = await joinAp('02:48:49:4c:06:01', 300);
  try {
    expect(await waitFor(() => device.online(), 60_000), 'a client of the access point has internet').toBe(true);
  } finally {
    await device.stop();
    dropApDevice();
  }
  const wifi = mainWifi(GW, 'radio0');
  const ssid = uciGet(GW, `${wifi}.ssid`);
  let guest: Station | undefined;
  try {
    guest = await station({
      on: AP,
      ssid,
      key: uciGet(GW, `${wifi}.key`),
      bssid: apBssidOf(GW, ssid),
      leaseFrom: GW,
      gateway: GW,
      mac: '02:48:49:4c:06:02',
      holdSec: 300
    });
    const g = guest;
    expect(await waitFor(() => g.online(), 60_000), 'a client of the Gateway has internet').toBe(true);
  } finally {
    await guest?.leave();
  }
}

test('@mutate @risky @houseoff LIFE-06 both routers stop together and come back; the access point first', async () => {
  test.setTimeout(2_400_000);
  const h = takeHouse();
  // One second later, so that this connection can end; both within a second of each other.
  for (const ip of BOTH)
    sh(
      ip,
      'sync; echo 1 > /proc/sys/kernel/sysrq; (sleep 3; echo b > /proc/sysrq-trigger) >/dev/null 2>&1 </dev/null & true'
    );
  const t0 = Date.now();
  const left = () => Math.max(1000, 300_000 - (Date.now() - t0));
  expect(await waitFor(() => started(h), left(), 3000), 'both started again').toBe(true);
  expect(await waitFor(() => hasInternet(GW) && hasInternet(AP), left(), 3000), 'both have internet').toBe(true);
  expect(await waitFor(pairedNow, left(), 3000), 'both know each other').toBe(true);
  console.log(`LIFE-06 the house was back after ${Math.round((Date.now() - t0) / 1000)} s`);
  proofBoth('LIFE-06', 'both routers are back within 5 minutes without help');
  sameState(h);
  proofBoth('LIFE-06', 'roles, pairing and sync are as before');
  expect(await waitFor(() => onAir(h), left(), 5000), 'every network of both radios').toBe(true);
  await clientsWork();
  proofBoth('LIFE-06', 'both radios are on air and a client gets an address and internet');

  // The access point alone, its cable dead until well after its start.
  const port = cablePort();
  const boot = bootId(AP);
  try {
    sh(AP, '(sleep 4; reboot) >/dev/null 2>&1 </dev/null & true');
    cutCable(GW, port, 200);
    expect(await waitFor(() => !reachable(AP), 30_000, 1000), 'out of reach').toBe(true);
    expect(
      await waitFor(() => trySh(GW, `cat /sys/class/net/${port}/carrier 2>/dev/null`) === '1', 260_000, 5000)
    ).toBe(true);
    expect(await waitFor(() => !['', boot].includes(bootId(AP)), 120_000, 3000), 'it answers again').toBe(true);
    expect(Number(sh(AP, 'cut -d. -f1 /proc/uptime')), 'it was up for a while before the Gateway came').toBeGreaterThan(
      60
    );
    expect(await waitFor(pairedNow, 180_000, 5000), 'it finds its Gateway').toBe(true);
    expect(await waitFor(() => hasInternet(AP), 120_000, 5000)).toBe(true);
    expect(await waitFor(() => onAir(h), 180_000, 5000)).toBe(true);
    sameState(h);
  } finally {
    plugCable(GW, port);
  }
  proofBoth('LIFE-06', 'an access point that starts before its Gateway finds it');
});

test('@mutate @risky @powercut X1 a person pulls the plug of both routers', async ({ page }) => {
  test.skip(process.env.HIL_POWER_CUT !== '1', 'needs a person: HIL_POWER_CUT=1');
  test.setTimeout(2_400_000);
  expect(
    uciGet(GW, 'system.ntp.enable_server'),
    'the time server for access points is on (Beacons, Add another router)'
  ).toBe('1');
  const h = takeHouse();
  console.log('\n*** X1: PULL THE PLUG OF BOTH ROUTERS NOW, wait 30 seconds, plug both in again. ***\n');
  expect(await waitFor(() => !reachable(GW) && !reachable(AP), 900_000, 2000), 'both are off').toBe(true);
  expect(await waitFor(() => started(h), 900_000, 5000), 'both started again').toBe(true);
  const up = BOTH.map((ip) => Number(sh(ip, 'cut -d. -f1 /proc/uptime')));
  console.log(`X1 uptimes ${up.join(' / ')} s`);
  expect(await waitFor(pairedNow, 300_000, 5000), 'paired').toBe(true);
  sameState(h);
  proof('X1', 'after a cold start roles, settings and pairing are as before, nothing is staged');
  expect(await waitFor(() => onAir(h), 300_000, 5000), 'every network').toBe(true);
  expect(await waitFor(() => hasInternet(GW) && hasInternet(AP), 300_000, 5000), 'internet').toBe(true);
  proof('X1', 'every network is on air and the internet is back');
  for (const ip of BOTH) await signIn(page, ip);
  expect(new URL(page.url()).protocol).toBe('https:');
  proof('X1', 'Flux answers over https');
  const off = (ip: string) => Math.abs(Number(sh(ip, 'date +%s')) - Date.now() / 1000);
  expect(await waitFor(() => BOTH.every((ip) => off(ip) < 5), 300_000, 5000), 'both clocks').toBe(true);
  expect(sh(AP, 'uci get system.ntp.server').split(' '), 'asks the Gateway').toContain(GW);
  expect(sh(AP, "ps w | grep '[n]tpd'"), 'the running service too').toContain(GW);
  expect(sh(GW, 'netstat -lnu 2>/dev/null'), 'the Gateway gives the time').toMatch(/:123\s/);
  proof('X1', 'the clock is right and the access point takes it from the Gateway');
});
