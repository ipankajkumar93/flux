// AC1 Channel Scanner > Automatic channel on the Gateway (R1) and its Adopted AP (R2):
//  the UI choice reaches both routers (UCI + one cron line); the measured busy share matches the radio's own
//  counters; R1's 5 GHz (internet uplink) stays. A copy of the router script with forced limits then makes R2
//  suggest a channel ("Switch to N" with Keep) and move by itself at a pretended 03:00, once.
//  Everything is put back: wireless, flux and crontab byte-exact.
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, uciGet, uciChanges, waitFor, GW, AP } from './lib/router';
import { proofBoth } from './lib/proof';
import { signIn, openRoute, keepChanges, toasts, useGatewayPassword } from './lib/ui';
import { apBssidOf, uplinkOf } from './lib/dut';

const HELPER = '/usr/libexec/flux/auto-channel.uc';
const STATE = '/tmp/flux-autochan.json';
const FORCED = '/tmp/hil-autochan.uc';
const FORCED_STATE = '/tmp/hil-autochan.json';
const main = (page: Page) => page.locator('.main');
const cronLines = (ip: string) => sh(ip, `grep -c '# flux-autochan' /etc/crontabs/root; true`);
const exportOf = (ip: string, c: string) => sh(ip, `uci export ${c}`);
const airChannel = (ip: string, dev: string) =>
  +sh(ip, `ubus call iwinfo info '{"device":"${dev}"}' | jsonfilter -e '@.channel'`);
const online = (ip: string) => trySh(ip, 'ping -c1 -W2 1.1.1.1 >/dev/null && echo ok') === 'ok';

interface Radio {
  channel: number;
  fixed: string;
  busy: number | null;
  samples: number[];
  scanned: number;
  better?: { from: number; ch: number };
  moved?: { from: number; to: number; ok: boolean };
}
const stateOf = (ip: string, path = STATE) =>
  (JSON.parse(sh(ip, `cat ${path}`)) as { radios: Record<string, Radio> }).radios;

const before: Record<string, { wireless: string; flux: string; cron: string }> = {};
test.beforeAll(() => {
  for (const ip of [GW, AP]) {
    expect(uciChanges(ip), `${ip} starts clean`).toBe('');
    before[ip] = {
      wireless: exportOf(ip, 'wireless'),
      flux: exportOf(ip, 'flux'),
      cron: sh(ip, 'cat /etc/crontabs/root')
    };
  }
});
test.afterAll(() => {
  for (const ip of [AP, GW]) {
    const b = before[ip]!;
    sh(ip, `rm -f ${FORCED} ${FORCED_STATE} ${STATE}`);
    if (exportOf(ip, 'wireless') !== b.wireless) {
      console.log(`AC1 afterAll: restoring wireless on ${ip}`);
      sh(ip, `uci import wireless <<'EOF'\n${b.wireless}\nEOF\nuci commit wireless && wifi reload`);
    }
    if (exportOf(ip, 'flux') !== b.flux) sh(ip, `uci import flux <<'EOF'\n${b.flux}\nEOF\nuci commit flux`);
    if (sh(ip, 'cat /etc/crontabs/root') !== b.cron) {
      sh(
        ip,
        `cat > /tmp/hil.cron <<'EOF'\n${b.cron}\nEOF\nchmod 600 /tmp/hil.cron && mv /tmp/hil.cron /etc/crontabs/root && /etc/init.d/cron restart`
      );
    }
  }
});

/** R2's script with limits that make any busy share count and any lighter channel win. */
function installForced(): void {
  sh(
    AP,
    `sed -e 's/^const BUSY = 50;/const BUSY = 0;/' -e 's/^const BETTER = 0.6;/const BETTER = 1;/' -e 's/^const LESS_BUSY = 20;/const LESS_BUSY = -1000;/' ${HELPER} > ${FORCED} && chmod 700 ${FORCED}`
  );
  expect(sh(AP, `grep -cE '^const (BUSY = 0|BETTER = 1|LESS_BUSY = -1000);' ${FORCED}`), 'limits forced').toBe('3');
}
/** Runs the forced script at the given (pretended) times, with real seconds of measuring in between. */
function runAt(times: number[], state: string): void {
  for (const t of times) sh(AP, `sleep 3; FLUX_AC_JITTER=0 FLUX_AC_STATE=${state} FLUX_AC_NOW=${t} ${FORCED}`, 180_000);
}

