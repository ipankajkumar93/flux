// The Gateway starts again at a bad moment: power cut while a change waits for Keep (SHELL-17), restart in the quiet hours
// of a Wi-Fi schedule (SCHED-03). The settings are packed on the router first (lib/wayBack.ts).
import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { bootId, nextBoot } from './lib/rescue';
import { changedConfigs, configSnapshot, reachable, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { clickIfShown, openRoute, signIn } from './lib/ui';
import { packRouter, unpackRouter } from './lib/wayBack';

test.skip(ON_AP, 'Gateway rows');
test.beforeAll(() => expectColumn());

const NEW_IP = '192.168.1.5';
const RUN = 'sh /root/.hil-back/run >/tmp/hil-back.log 2>&1';
test.beforeEach(async () => {
  test.setTimeout(1_800_000);
  execFileSync('ssh-keygen', ['-R', NEW_IP, '-f', 'tests/hil/.results/known_hosts'], { stdio: 'ignore' });
  expect(trySh(DUT, `ping -c 2 -W 1 ${NEW_IP} >/dev/null 2>&1 && echo used || echo free`), NEW_IP).toBe('free');
  await packRouter(DUT, 28);
});
test.afterEach(async () => {
  test.setTimeout(1_800_000);
  // The packed settings know the old address; the router may still be at the new one.
  if (!(await waitFor(() => reachable(DUT), 120_000, 5000)) && reachable(NEW_IP)) trySh(NEW_IP, `(${RUN}) &`, 20_000);
  await unpackRouter(DUT);
});

test('@mutate @risky @powerkeep SHELL-17 Power cut before Keep: the old address and the old settings are back', async ({
  page
}) => {
  const before = configSnapshot(DUT);
  const boot = bootId(DUT);
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await page.locator('.main').getByRole('textbox', { name: 'Router address' }).fill(NEW_IP);
  await page.locator('.main').getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: /Apply with rollback timer/ }));
  await expect(page.locator('[role="dialog"][aria-labelledby="ca-title"]')).toBeVisible({ timeout: 60_000 });
  expect(await waitFor(() => reachable(NEW_IP), 60_000, 2000), 'the new address is active').toBe(true);
  // The kernel stops at once: nothing is stopped or written properly, as when the plug is pulled.
  trySh(NEW_IP, 'echo 1 > /proc/sys/kernel/sysrq; echo b > /proc/sysrq-trigger', 8000);
  await page.close();
  const started = () =>
    [DUT, NEW_IP].some((ip) => {
      const id = reachable(ip) ? bootId(ip) : '';
      return id !== '' && id !== boot;
    });
  expect(await waitFor(started, 420_000, 6000), 'the router started again').toBe(true);
  expect(await waitFor(() => reachable(DUT), 60_000, 4000), 'at its old address').toBe(true);
  expect(reachable(NEW_IP), 'not at the new one').toBe(false);
  proof('SHELL-17', 'reachable at the old address');
  expect(changedConfigs(before, configSnapshot(DUT)), 'every file as before the change').toEqual([]);
  expect(uciChanges(DUT), 'nothing half written').toBe('');
  proof('SHELL-17', 'the old config is active after the power cut');
});

test('@mutate @risky @schedboot SCHED-03 The router restarts in the quiet hours', async () => {
  const name = 'FluxHIL-NIGHT';
  const now = Number(sh(DUT, 'date +%s'));
  expect(sh(DUT, 'date +%z'), 'router time is UTC').toBe('+0000');
  const at = (s: number) => new Date(s * 1000).toISOString().slice(11, 16);
  const end = now + 12 * 60;
  sh(
    DUT,
    `uci set wireless.hil_n=wifi-iface; uci set wireless.hil_n.device=radio0; uci set wireless.hil_n.mode=ap; uci set wireless.hil_n.network=lan; uci set wireless.hil_n.ssid='${name}'; uci set wireless.hil_n.encryption=psk2; uci set wireless.hil_n.key='hil-Night-7731'; uci commit wireless; uci set flux.hil_n=wifisched; uci set flux.hil_n.ssid='${name}'; uci set flux.hil_n.enabled=1; uci set flux.hil_n.off_from=${at(now - 120)}; uci set flux.hil_n.off_to=${at(end)}; for d in mon tue wed thu fri sat sun; do uci add_list flux.hil_n.days=$d; done; uci commit flux`
  );
  // The line that Flux itself writes when a schedule is switched on (src/lib/wifiSchedule.ts).
  const line = '* * * * * /usr/libexec/flux/wifi-sched.uc # flux-wifisched';
  sh(DUT, `grep -q wifi-sched.uc /etc/crontabs/root || echo '${line}' >> /etc/crontabs/root; sync`);
  const boot = bootId(DUT);
  trySh(DUT, 'reboot', 10_000);
  await nextBoot(DUT, boot);
  const dev = () =>
    trySh(
      DUT,
      `ubus call network.wireless status | jsonfilter -e '@.radio0.interfaces[@.section="hil_n"].ifname'; true`
    ) ?? '';
  const up = () => {
    const d = dev();
    return d !== '' && trySh(DUT, `iw dev ${d} info | grep -c 'ssid '; true`) === '1';
  };
  const uptime = () => Number(trySh(DUT, 'cut -d. -f1 /proc/uptime') ?? 0);
  expect(await waitFor(() => dev() !== '' && !up(), 180_000, 3000), 'off in the quiet hours').toBe(true);
  console.log(`SCHED-03 off ${uptime()} s after the start`);
  expect(uptime(), 'within a minute of the start (cron runs once a minute)').toBeLessThan(150);
  await new Promise((r) => setTimeout(r, 65_000));
  expect(up(), 'and it stays off').toBe(false);
  expect(Number(sh(DUT, 'date +%s')), 'still in the quiet hours').toBeLessThan(end);
  expect(await waitFor(up, (end - now) * 1000 + 150_000, 5000), 'on again at the end').toBe(true);
  expect(Number(sh(DUT, 'date +%s')), 'not before the end').toBeGreaterThanOrEqual(end - 60);
  expect(uciGet(DUT, 'flux.hil_n.enabled')).toBe('1');
  proof('SCHED-03', 'a restart in quiet hours: off within a minute of the start, on again at the end');
});
