// Automatic channel (SCAN-01, 02, 03) on the Gateway (R1) and its Adopted AP (R2). The scripts of both routers run at
// pretended times of a night. SCAN-01 uses the script as it is: the channel really is busy (test traffic) and really
// crowded (test networks on the other router); only the clock is pretended.
import { test, expect, type Page } from '@playwright/test';
import { channelWeight, sameBlock } from '../../src/lib/channelPick';
import { signInToAp } from './lib/apSignIn';
import { startAirLoad, stopAirLoad } from './lib/airLoad';
import {
  ALWAYS_BUSY,
  STATE,
  airChannel,
  autoState,
  endAuto,
  nextNight,
  ownSsids,
  patchedScript,
  pauseCron,
  runAutoAt,
  scanFrom,
  setAutoMode,
  settleApply
} from './lib/autoChannelScript';
import { putBoth, takeBoth, type Both } from './lib/both';
import { COLUMN, apBssidOf } from './lib/dut';
import { dropClients, joinClient } from './lib/guests';
import { proof, proofBoth, type Role } from './lib/proof';
import { AP, GW, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { netsUp, writeNets } from './lib/testNets';
import { openRoute, signIn } from './lib/ui';

const MIN = 60;
const DAY = 86_400;
const HIL_STATE = '/tmp/hil-auto.json';
const main = (page: Page) => page.locator('.main');
const channelOf = (ip: string, radio = 'radio0') => uciGet(ip, `wireless.${radio}.channel`);
const role = (ip: string): Role => (ip === GW ? 'Gateway' : 'Adopted AP');

let before: Both;
test.beforeAll(() => {
  test.skip(COLUMN !== 'gw', 'driven from the Gateway');
  expect(uciGet(AP, 'flux.mesh.mode'), 'R2 must be an Adopted AP').toBe('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
});
test.beforeEach(() => {
  before = takeBoth();
  for (const ip of [GW, AP]) {
    pauseCron(ip);
    setAutoMode(ip, 'auto');
    settleApply(ip);
  }
});
test.afterEach(() => {
  if (!before) return;
  for (const ip of [GW, AP]) {
    stopAirLoad(ip, ip === GW ? AP : GW);
    trySh(ip, 'uci -q revert wireless.radio0.hil_wait; true');
  }
  trySh(GW, `ubus call network.wireless up '{"device":"radio0"}'`);
  putBoth(before);
  for (const ip of [GW, AP]) endAuto(ip);
});

/** Eight test networks: whoever hears them finds that channel crowded. */
const crowd = (ip: string) =>
  writeNets(
    ip,
    Array.from({ length: 8 }, (_, i) => ({
      id: `hil_c${i}`,
      radio: 'radio0',
      ssid: `FluxHIL-c${i}`,
      key: 'hil-Crowd-7391'
    }))
  );
const onChannel = (ip: string, ch: number) => waitFor(() => airChannel(ip, 'phy0-ap0') === ch, 90_000);
const logSince = (ip: string, mark: string) =>
  sh(ip, `logread | sed -n '/${mark}/,$p' | grep 'flux-autochan' || true`)
    .split('\n')
    .filter((l) => l && !l.includes(mark));
/** A state as the script leaves it after a quiet day, with the channels it left and when. */
const seed = (ip: string, radio: string, extra: object, path = HIL_STATE) =>
  shIn(ip, `cat > ${path}`, JSON.stringify({ v: 1, checked: 0, radios: { [radio]: extra } }));

/** An apply that waits for Keep, made the way every page makes it: over rpcd, with a session of its own. */
function withPendingApply(ip: string, fn: () => void): void {
  const sid = sh(
    ip,
    `ubus call session login '{"username":"root","password":""}' | jsonfilter -e '@.ubus_rpc_session'`
  );
  expect(sid, 'session on the router').toMatch(/^[0-9a-f]{32}$/);
  const call = (method: string, args: object) =>
    sh(ip, `ubus call uci ${method} '${JSON.stringify({ ...args, ubus_rpc_session: sid })}'`);
  const notes = uciGet(ip, 'system.@system[0].notes');
  try {
    call('set', { config: 'system', section: '@system[0]', values: { notes: 'hil waits' } });
    call('apply', { rollback: true, timeout: 90 });
    expect(uciGet(ip, 'system.@system[0].notes'), 'the change waits for Keep').toBe('hil waits');
    fn();
  } finally {
    call('rollback', {});
    sh(ip, `ubus call session destroy '{"ubus_rpc_session":"${sid}"}'; rm -rf /var/run/rpcd/uci-${sid}`);
  }
  expect(uciGet(ip, 'system.@system[0].notes'), 'rolled back').toBe(notes);
  settleApply(ip);
}

for (const ip of [AP, GW]) {
  const other = ip === GW ? AP : GW;
  test(`@mutate @scanauto SCAN-01 a busy channel, one night: judged after an hour, one move, no way back for a week (${role(ip)})`, async ({
    page
  }) => {
    test.setTimeout(1_500_000);
    const start = airChannel(ip, 'phy0-ap0');
    expect(channelOf(other), 'both routers start on the same channel').toBe(String(start));
    expect(channelOf(ip)).toBe(String(start));
    crowd(other);
    await netsUp(other, ['hil_c0', 'hil_c7']);
    const mark = `hil-scan-${Date.now()}`;
    sh(ip, `logger -t flux-autochan ${mark}`);
    const three = nextNight(ip, '03:00');

    console.log(`SCAN-01 ${ip}: test traffic ${startAirLoad(other, ip)} Mbit/s`);
    for (const m of [75, 60, 45, 30]) runAutoAt(ip, three - m * MIN);
    let r = autoState(ip).radio0!;
    console.log(`SCAN-01 ${ip} busy ${r.samples.join(', ')} %`);
    expect(r.samples.length, 'three readings of 15 minutes').toBe(3);
    for (const s of r.samples) expect(s, 'the channel is busy').toBeGreaterThanOrEqual(50);
    expect(r.scanned, 'no scan yet').toBe(0);
    expect(r.better, 'no suggestion yet').toBeUndefined();
    runAutoAt(ip, three - 15 * MIN);
    r = autoState(ip).radio0!;
    expect(r.scanned, 'scanned after the hour').toBe(three - 15 * MIN);
    expect(r.better, 'a clearly better channel').toBeTruthy();
    proof('SCAN-01', 'a busy channel is only judged after an hour: no scan, no suggestion before', role(ip));

    expect(channelOf(ip), 'nothing moves at 02:45').toBe(String(start));
    expect(airChannel(ip, 'phy0-ap0')).toBe(start);
    proof('SCAN-01', 'outside the night window nothing moves', role(ip));
    stopAirLoad(other, ip);

    // Someone else is at work: it waits.
    sh(ip, 'uci set wireless.radio0.hil_wait=1');
    runAutoAt(ip, three);
    expect(channelOf(ip), 'waits while a change is staged').toBe(String(start));
    sh(ip, 'uci revert wireless.radio0.hil_wait');
    withPendingApply(ip, () => {
      runAutoAt(ip, three + MIN);
      expect(channelOf(ip), 'waits while a change waits for Keep').toBe(String(start));
    });
    expect(autoState(ip).radio0!.better, 'the plan is kept').toBeTruthy();
    proof('SCAN-01', 'it waits while a change is staged or waits for Keep', role(ip));

    const near = scanFrom(ip, 'phy0-ap0');
    const own = ownSsids(ip);
    const wirelessBefore = sh(ip, 'uci show wireless');
    runAutoAt(ip, three + 2 * MIN);
    r = autoState(ip).radio0!;
    const to = r.moved?.to ?? 0;
    expect(r.moved, 'moved').toMatchObject({ from: start, ok: true });
    const w = (ch: number) => channelWeight('24', ch, 20, near, own);
    console.log(`SCAN-01 ${ip} ${start} (${w(start)}) -> ${to} (${w(to)})`);
    expect(w(to), 'clearly fewer neighbours there').toBeLessThanOrEqual(Math.max(w(start) * 0.75, 60));
    proof('SCAN-01', 'in the window it moves once, to a channel that is clearly lighter', role(ip));

    expect(channelOf(ip)).toBe(String(to));
    expect(await onChannel(ip, to), `on the air on ${to}`).toBe(true);
    expect(sh(ip, 'uci show wireless'), 'only the channel changed').toBe(
      wirelessBefore.replace(`wireless.radio0.channel='${start}'`, `wireless.radio0.channel='${to}'`)
    );
    const lines = logSince(ip, mark);
    expect(lines, 'one line in the log').toHaveLength(1);
    expect(lines[0]).toContain(`radio0: channel ${start} stayed busy, moved to ${to}`);
    proof('SCAN-01', 'settings, air and the log line name the same new channel', role(ip));

    // The crowd follows to the new channel. Now it would like to leave again, back to the old one.
    sh(other, `uci set wireless.radio0.channel=${to} && uci commit wireless && wifi reload`);
    expect(await onChannel(other, to), 'the other router follows').toBe(true);
    await netsUp(other, ['hil_c0', 'hil_c7']);
    const eager = patchedScript(ip, 'eager', ALWAYS_BUSY);
    for (let m = 15; m <= 105; m += 15) runAutoAt(ip, three + m * MIN, eager);
    r = autoState(ip).radio0!;
    expect(r.samples.length, 'measured for more than an hour').toBe(4);
    expect(channelOf(ip), 'not twice in one night').toBe(String(to));

    setAutoMode(ip, 'suggest');
    const third = [1, 6, 11].find((c) => c !== start && c !== to)!;
    const day = three + 9 * DAY;
    const wish = (left: Record<string, number>) => {
      seed(ip, 'radio0', { band: '24', left });
      for (let i = 0; i < 5; i++) runAutoAt(ip, day + i * 15 * MIN, eager, HIL_STATE);
      return autoState(ip, HIL_STATE).radio0!.better?.ch ?? null;
    };
    expect(wish({ [third]: day }), 'the old channel is the one to choose').toBe(start);
    expect(wish({ [third]: day, [start]: day - 6 * DAY }), 'left six days ago: not back yet').toBe(null);
    expect(wish({ [third]: day, [start]: day - 8 * DAY }), 'left eight days ago: allowed').toBe(start);
    proof('SCAN-01', 'not again that night, and not back to the left channel for a week', role(ip));

    // Channel 14 is forbidden here, so the radio cannot start on it.
    setAutoMode(ip, 'auto');
    const broken = patchedScript(ip, 'broken', [
      ...ALWAYS_BUSY,
      ['moveRadio(m.radio, m.dev, want)', 'moveRadio(m.radio, m.dev, 14)']
    ]);
    const late = nextNight(ip, '03:30', 1);
    seed(ip, 'radio0', { band: '24', left: {}, better: { from: to, ch: start, at: late - 60 } }, STATE);
    runAutoAt(ip, late, broken);
    r = autoState(ip).radio0!;
    expect(r.moved, 'the move failed').toMatchObject({ from: to, ok: false });
    expect(channelOf(ip), 'the old channel is saved again').toBe(String(to));
    expect(await onChannel(ip, to), 'and on the air again').toBe(true);
    expect(logSince(ip, mark).at(-1)).toContain(`channel ${r.moved!.to} did not start, back on ${to}`);
    await signIn(page, GW);
    await signInToAp(page);
    await openRoute(page, 'channel-scanner');
    await expect(
      main(page).getByText(`Channel ${r.moved!.to} did not start, so it went back to ${to}`, { exact: true })
    ).toBeVisible({ timeout: 60_000 });
    proof('SCAN-01', 'a channel that does not start: back to the old one, and the page says so', role(ip));
  });

  test(`@mutate @scanauto SCAN-01 a client finds its band again after the move (${role(ip)})`, async () => {
    test.setTimeout(600_000);
    const start = airChannel(ip, 'phy0-ap0');
    const ssid = uciGet(ip, 'wireless.default_radio0.ssid');
    // A radio with its own access point cannot follow as a client: its access point pauses.
    sh(other, `ubus call network.wireless down '{"device":"radio0"}'`);
    try {
      expect(await waitFor(() => !sh(other, 'iw dev').includes('phy0-ap'), 40_000), 'radio free').toBe(true);
      const c = joinClient(
        other,
        1,
        'phy0',
        apBssidOf(ip, ssid),
        ssid,
        uciGet(ip, 'wireless.default_radio0.key'),
        '192.168.1'
      );
      sh(
        other,
        `(i=0; off=0; while [ $i -lt 170 ] && [ -d /sys/class/net/${c.dev} ]; do iw dev ${c.dev} station dump | grep -q 'authorized:[[:space:]]*yes' || off=$((off+1)); echo $off > /tmp/hil-off; sleep 1; i=$((i+1)); done) >/dev/null 2>&1 &`
      );
      // Whatever the neighbours are: move to the lightest other channel.
      const go = patchedScript(ip, 'go', [
        ...ALWAYS_BUSY,
        ['if (w >= now || w > max(now * BETTER, QUIET)) continue;', '']
      ]);
      const three = nextNight(ip, '03:00');
      seed(ip, 'radio0', { band: '24', left: {}, better: { from: start, ch: start === 6 ? 11 : 6, at: three - 60 } });
      runAutoAt(ip, three, go, HIL_STATE);
      const moved = autoState(ip, HIL_STATE).radio0!.moved;
      expect(moved, 'moved').toMatchObject({ from: start, ok: true });
      const mhz = 2407 + 5 * moved!.to;
      expect(
        await waitFor(() => sh(other, `iw dev ${c.dev} link`).includes(`freq: ${mhz}`), 60_000),
        `the client is on channel ${moved!.to}`
      ).toBe(true);
      expect(await waitFor(() => sh(other, `iw dev ${c.dev} station dump`).includes('authorized'), 10_000)).toBe(true);
      const off = Number(sh(other, 'cat /tmp/hil-off'));
      console.log(`SCAN-01 client of ${ip} away for ${off} s`);
      expect(off, 'it noticed the move').toBeGreaterThan(0);
      expect(off, 'seconds without Wi-Fi').toBeLessThanOrEqual(60);
      proof('SCAN-01', 'a client on that band is back by itself within a minute', role(ip));
    } finally {
      dropClients(other);
      trySh(other, `rm -f /tmp/hil-off; ubus call network.wireless up '{"device":"radio0"}'`);
      expect(await waitFor(() => sh(other, 'iw dev').includes('phy0-ap0'), 60_000), 'its Wi-Fi is back').toBe(true);
    }
  });
}

test('@mutate @scanauto SCAN-02 a radio with a Wi-Fi uplink stays, no radar channel is chosen', async ({ page }) => {
  test.setTimeout(900_000);
  // R1 has its uplink on 5 GHz. R2 gets one for the test: a client of R1 on 2.4 GHz that carries nothing.
  expect(sh(GW, 'iw dev phy1-sta0 link'), 'R1 has its Wi-Fi uplink on 5 GHz').toContain('Connected to');
  writeNets(AP, [
    {
      id: 'hil_up',
      radio: 'radio0',
      ssid: uciGet(GW, 'wireless.default_radio0.ssid'),
      key: uciGet(GW, 'wireless.default_radio0.key'),
      opts: { mode: 'sta', bssid: apBssidOf(GW, uciGet(GW, 'wireless.default_radio0.ssid')) }
    }
  ]);
  expect(await waitFor(() => trySh(AP, 'iw dev phy0-sta0 link')?.includes('Connected to'), 90_000), 'linked').toBe(
    true
  );
  await signIn(page, GW);
  await signInToAp(page);
  for (const [ip, radio, dev] of [
    [GW, 'radio1', 'phy1-ap0'],
    [AP, 'radio0', 'phy0-ap0']
  ] as const) {
    const eager = patchedScript(ip, 'eager', ALWAYS_BUSY);
    const channel = channelOf(ip, radio);
    const air = airChannel(ip, dev);
    const three = nextNight(ip, '03:00');
    for (const m of [-60, -45, -30, -15, 0, 15]) runAutoAt(ip, three + m * MIN, eager);
    const r = autoState(ip)[radio]!;
    expect(r.samples.length, 'measured busy for an hour').toBe(4);
    expect(r.fixed).toBe('uplink');
    expect(r.better, 'no plan').toBeUndefined();
    expect(r.moved, 'no move').toBeUndefined();
    expect(channelOf(ip, radio)).toBe(channel);
    expect(airChannel(ip, dev)).toBe(air);
    proof('SCAN-02', 'a radio with the Wi-Fi uplink never moves, even when busy', role(ip));
  }

  await openRoute(page, 'channel-scanner');
  const why = 'Stays: this radio also receives your internet over Wi-Fi';
  for (const [n, band] of [
    [0, '5 GHz'],
    [1, '2.4 GHz']
  ] as const)
    await expect(
      main(page).locator('.ac-router').nth(n).locator('.ac-radio').filter({ hasText: band }).locator('.ac-verdict')
    ).toHaveText(why, { timeout: 60_000 });
  await main(page)
    .getByRole('tab', { name: /^5 GHz/ })
    .click();
  const card = main(page).locator('.panel').filter({ hasText: 'Channel congestion' });
  await expect(card.locator('.statechip', { hasText: why })).toBeVisible({ timeout: 60_000 });
  await expect(card.getByRole('button', { name: /^Use clearest/ })).toHaveCount(0);
  proofBoth('SCAN-02', 'the page gives the uplink as the reason, on the band tab and in the panel');

  // Every 5 GHz question the script can be asked, with every radar channel allowed and empty.
  const legal = [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144].concat([
    149, 153, 157, 161
  ]);
  for (const ip of [GW, AP]) {
    const asked = [36, 44, 100, 149, 161].flatMap((current) =>
      [20, 40, 80].map((width) => ({
        band: '5',
        width,
        current,
        legal,
        country: true,
        own: [],
        load: 90,
        near: legal
          .filter((c) => c < 52 || c > 144)
          .map((channel) => ({ ssid: 'x', channel, signal: sameBlock('5', channel, current, width) ? -30 : -80 }))
          .concat(current === 100 ? [100, 104, 108, 112].map((channel) => ({ ssid: 'x', channel, signal: -30 })) : [])
      }))
    );
    const got = shIn(
      ip,
      'while read -r l; do echo "$l" | /usr/libexec/flux/auto-channel.uc pick; done',
      `${asked.map((a) => JSON.stringify(a)).join('\n')}\n`
    )
      .split('\n')
      .map((l) => JSON.parse(l) as { ch: number } | null);
    expect(got).toHaveLength(asked.length);
    expect(got.filter(Boolean).length, 'it finds channels').toBeGreaterThan(5);
    for (const g of got) if (g) expect(g.ch < 52 || g.ch > 144, `channel ${g.ch}`).toBe(true);
  }
  proofBoth('SCAN-02', 'no radar channel is ever chosen');
});

test('@mutate @scanauto SCAN-03 both routers on automatic for two nights: they do not chase each other', async () => {
  test.setTimeout(1_800_000);
  const IPS = [GW, AP];
  const RADIOS = ['radio0', 'radio1'];
  // The pause inside the quarter is written down instead of waited for.
  const script = Object.fromEntries(
    IPS.map((ip) => [
      ip,
      patchedScript(ip, 'chase', [
        ...ALWAYS_BUSY,
        [
          "system(['sleep', '' + (int(h / 8) % 420)]);",
          "writefile('/tmp/hil-auto-pause.json', '' + (int(h / 8) % 420));"
        ]
      ])
    ])
  );
  const scans = () =>
    Object.fromEntries(IPS.map((ip) => [ip, { radio0: scanFrom(ip, 'phy0-ap0'), radio1: scanFrom(ip, 'phy1-ap0') }]));
  const weigh = (ip: string, radio: string, ch: number, near: ReturnType<typeof scanFrom>) =>
    radio === 'radio0'
      ? channelWeight('24', ch, 20, near, ownSsids(ip))
      : channelWeight('5', ch, autoState(ip, HIL_STATE)[radio]!.width, near, ownSsids(ip));
  const first = scans();
  const started = Object.fromEntries(IPS.map((ip) => [ip, RADIOS.map((r) => channelOf(ip, r))]));
  const moves: { ip: string; radio: string; night: number; at: number; from: number; to: number }[] = [];

  for (const night of [0, 1]) {
    const three = nextNight(GW, '03:00', night);
    for (let m = -75; m < 120; m += 15)
      for (const ip of IPS) {
        const had = RADIOS.map((r) => channelOf(ip, r));
        settleApply(ip);
        runAutoAt(ip, three + m * MIN, script[ip]!, HIL_STATE, true);
        RADIOS.forEach((radio, i) => {
          const now = channelOf(ip, radio);
          if (now !== had[i]) moves.push({ ip, radio, night, at: m, from: Number(had[i]), to: Number(now) });
        });
      }
    for (const ip of IPS)
      for (const radio of RADIOS)
        expect(
          moves.filter((x) => x.ip === ip && x.radio === radio && x.night === night).length,
          `${ip} ${radio}: moves in night ${night + 1}`
        ).toBeLessThanOrEqual(1);
    if (!night) {
      console.log(`SCAN-03 first night: ${JSON.stringify(moves)}`);
      expect(moves.length, 'somebody moved').toBeGreaterThan(0);
      proofBoth('SCAN-03', 'both on automatic over a whole night: each moves at most once');
    }
  }
  console.log(`SCAN-03 both nights: ${JSON.stringify(moves)}`);
  for (const b of moves.filter((x) => x.night === 1)) {
    const a = moves.find((x) => x.night === 0 && x.ip === b.ip && x.radio === b.radio);
    if (a) expect(b.to, `${b.ip} ${b.radio} does not go back`).not.toBe(a.from);
  }
  proofBoth('SCAN-03', 'a second night with the same neighbours: neither goes back');

  const last = scans();
  for (const ip of IPS)
    RADIOS.forEach((radio, i) => {
      const from = Number(started[ip]![i]);
      const to = Number(channelOf(ip, radio));
      const was = weigh(ip, radio, from, first[ip]![radio as 'radio0']);
      const is = weigh(ip, radio, to, last[ip]![radio as 'radio0']);
      console.log(`SCAN-03 ${ip} ${radio}: ${from} (${was}) -> ${to} (${is})`);
      if (to !== from) expect(is, `${ip} ${radio} is better off`).toBeLessThan(was);
    });
  proofBoth('SCAN-03', 'no router ends on a heavier channel than it started on');

  // Their own minute of the night: the quarter comes from the address of the radio that moves, then a pause.
  const minute = Object.fromEntries(
    IPS.map((ip) => {
      const t = nextNight(ip, '03:00', 3);
      const ch = airChannel(ip, 'phy0-ap0');
      sh(ip, 'rm -f /tmp/hil-auto-pause.json');
      for (let q = 0; q < 8; q++) {
        seed(ip, 'radio0', {
          band: '24',
          left: Object.fromEntries([1, 6, 11].map((c) => [c, t])),
          better: { from: ch, ch: ch === 6 ? 11 : 6, at: t - 60 }
        });
        runAutoAt(ip, t + q * 15 * MIN, script[ip]!, HIL_STATE, true);
        const pause = trySh(ip, 'cat /tmp/hil-auto-pause.json 2>/dev/null');
        if (pause) return [ip, q * 15 + Number(pause) / 60];
      }
      throw new Error(`${ip} never came to its turn`);
    })
  );
  console.log(`SCAN-03 minutes after 03:00: ${JSON.stringify(minute)}`);
  expect(Math.abs(minute[GW]! - minute[AP]!), 'minutes between the two routers').toBeGreaterThan(1);
  proofBoth('SCAN-03', 'the two routers look at different minutes of the night');
});
