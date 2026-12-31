// IPv6 of the Guest and IoT networks with a provider that has IPv6: R2 is the provider (lib/isp6.ts) and the device in
// the network (lib/net6.ts). GUEST-01 (IPv6 off), GUEST-13 (what a guest may do), GUEST-14 (size of the provider's
// range), IOT-08 (Off, Private only, With internet). Which packets pass is also proven in a container, with every
// check done once without the firewall: scripts/test/net-ipv6-checks.sh.
import { expect, test, type Page } from '@playwright/test';
import { putBoth, takeBoth, type Both } from './lib/both';
import { DUT, ON_AP, PEER, expectColumn } from './lib/dut';
import { dropClients } from './lib/guests';
import { NO_PREFIX, ONE_64, OTHER, WIDE, connect6, inside, isp6Stop, lanPrefix, myAddresses } from './lib/isp6';
import { LINE, closeLine, openLine, resetLine } from './lib/ispLine';
import { onLan, run } from './lib/laptop';
import {
  FAR6,
  card6,
  end6,
  farewells,
  inRange,
  intoNetwork,
  join6,
  lanSize,
  range6,
  setSwitch6,
  rules6,
  settings6,
  switch6,
  waitRange
} from './lib/net6';
import { logSince, markLog } from './lib/logMark';
import { makeNet } from './lib/ownNet';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, sh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'the device is on R2: Gateway rows');
let before: Both | undefined;
let start: Both | undefined;

test.beforeAll(async () => {
  test.setTimeout(600_000);
  expectColumn();
  for (const ip of [DUT, PEER]) expect(uciChanges(ip), 'start clean').toBe('');
  expect([uciGet(DUT, 'network.guest'), uciGet(DUT, 'network.iot')], 'no guest or IoT network yet').toEqual(['', '']);
  start = takeBoth();
  await openLine();
  before = takeBoth();
});
test.afterEach(async () => {
  test.setTimeout(900_000);
  end6();
  dropClients(PEER);
  if (before) putBoth(before);
  await resetLine();
  isp6Stop();
});
test.afterAll(async () => {
  test.setTimeout(900_000);
  await closeLine();
  sh(DUT, '/etc/init.d/odhcpd restart; ifup wan6; true', 60_000);
  for (const ip of [DUT, PEER]) expect(changedConfigs(start![ip]!, configSnapshot(ip)), ip).toEqual([]);
});

const mine = () => myAddresses().find((a) => !a.old)?.address ?? '';
/** A private address of this computer, in the main network's range. */
const minePrivate = () =>
  /inet6 (fd[0-9a-f:]+)\//.exec(run('ip', ['-6', '-o', 'addr', 'show', 'dev', onLan().name]))?.[1] ?? '';
const routerAddresses = (dev: string) =>
  sh(DUT, `ip -6 -o addr show dev ${dev} | grep -v deprecated | awk '{print $4}' | cut -d/ -f1 | grep -v ^fe80; true`)
    .split('\n')
    .filter(Boolean);
const pick = async (page: Page, name: string) => {
  const b = card6(page).getByRole('button', { name, exact: true });
  if ((await b.getAttribute('aria-pressed')) === 'true') return;
  await b.click();
  await keepChanges(page, 120_000);
};

