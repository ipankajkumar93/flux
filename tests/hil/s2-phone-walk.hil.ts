// MESH-01 with a real phone (HIL_PHONE=<its Wi-Fi address>), some metres away and joined to the main Wi-Fi. The phone stays
// where it is: the router it is on fades out, the other one fades in (transmit power only, lib/distance.ts). Everything
// else is as in everyday use: both bands, Flux's own limits, the phone decides or the roaming service asks it to.
import { expect, test } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { fullPower, power, powerTimer } from './lib/distance';
import { watchGap } from './lib/laptopWifi';
import { countSince, markLog } from './lib/logMark';
import { needMode } from './lib/manage';
import { AP, GW, sh, trySh, uciChanges } from './lib/router';

const phone = (process.env.HIL_PHONE ?? '').toLowerCase();
test.skip(ON_AP || !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(phone), 'needs a phone: HIL_PHONE=<address>');
test.beforeAll(() => {
  expectColumn();
  needMode('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), 'start clean').toBe('');
});
test.afterAll(() => fullPower());

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Where the phone is, and how loud the router hears it. */
function where(): { ip: string; dev: string; signal: number } | undefined {
  for (const ip of [GW, AP]) {
    const out = trySh(
      ip,
      `for d in $(ls /sys/class/net | grep -- '-ap'); do echo "@$d"; iw dev $d station get ${phone} 2>/dev/null; done; true`
    );
    for (const part of (out ?? '').split('@').slice(1)) {
      const idle = /inactive time:\s*(\d+)/.exec(part);
      const signal = /signal avg:\s*(-?\d+)/.exec(part);
      if (idle && signal && /authorized:\s*yes/.test(part) && Number(idle[1]) < 5000)
        return { ip, dev: part.split('\n')[0]!, signal: Number(signal[1]) };
    }
  }
  return undefined;
}
const both = (ip: string, dbm: number) => {
  power(ip, '2.4 GHz', dbm);
  power(ip, '5 GHz', dbm);
};

test('@mutate @phone MESH-01 A phone walks between the two routers', async () => {
  test.setTimeout(1_800_000);
  powerTimer(28);
  const lease = sh(GW, `grep -i ' ${phone} ' /tmp/dhcp.leases | cut -d' ' -f3`);
  expect(lease, 'the phone has an address').toMatch(/^[\d.]+$/);
  const wired = sh(GW, `ip -4 neigh show ${lease} | head -1`);
  console.log(`phone ${lease}: ${wired}`);
  const cable = process.env.HIL_CABLE!;
  try {
    for (let i = 0; i < Number(process.env.HIL_WALKS ?? 6); i++) {
      let now = where();
      for (let n = 0; n < 90 && !now; n++) {
        if (!n) fullPower(); // it may have left for another Wi-Fi: come back
        if (!n) powerTimer(28);
        await wait(2000);
        now = where();
      }
      expect(now, 'the phone is on the Wi-Fi').toBeTruthy();
      const from = now!.ip;
      const to = from === GW ? AP : GW;
      const mark = markLog(to);
      const gap = watchGap(lease, cable);
      const began = Date.now();
      let last = '';
      let there = 0;
      for (let step = 0; Date.now() - began < 120_000; step++) {
        const fade = [0, 6, 12, 18, 24, 29][Math.min(step, 5)]!;
        if (step < 6) {
          both(from, 30 - fade);
          both(to, 1 + fade);
        }
        for (let n = 0; n < 3; n++) {
          await wait(2000);
          const at = where();
          const text = at ? `${at.ip} ${at.dev}` : 'nowhere';
          if (text !== last || n === 0)
            console.log(
              `  ${Math.round((Date.now() - began) / 1000)} s: ${from} ${30 - fade} dBm, ${to} ${1 + fade} dBm: phone on ${text}, heard with ${at?.signal ?? '-'} dBm`
            );
          last = text;
          if (at?.ip === to && !there) there = (Date.now() - began) / 1000;
        }
        if (there && step >= 6) break;
      }
      const { longest } = gap.stop();
      console.log(
        `walk ${i + 1} to ${to}: ${there ? `there after ${there.toFixed(0)} s` : 'NOT there'}, fast ${countSince(to, mark, phone, 'auth_alg=ft')}, other ${countSince(to, mark, phone, 'auth_alg=sae')}, longest pause ${longest.toFixed(2)} s`
      );
    }
  } finally {
    fullPower();
  }
});