async function chooseMode(page: Page, name: string): Promise<void> {
  const btn = main(page).getByRole('button', { name, exact: true });
  await expect(btn).toBeEnabled({ timeout: 30_000 });
  await btn.click();
  await expect
    .poll(() => toasts(page), { timeout: 60_000 })
    .toContainEqual(expect.stringContaining('Automatic channel setting saved.'));
  await expect(btn).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
}

test('@mutate @ac1 AC1 Automatic channel: UI to both routers, measuring, suggestion, one move at night, off', async ({
  page
}) => {
  test.setTimeout(900_000);
  const uplink = uplinkOf(GW);
  await signIn(page, GW);
  await openRoute(page, 'devices');
  await main(page)
    .getByRole('button', { name: /^Sign in to / })
    .first()
    .click();
  expect(await useGatewayPassword(page), 'sign-in window shown').toBe(true);
  await openRoute(page, 'channel-scanner');

  // 1. The choice reaches both routers.
  await chooseMode(page, 'Switch automatically');
  for (const ip of [GW, AP]) {
    expect(uciGet(ip, 'flux.autochan.mode'), `${ip} mode`).toBe('auto');
    expect(cronLines(ip), `${ip} one cron line`).toBe('1');
    expect(uciChanges(ip)).toBe('');
  }
  await chooseMode(page, 'Suggest only');
  for (const ip of [GW, AP]) {
    expect(uciGet(ip, 'flux.autochan.mode')).toBe('suggest');
    expect(cronLines(ip)).toBe('1');
  }
  proofBoth('AC1', 'the choice reaches both routers, with one job each');

  // 2. The real script, with the real limits, against the radio's own counters.
  for (const ip of [GW, AP]) {
    const read = (dev: string) => `ubus call iwinfo survey '{"device":"${dev}"}'`;
    const devs = ['phy0-ap0', 'phy1-ap0'];
    const surveys = () =>
      devs.map((d) => {
        const mhz = +sh(ip, `ubus call iwinfo info '{"device":"${d}"}' | jsonfilter -e '@.frequency'`);
        const rows = (
          JSON.parse(sh(ip, read(d))) as {
            results: { mhz: number; active_time: number; busy_time: number; tx_time: number }[];
          }
        ).results;
        return rows.find((r) => r.mhz === mhz)!;
      });
    sh(ip, `rm -f ${STATE}; ${HELPER}`);
    const a = surveys();
    sh(ip, 'sleep 25');
    const b = surveys();
    sh(ip, HELPER);
    const radios = stateOf(ip);
    devs.forEach((_, i) => {
      const r = radios[`radio${i}`]!;
      const own =
        ((b[i]!.busy_time - a[i]!.busy_time - (b[i]!.tx_time - a[i]!.tx_time)) * 100) /
        (b[i]!.active_time - a[i]!.active_time);
      console.log(
        `AC1 ${ip} radio${i} ch ${r.channel}: script ${r.busy} %, counters ${own.toFixed(1)} %, fixed '${r.fixed}'`
      );
      expect(Math.abs((r.busy ?? -100) - own), `${ip} radio${i} busy share`).toBeLessThan(12);
      expect(r.scanned, 'no scan while quiet').toBe(0);
    });
  }
  expect(stateOf(GW).radio1!.fixed, 'R1 5 GHz carries the internet').toBe('uplink');
  proofBoth('AC1', 'the busy share is that of the radio, no scan while it is quiet');
  await main(page).getByRole('button', { name: 'Refresh', exact: true }).first().click();
  await expect(main(page).getByText('Stays: this radio also receives your internet over Wi-Fi')).toBeVisible({
    timeout: 30_000
  });
  await expect(main(page).locator('.ac-router')).toHaveCount(2);
  proofBoth('AC1', 'the 5 GHz radio with the uplink stays, the page says why');
  await page.screenshot({ path: 'tests/hil/.results/ac1-measured.png' });

  // 3. Forced suggestion on R2, then "Switch to N" with Keep.
  installForced();
  const nowSec = +sh(AP, 'date +%s');
  sh(AP, `rm -f ${STATE}`);
  runAt(
    [4, 3, 2, 1, 0].map((n) => nowSec - n * 900),
    STATE
  );
  const suggested = stateOf(AP).radio0!;
  console.log(`AC1 R2 2.4 GHz suggestion: ${JSON.stringify(suggested.better)}`);
  expect(suggested.better, 'a lighter 2.4 GHz channel than the one R1 uses too').toBeTruthy();
  expect(uciGet(AP, 'wireless.radio0.channel'), 'suggest only: nothing moved').toBe('1');
  await main(page).getByRole('button', { name: 'Refresh', exact: true }).first().click();
  const go = main(page)
    .getByRole('button', { name: `Switch to ${suggested.better!.ch}`, exact: true })
    .first();
  await expect(go).toBeVisible({ timeout: 30_000 });
  await go.click();
  await keepChanges(page, 120_000);
  expect(uciGet(AP, 'wireless.radio0.channel')).toBe(String(suggested.better!.ch));
  expect(uciChanges(AP)).toBe('');
  expect(await waitFor(() => airChannel(AP, 'phy0-ap0') === suggested.better!.ch, 60_000), 'on the air there').toBe(
    true
  );
  proofBoth('AC1', 'a suggestion is shown and Switch to applies it on the access point');

  // 4. Back to channel 1, then the move at a pretended 03:00: once, and not again that night.
  sh(AP, `uci import wireless <<'EOF'\n${before[AP]!.wireless}\nEOF\nuci commit wireless && wifi reload`);
  expect(
    await waitFor(
      () => trySh(AP, `ubus call iwinfo info '{"device":"phy0-ap0"}' | jsonfilter -e '@.channel'`) === '1',
      60_000
    )
  ).toBe(true);
  await chooseMode(page, 'Switch automatically');
  // rpcd keeps the files of the last apply: this minute's would make the script wait, as it should.
  runAt([Math.floor(Date.now() / 1000)], FORCED_STATE);
  expect(sh(AP, 'ls /var/run/rpcd/snapshot-files'), 'files of an apply that is long settled').not.toBe('');
  sh(AP, `find /var/run/rpcd/snapshot-* -type f -exec touch -d '2020-01-01 00:00:00' {} +; rm -f ${FORCED_STATE}`);
  const three = +sh(AP, 'date -d "$(date -d @$(( $(date +%s) + 86400 )) +%Y-%m-%d) 03:00:00" +%s');
  runAt(
    [4, 3, 2, 1, 0].map((n) => three - n * 900),
    FORCED_STATE
  );
  const moved = stateOf(AP, FORCED_STATE);
  console.log(
    `AC1 R2 moves: ${Object.entries(moved)
      .map(([id, r]) => `${id} ${JSON.stringify(r.moved)}`)
      .join(', ')}`
  );
  // It scans again right before moving; a radio whose channel is no longer the worse one stays (seen on 2.4 GHz).
  const went = ['radio0', 'radio1'].filter((id) => moved[id]?.moved?.ok);
  expect(went.length, 'at least one radio moved').toBeGreaterThan(0);
  const afterMove = exportOf(AP, 'wireless');
  for (const id of went) {
    const phy = id.replace('radio', 'phy');
    const to = moved[id]!.moved!.to;
    expect(uciGet(AP, `wireless.${id}.channel`)).toBe(String(to));
    expect(airChannel(AP, `${phy}-ap0`), `${id} on the air`).toBe(to);
    const ssid = sh(AP, `ubus call iwinfo info '{"device":"${phy}-ap0"}' | jsonfilter -e '@.ssid'`);
    const bssid = apBssidOf(AP, ssid, phy);
    const heard = () => {
      const rows = (
        JSON.parse(sh(GW, `ubus -t 30 call iwinfo scan '{"device":"${phy}-ap0"}'`)) as {
          results: { bssid: string; channel: number }[];
        }
      ).results;
      return rows.find((r) => r.bssid.toLowerCase() === bssid)?.channel === to;
    };
    expect(await waitFor(heard, 60_000, 4000), `R1 hears R2 ${id} on channel ${to}`).toBe(true);
  }
  runAt([three + 900, three + 1800], FORCED_STATE);
  expect(exportOf(AP, 'wireless'), 'only one move a night').toBe(afterMove);
  expect(online(AP), 'R2 online').toBe(true);
  proofBoth('AC1', 'switched automatically: one move in the night, heard by the other router');

  // 5. Off: no cron line, nothing kept; both routers as they were.
  await chooseMode(page, 'Off');
  for (const ip of [GW, AP]) {
    expect(uciGet(ip, 'flux.autochan.mode')).toBe('off');
    expect(cronLines(ip)).toBe('0');
    sh(ip, HELPER);
    expect(sh(ip, `[ -e ${STATE} ] && echo kept || echo gone`)).toBe('gone');
  }
  expect(exportOf(GW, 'wireless'), 'R1 Wi-Fi untouched').toBe(before[GW]!.wireless);
  expect(uplinkOf(GW).iface).toBe(uplink.iface);
  expect(online(GW), 'R1 online').toBe(true);
  proofBoth('AC1', 'Off removes the job and what was measured');
});
