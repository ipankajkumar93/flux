// Traffic & Performance > Packet Steering on the Gateway (PS1): UCI value + the cores the kernel really uses
// (rps_cpus); the Wi-Fi uplink, R2 and the Wi-Fi networks stay up. A download is timed for each choice (information).
// Also the search (menu, tab and card names) and the place of messages, on the real router.
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor, runningAps } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const rps = () =>
  sh(GW, 'for q in /sys/class/net/*/queues/rx-*/rps_cpus; do n=${q#/sys/class/net/}; echo "${n%%/*}=$(cat $q)"; done');
const NONE = /^\S+=0*$/;
const used = () =>
  rps()
    .split('\n')
    .filter((l) => !NONE.test(l));
const online = (ip: string) => trySh(ip, 'ping -c2 -W3 1.1.1.1 >/dev/null && echo ok') === 'ok';
const speed = () =>
  sh(
    GW,
    's=$(cut -d" " -f1 /proc/uptime); uclient-fetch -q -T 30 --no-check-certificate -O /dev/null "https://speed.cloudflare.com/__down?bytes=50000000" 2>/dev/null; e=$(cut -d" " -f1 /proc/uptime); echo "$s $e" | awk \'{printf "%.0f Mbit/s", 400/($2-$1)}\'',
    90_000
  );
let net0 = '';
test.beforeAll(() => {
  expect(uciChanges(GW), 'start clean').toBe('');
  net0 = sh(GW, 'uci export network');
});
test.afterAll(() => {
  if (net0 && sh(GW, 'uci export network') !== net0) {
    console.log('PS1 afterAll: restoring network');
    sh(GW, `uci import network <<'EOF'\n${net0}\nEOF\nuci commit network; /etc/init.d/packet_steering reload; true`);
  }
});

test('@mutate @ps1 PS1 Packet Steering: All cores / Off / Automatic reach the kernel; nothing drops', async ({
  page
}) => {
  test.setTimeout(500_000);
  const aps = runningAps(GW);
  const auto = rps();
  console.log(`PS1 start (never set): ${used().join(' ')}`);
  await signIn(page, GW);
  await openRoute(page, 'packet-steering');
  const box = main(page).getByRole('combobox', { name: 'Packet Steering' });
  await expect(main(page).locator('.steer')).toContainText('4 cores');
  await expect(box).toHaveValue('auto');
  console.log(`PS1 speed, automatic: ${speed()}`);

  const pick = async (mode: string, label: string, value: string) => {
    await box.selectOption(mode);
    await expect(
      page
        .locator('.toast')
        .filter({ hasText: `Packet steering: ${label}` })
        .first()
    ).toBeVisible({ timeout: 90_000 });
    const t = (await page.locator('.toast').first().boundingBox())!;
    const v = page.viewportSize()!;
    expect(t.x > v.width / 2 && t.y < v.height / 2, `message at the top right (${t.x}, ${t.y})`).toBe(true);
    expect(uciGet(GW, 'network.globals.packet_steering')).toBe(value);
    await expect(box).toHaveValue(mode);
    expect(uciChanges(GW), 'nothing staged').toBe('');
  };
  const healthy = async (when: string) => {
    expect(await waitFor(() => online(GW), 45_000), `${when}: R1 online`).toBe(true);
    expect(await waitFor(() => online(AP), 45_000), `${when}: R2 online`).toBe(true);
    expect(runningAps(GW), `${when}: Wi-Fi networks`).toBe(aps);
  };
  await pick('all', 'All cores', '2');
  // 4 cores = mask f on the real network devices.
  expect(
    await waitFor(() => used().filter((l) => /=0*f$/.test(l)).length >= 2, 20_000),
    `all cores: ${used().join(' ')}`
  ).toBe(true);
  await healthy('all cores');
  console.log(`PS1 all cores: ${used().join(' ')}; speed ${speed()}`);
  await pick('off', 'Off', '0');
  expect(await waitFor(() => used().length === 0, 20_000), `off: ${used().join(' ')}`).toBe(true);
  await healthy('off');
  console.log(`PS1 off: no core shares; speed ${speed()}`);
  await pick('auto', 'Automatic (recommended)', '1');
  expect(await waitFor(() => rps() === auto, 20_000), `automatic as at the start:\n${rps()}\nstart:\n${auto}`).toBe(
    true
  );
  await healthy('automatic');
  proof('PS1', 'All cores, Off and Automatic reach the kernel');
  proof('PS1', 'uplink, access point and Wi-Fi networks stay up at each change');
  expect(uciGet(GW, 'network.globals.packet_steering')).toBe('1');
  proof('PS1', 'Automatic gives back the start state');
});

test('@srch SRCH Search finds tabs and cards', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, GW);
  for (const [text, hash] of [
    ['Packet Steering', /packet-steering/],
    ['Internet status light', /led-config/],
    ['Wireless Backhaul', /mesh/]
  ] as const) {
    await page.keyboard.press('Control+k');
    await page.locator('.cmd-in input').fill(text);
    await page.locator('.cmd-item').filter({ hasText: text }).first().click({ timeout: 10_000 });
    await expect(page, text).toHaveURL(hash, { timeout: 20_000 });
    await expect(main(page).getByText(text).first()).toBeInViewport({ timeout: 20_000 });
  }
});