test('@mutate @guest6 GUEST-13 GUEST-01 A guest with IPv6: online, and as separate as with IPv4; off again', async ({
  page
}) => {
  test.setTimeout(900_000);
  await connect6(WIDE);
  expect(await waitFor(() => mine() !== '', 90_000), 'this computer has an address of the provider').toBe(true);
  const lan = lanPrefix();
  await signIn(page, DUT);
  const guest = await join6(page, 'guest');
  const range = await waitRange('guest', 'public');
  const own = () => guest.addresses().find((a) => inRange(a, range)) ?? '';
  expect(await waitFor(() => own() !== '', 60_000), 'the guest has an address').toBe(true);
  expect(inside(WIDE, own())).toBe(true);
  expect(range).not.toBe(lan);
  expect(lanPrefix(), 'the main network keeps its range').toBe(lan);
  // The router still loads its firewall in the first seconds of a new network: a device tries again.
  const out = () => guest.through(own(), FAR6, `oifname "${LINE}"`);
  expect(await waitFor(() => out() >= 3, 40_000), 'on the way to the IPv6 internet').toBe(true);
  await expect(card6(page)).toContainText(range, { timeout: 30_000 });
  proof('GUEST-13', 'a new guest network gives addresses of the provider and the way to the IPv6 internet');

  const computer = mine();
  sh(DUT, `ping -6 -c 2 -W 2 ${computer} >/dev/null`); // control: it answers the router
  expect(guest.through(own(), computer, 'oifname "br-lan"'), 'nothing goes out to the main network').toBe(0);
  const mainOnes = routerAddresses('br-lan');
  expect(mainOnes.length, 'the router has IPv6 addresses in the main network').toBeGreaterThan(0);
  for (const to of [...mainOnes, ...routerAddresses('br-guest')])
    expect(guest.answers(own(), to), `the router at ${to}`).toBe(0);
  proof('GUEST-13', 'over IPv6 a guest reaches neither the router nor a device of the main network');

  await openRoute(page, 'guest-wi-fi');
  expect(await farewells('guest', () => setSwitch6(page, false)), 'the guest is told at once').toBeGreaterThan(0);
  expect(settings6('guest'), 'nothing else is left in the settings').toBe('');
  expect(rules6('guest')).toEqual(['icmpv6', 'no_ipv6_wan']);
  expect(routerAddresses('br-guest'), 'the router has no address there any more').toEqual([]);
  expect(lanPrefix(), 'the main network keeps its range').toBe(lan);
  proof(
    'GUEST-13',
    'off: guests are told at once that there is no IPv6 way out, and only the rules that refuse IPv6 to the internet at once are left in the settings'
  );

  // A guest that keeps the address on its own.
  const taken = `${range}99`;
  sh(PEER, `ip -6 addr add ${taken}/128 dev ${guest.dev}; sleep 2`);
  expect(guest.through(taken, computer, 'oifname "br-lan"')).toBe(0);
  proof('GUEST-01', 'IPv6 off: a guest gets no IPv6 address, and one it takes itself does not reach the LAN');
});

test('@mutate @guest6 GUEST-14 The provider gives another range', async ({ page }) => {
  test.setTimeout(900_000);
  await connect6(WIDE);
  await signIn(page, DUT);
  const guest = await join6(page, 'guest');
  const old = await waitRange('guest', 'public');
  expect(await waitFor(() => guest.addresses().some((a) => inRange(a, old)), 60_000)).toBe(true);
  await connect6(OTHER);
  const now = () => guest.addresses().filter((a) => a.startsWith('2001:'));
  const moved = () => now().length > 0 && now().every((a) => inside(OTHER, a));
  const mark = markLog(DUT);
  if (!(await waitFor(moved, 90_000)))
    console.log(`GUEST-14 log of the Gateway:\n${logSince(DUT, mark).slice(-60).join('\n')}`);
  expect(moved(), `the guest uses only the new range: ${now().join(' ')}`).toBe(true);
  expect(guest.through(now()[0]!, FAR6, `oifname "${LINE}"`)).toBeGreaterThanOrEqual(3);
  proof('GUEST-14', 'another range of the provider: guests move to it, the old one is not used any more');
});

test('@mutate @guest6 GUEST-14 The main network takes everything: Flux asks, then makes room', async ({ page }) => {
  test.setTimeout(900_000);
  await connect6({ ...WIDE, length: 62 });
  expect(await waitFor(() => lanPrefix() !== '', 60_000)).toBe(true);
  const lan = lanPrefix();
  const size = lanSize();
  await signIn(page, DUT);
  await makeNet(page, 'guest');
  expect(range6('guest', 'public'), 'no part for guests yet').toBe('');
  expect(lanSize(), 'nothing is changed without asking').toBe(size);
  await expect(card6(page)).toContainText('The main network takes the whole IPv6 range', { timeout: 30_000 });
  await card6(page).locator('label.toggle').click();
  const dlg = page.getByRole('dialog', { name: 'Make room for IPv6?' });
  await dlg.getByRole('button', { name: 'Make room' }).click();
  await keepChanges(page, 120_000);
  await waitRange('guest', 'public');
  expect(lanPrefix(), 'the main network keeps its range').toBe(lan);
  await setSwitch6(page, false);
  expect(lanSize(), 'off: the main network has its size back').toBe(size);
  proof('GUEST-14', 'the main network takes the whole range: Flux asks first, makes room, and gives it back when off');
});

