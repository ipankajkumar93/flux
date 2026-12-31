// MESH-14 (HW-158, HW-162): a device that walks to and fro through the house is never refused, on the main and the Guest
// Wi-Fi, and gets an address at once when it changes from the main to the Guest or IoT Wi-Fi of the other router.
// Before, a router kept the registration of a device that had left, and refused it when it came back within minutes.
// The device is this computer's own Wi-Fi (lib/laptopWifi.ts).
import { expect, test, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { putBoth, takeBoth, type Both } from './lib/both';
import { ON_AP, apBssidOf, expectColumn } from './lib/dut';
import {
  address,
  answers,
  anyAccessPoint,
  bssid,
  goHome,
  leaveHome,
  macOf,
  ownMac,
  walkOnce,
  wifiDevice,
  type Walk
} from './lib/laptopWifi';
import { needMode } from './lib/manage';
import { makeNet, onAirAt, type OwnNet } from './lib/ownNet';
import { proofBoth } from './lib/proof';
import { AP, GW, dropLease, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { steering } from './lib/steering';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let before: Both | undefined;
test.beforeAll(() => {
  expectColumn();
  needMode('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), 'start clean').toBe('');
});
test.afterAll(() => {
  test.setTimeout(300_000);
  if (before) putBoth(before);
});

/** Is this device still registered at this access point? */
const registered = (ip: string, at: string, mac: string): boolean => {
  const dev = sh(ip, `grep -il '^${at}$' /sys/class/net/phy*/address | cut -d/ -f5`).split('\n')[0]!;
  return trySh(ip, `iw dev ${dev} station get ${mac} >/dev/null 2>&1 && echo yes`) === 'yes';
};
async function toAndFro(at: Record<string, string>, target: string, times: number): Promise<void> {
  await anyAccessPoint();
  const all: Walk[] = [];
  const kept: string[] = [];
  for (let i = 0; i < times; i++) {
    const w = await walkOnce(at, target);
    all.push(w);
    const left = w.to === GW ? AP : GW;
    if (w.there && !(await waitFor(() => !registered(left, at[left]!, ownMac()), 5000, 500))) kept.push(left);
  }
  const pauses = all.map((w) => w.pause).sort((a, b) => a - b);
  console.log(`${times} walks, ${all.filter((w) => w.fast).length} fast, longest pause ${pauses.at(-1)!.toFixed(2)} s`);
  expect(kept, 'the router it left has forgotten it').toEqual([]);
  expect(
    all.every((w) => w.there && w.fast),
    'every walk with fast roaming'
  ).toBe(true);
  expect(pauses.at(-1), 'the longest pause').toBeLessThan(2);
}
/** The network on the air at both routers; made on the first call. */
const nets = new Map<string, { net: OwnNet; at: Record<string, string> }>();
async function onBoth(page: Page, kind: 'guest' | 'iot') {
  const had = nets.get(kind);
  if (had) return had;
  const net = await makeNet(page, kind);
  const at = { [GW]: apBssidOf(GW, net.ssid).toLowerCase(), [AP]: (await onAirAt(AP, net)).toLowerCase() };
  expect(at[AP], 'on the air at the access point').not.toBe('');
  nets.set(kind, { net, at });
  return { net, at };
}
async function back(): Promise<void> {
  const me = wifiDevice() ? ownMac() : '';
  await goHome();
  steering(true);
  if (me) dropLease(GW, me);
  // The browser drops what it is loading when a network of this computer changes: let it settle.
  await new Promise((r) => setTimeout(r, 8000));
}

for (const [band, times] of [
  ['2.4 GHz', 12],
  ['5 GHz', 8]
] as const) {
  test(`@mutate @walks MESH-14 Main Wi-Fi ${band}: ${times} walks to and fro, every one fast`, async () => {
    test.setTimeout(1_200_000);
    steering(false);
    try {
      await leaveHome(band, 19);
      await toAndFro({ [GW]: macOf(GW, band), [AP]: macOf(AP, band) }, GW, times);
      if (band === '2.4 GHz') {
        proofBoth(
          'MESH-14',
          'main Wi-Fi 2.4 GHz: 12 walks to and fro within minutes, every one with fast roaming and a pause below 2 seconds'
        );
      } else {
        proofBoth(
          'MESH-14',
          'main Wi-Fi 5 GHz: 8 walks to and fro within minutes, every one with fast roaming and a pause below 2 seconds'
        );
      }
    } finally {
      await back();
    }
  });
}

// HW-166: on one channel the radio of the device still confirms frames of the access point it left. The router took that
// for a sign of life, looked only once and kept the registration: the next return was refused.
test('@mutate @walks MESH-14 Main Wi-Fi 5 GHz on one channel: late frames of the router it left', async () => {
  test.setTimeout(600_000);
  steering(false);
  try {
    const at = { [GW]: macOf(GW, '5 GHz'), [AP]: macOf(AP, '5 GHz') };
    const devOn = (ip: string) => sh(ip, `grep -il '^${at[ip]!}$' /sys/class/net/phy*/address | cut -d/ -f5`);
    const channel = (ip: string) => /channel (\d+)/.exec(sh(ip, `iw dev ${devOn(ip)} info`))?.[1];
    expect(channel(AP), 'both 5 GHz radios on one channel').toBe(channel(GW));
    await leaveHome('5 GHz', 19);
    await anyAccessPoint();
    for (let i = 0; i < 4; i++) {
      let sent = '';
      const w = await walkOnce(at, GW, (left) => {
        const ask = JSON.stringify({ addr: ownMac(), abridged: false, validity_period: 1, neighbors: [] });
        sent = sh(
          left,
          `n=0; for i in 1 2 3 4 5; do ubus call hostapd.${devOn(left)} bss_transition_request '${ask}' && n=$((n+1)); ucode -e "sleep(100)"; done; echo $n`
        );
      });
      expect(w.there && w.fast, `walk ${i + 1} is fast`).toBe(true);
      expect(Number(sent), 'the router it left still knew it and sent frames').toBeGreaterThan(0);
      const left = w.to === GW ? AP : GW;
      // walkOnce ends 5 s after the arrival; after 10 s the request to move takes the registration away in any case.
      expect(await waitFor(() => !registered(left, at[left]!, ownMac()), 2000, 300), 'forgotten').toBe(true);
    }
    proofBoth(
      'MESH-14',
      '5 GHz, both routers on one channel: the router a device left sends it more frames, which its radio still confirms; the router forgets it all the same within 8 seconds, and the way back is fast'
    );
  } finally {
    await back();
  }
});

test('@mutate @walks MESH-14 Guest Wi-Fi: eight walks to and fro, every one fast', async ({ page }) => {
  test.setTimeout(1_500_000);
  before ??= takeBoth();
  await signIn(page, GW);
  await signInToAp(page);
  const { net, at } = await onBoth(page, 'guest');
  steering(false);
  try {
    await leaveHome('2.4 GHz', 19, { ssid: net.ssid, key: net.key, bssid: at[GW]! });
    await toAndFro(at, '1.1.1.1', 8);
    proofBoth(
      'MESH-14',
      'Guest Wi-Fi: eight walks to and fro, every one with fast roaming and a pause below 2 seconds'
    );
    proofBoth('MESH-14', 'the router a device left forgets it within 5 seconds, on the main and the Guest Wi-Fi');
  } finally {
    await back();
  }
});

// Writes a line for every look at a device that is in the network, but not on the Wi-Fi of this router: how it is known.
const WATCH_WIRED = `import * as ubus from 'ubus'; import { open, access, readfile } from 'fs';
let c = ubus.connect(), me = uc(ARGV[0]), file = ARGV[2], dev;
for (let d in ['phy0-ap0', 'phy1-ap0', 'phy2-ap0']) if (trim(readfile('/sys/class/net/' + d + '/address') || '') == ARGV[1]) dev = d;
while (access(file)) {
  let r = c.call('flux.clients', 'get') || {}, on = c.call('hostapd.' + dev, 'get_clients')?.clients;
  if (on && !on[lc(me)] && length(filter(r.neighbors || [], (n) => n.mac == me))) {
    let wifi = length(filter(r.ap_wifi || [], (x) => x.mac == me)) || index(r.wifi_seen || [], me) >= 0;
    let f = access(file) ? open(file, 'a') : null;
    f?.write(wifi ? 'wifi\\n' : 'WIRED\\n'); f?.close();
  }
  sleep(400);
}
`;

// HW-167: right after a move the Gateway sees the device behind the cable, and the access point's word comes seconds later.
test('@mutate @walks S2-F A device on the move never reads Wired on the Gateway', async ({ page }) => {
  test.setTimeout(600_000);
  steering(false);
  let watching = true;
  try {
    const at = { [GW]: macOf(GW, '2.4 GHz'), [AP]: macOf(AP, '2.4 GHz') };
    await leaveHome('2.4 GHz', 9);
    await anyAccessPoint();
    const me = ownMac();
    await signIn(page, GW);
    await openRoute(page, 'devices');
    const row = page.locator('.main tbody tr').filter({ hasText: new RegExp(me, 'i') });
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    const seen: string[] = [];
    const watch = (async () => {
      while (watching) {
        const text = await row
          .first()
          .innerText({ timeout: 500 })
          .catch(() => '');
        const word = /Wired|Unknown|2\.4 GHz|5 GHz/.exec(text)?.[0] ?? '';
        if (word && word !== seen.at(-1)) seen.push(word);
        await page.waitForTimeout(150);
      }
    })();
    // What a page loaded in that second would be told: asked twice a second on the router itself.
    const file = `/tmp/hil-seen-${me.slice(-2)}`;
    shIn(GW, `cat > ${file}.uc`, WATCH_WIRED);
    sh(
      GW,
      `: > ${file}; setsid ucode ${file}.uc ${me} ${at[GW]!} ${file} >${file}.err 2>&1 </dev/null & sleep 1; pgrep -f ${file}.uc >/dev/null || echo 'the watcher does not run' > ${file}.err`
    );
    try {
      for (let i = 0; i < 5; i++) expect((await walkOnce(at, GW)).there, `move ${i + 1}`).toBe(true);
    } finally {
      watching = false;
      await watch;
    }
    const told = sh(GW, `cat ${file}.err ${file}; rm -f ${file}; sleep 1; rm -f ${file}.*`).split('\n').filter(Boolean);
    console.log(`Devices said: ${seen.join(', ')}; away from the Gateway's Wi-Fi ${told.length} times asked`);
    expect(told.length, 'it was behind the access point long enough to be asked').toBeGreaterThan(10);
    expect(
      told.filter((line) => line !== 'wifi'),
      'known from Wi-Fi every time'
    ).toEqual([]);
    expect(seen).not.toContain('Wired');
    expect(seen).toContain('2.4 GHz');
    proofBoth(
      'S2-F',
      'a device that moves between the two routers never reads Wired on the Gateway, in any second of five moves'
    );
  } finally {
    watching = false;
    await back();
  }
});

// HW-162: the switch chip of the router still had the way "behind the cable" and threw away every answer.
for (const kind of ['guest', 'iot'] as const) {
  const name = kind === 'guest' ? 'Guest' : 'IoT';
  test(`@mutate @walks MESH-14 From the main Wi-Fi of one router to the ${name} Wi-Fi of the other`, async ({
    page
  }) => {
    test.setTimeout(1_500_000);
    before ??= takeBoth();
    await signIn(page, GW);
    await signInToAp(page);
    const { net, at } = await onBoth(page, kind);
    const main = { ssid: uciGet(GW, 'wireless.default_radio0.ssid'), key: uciGet(GW, 'wireless.default_radio0.key') };
    steering(false);
    try {
      for (const [first, then] of [
        [GW, AP],
        [AP, GW],
        [GW, AP]
      ] as const) {
        await leaveHome('2.4 GHz', 19, { ...main, bssid: macOf(first, '2.4 GHz') });
        expect(answers(GW), `on the main Wi-Fi of ${first}`).toBe(true);
        const began = Date.now();
        await leaveHome('2.4 GHz', 19, { ssid: net.ssid, key: net.key, bssid: at[then]! });
        const seconds = (Date.now() - began) / 1000;
        const online = await waitFor(() => answers('1.1.1.1'), 10_000, 500);
        console.log(
          `main ${first} -> ${name} ${then}: address ${address()} after ${seconds.toFixed(1)} s, internet ${online}`
        );
        expect(bssid(), `on the ${name} Wi-Fi of ${then}`).toBe(at[then]);
        expect(seconds, 'an address within 20 seconds').toBeLessThan(20);
        expect(online, 'internet').toBe(true);
      }
      if (kind === 'guest') {
        proofBoth(
          'MESH-14',
          'a device that was on the main Wi-Fi of one router a moment ago joins the Guest Wi-Fi of the other: an address within 20 seconds, and internet'
        );
      } else {
        proofBoth(
          'MESH-14',
          'a device that was on the main Wi-Fi of one router a moment ago joins the IoT Wi-Fi of the other: an address within 20 seconds, and internet'
        );
      }
    } finally {
      await back();
    }
  });
}