test('@mutate @guest6 GUEST-14 One range only, and none: guests stay on IPv4 and the page says why', async ({
  page
}) => {
  test.setTimeout(900_000);
  await connect6(ONE_64);
  await signIn(page, DUT);
  await makeNet(page, 'guest');
  expect(settings6('guest'), 'IPv6 stays off').toBe('');
  await expect(card6(page)).toContainText('gives one IPv6 range only, and the main network uses it', {
    timeout: 30_000
  });
  await expect(switch6(page)).toBeDisabled();
  await connect6(NO_PREFIX);
  await openRoute(page, 'overview');
  await openRoute(page, 'guest-wi-fi');
  await expect(card6(page)).toContainText('gives no IPv6 range right now', { timeout: 60_000 });
  proof(
    'GUEST-14',
    'one range only, or none: guests stay on IPv4, the main network keeps its range, the page says why'
  );
});

test('@mutate @guest6 IOT-08 IoT: private only, with internet, off', async ({ page }) => {
  test.setTimeout(900_000);
  await connect6(WIDE);
  expect(await waitFor(() => mine() !== '' && minePrivate() !== '', 90_000), 'this computer has both addresses').toBe(
    true
  );
  await signIn(page, DUT);
  const plug = await join6(page, 'iot');
  const hidden = await waitRange('iot', 'private');
  const own = () => plug.addresses().find((a) => inRange(a, hidden)) ?? '';
  expect(await waitFor(() => own() !== '', 60_000), 'the device has a private address').toBe(true);
  expect(range6('iot', 'public'), 'and none of the provider').toBe('');
  const taken = '2001:db8:100:1e::99';
  sh(PEER, `ip -6 addr add ${taken}/128 dev ${plug.dev}; sleep 2`);
  for (const from of [own(), taken])
    expect(plug.through(from, FAR6, `oifname "${LINE}"`), `${from} to the internet`).toBe(0);
  sh(PEER, `ip -6 addr del ${taken}/128 dev ${plug.dev}`);
  proof(
    'IOT-08',
    'new network: private addresses only, and no IPv6 way to the internet, whatever address a device takes'
  );

  // This computer has no IPv6 route to that network when its own Wi-Fi is the default way: it asks the router.
  const lan = onLan().name;
  const me = minePrivate();
  const via = sh(DUT, "ip -6 -o addr show dev br-lan scope link | awk '{print $4}' | cut -d/ -f1");
  const reach = () => run('ping', ['-6', '-c', '4', '-W', '1', '-I', me, own()]);
  const routed = run('ip', ['-6', 'route', 'get', own(), 'from', me]);
  if (routed.includes(via) || routed.includes(`dev ${lan}`)) {
    expect(intoNetwork(reach, 'iot', own()), 'this computer to the device').toBeGreaterThanOrEqual(3);
    proof('IOT-08', 'the main network reaches an IoT device over IPv6');
  } else console.log(`IOT-08: this computer has no way to ${own()}: ${routed}`);
  for (const to of [mine(), me]) expect(plug.through(own(), to, 'oifname "br-lan"'), `device to ${to}`).toBe(0);
  for (const to of [...routerAddresses('br-lan'), ...routerAddresses('br-iot')])
    expect(plug.answers(own(), to), `the router at ${to}`).toBe(0);
  proof('IOT-08', 'over IPv6 an IoT device reaches neither the router nor a device of the main network');

  await pick(page, 'With internet');
  const range = await waitRange('iot', 'public');
  const pub = () => plug.addresses().find((a) => inRange(a, range)) ?? '';
  expect(await waitFor(() => pub() !== '', 60_000)).toBe(true);
  expect(plug.through(pub(), FAR6, `oifname "${LINE}"`)).toBeGreaterThanOrEqual(3);
  expect(plug.through(pub(), mine(), 'oifname "br-lan"')).toBe(0);
  proof('IOT-08', 'With internet: addresses of the provider and the way out, still not to the main network');

  expect(await farewells('iot', () => pick(page, 'Off')), 'the device is told at once').toBeGreaterThan(0);
  expect(settings6('iot')).toBe('');
  expect(rules6('iot')).toEqual(['icmpv6', 'no_ipv6_wan']);
  expect(routerAddresses('br-iot'), 'the router has no address there any more').toEqual([]);
  proof(
    'IOT-08',
    'Off: devices are told at once that there is no IPv6 way out, and only the rules that refuse IPv6 to the internet at once are left in the settings'
  );
});
