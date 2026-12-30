// Upgrade Firmware with files the router must refuse (FIRM-07) and an upload that breaks off (FIRM-10). Nothing is ever
// flashed. Real files, named by the tester: HIL_FW_IMG this router's sysupgrade image, HIL_FW_OTHER the one of another
// model, HIL_FW_FACTORY this router's factory image.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { ON_AP } from './lib/dut';
import { firmwareImage } from './lib/firmware';
import { proof } from './lib/proof';
import { GW, changedConfigs, configSnapshot, sh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway row');
const main = (page: Page) => page.locator('.main');
const named = (env: string): string => {
  const file = process.env[env] ?? '';
  if (!existsSync(file)) throw new Error(`${env} must name an image file (see the head of this test)`);
  return file;
};
const boot = () => sh(GW, 'cat /proc/sys/kernel/random/boot_id');
const inMemory = () => sh(GW, 'ls /tmp/firmware.bin 2>/dev/null; pgrep -f "[c]gi-upload"; true');
const usedKb = () => Number(sh(GW, "df -k /tmp | tail -1 | awk '{print $3}'"));
let dir = '';
let configs: Record<string, string>;
let boot0 = '';

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hil-fw-'));
  configs = configSnapshot(GW);
  boot0 = boot();
  expect(inMemory(), 'no image is there').toBe('');
});
test.afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  sh(GW, 'rm -f /tmp/firmware.bin');
  expect(boot(), 'the router did not restart').toBe(boot0);
  expect(changedConfigs(configs, configSnapshot(GW))).toEqual([]);
  expect(uciChanges(GW)).toBe('');
});

async function choose(page: Page, file: string): Promise<void> {
  await main(page).getByLabel('Firmware image').setInputFiles(file);
  await main(page).getByRole('button', { name: 'Upload & verify' }).click();
}

test('@mutate @fwbad FIRM-07 wrong images are refused', async ({ page }) => {
  test.setTimeout(1_200_000);
  const cut = join(dir, 'cut.bin');
  const text = join(dir, 'letter.bin');
  const image = firmwareImage().bytes;
  writeFileSync(cut, image.subarray(0, image.length >> 1));
  writeFileSync(text, 'This is a letter and no firmware.\n'.repeat(50));
  const all = {
    'another model': named('HIL_FW_OTHER'),
    'factory image': named('HIL_FW_FACTORY'),
    'cut file': cut,
    'text file': text
  };
  await signIn(page, GW);
  await openRoute(page, 'firmware-backup');
  const reply: string[] = [];
  page.on('response', async (r) => {
    if ((r.request().postData() ?? '').includes('upgrade_test')) reply.push(await r.text());
  });
  for (const [what, file] of Object.entries(all)) {
    reply.length = 0;
    await choose(page, file);
    const other = main(page).getByRole('button', { name: 'Choose another file' });
    await expect(other, what).toBeVisible({ timeout: 300_000 });
    // The words on the page are the router's: they are in the answer of its own check.
    const words = reply.join(' ').replace(/\\n|\\t|\s+/g, ' ');
    const shown = (
      await main(page).locator('.panel').filter({ hasText: 'Upgrade Firmware' }).last().innerText()
    ).replace(/\s+/g, ' ');
    const said = [...words.matchAll(/"stderr":\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.trim()).join(' ');
    expect(said.length, `${what}: the router gives a reason`).toBeGreaterThan(5);
    const first = said.split(/(?<=\.) /)[0]!.slice(0, 60);
    console.log(`FIRM-07 ${what}: ${said.slice(0, 200)}`);
    expect(shown, what).toContain(first);
    await expect(main(page).getByRole('button', { name: /Flash now/ }), what).toHaveCount(0);
    expect(await waitFor(() => inMemory() === '', 30_000), `${what}: gone from memory`).toBe(true);
    await other.click();
    await expect(main(page).getByRole('button', { name: 'Upload & verify' })).toBeVisible();
  }
  expect(boot()).toBe(boot0);
  proof(
    'FIRM-07',
    "an image of another model, a factory image and a cut file are refused with the router's own reason"
  );
  proof('FIRM-07', 'no Flash button for any of them');
  proof('FIRM-07', "the refused file is gone from the router's memory");
  proof('FIRM-07', 'a text file is refused the same way');
});

test('@mutate @fwbad FIRM-10 the connection is lost in the middle of the upload', async ({ page, context }) => {
  test.setTimeout(900_000);
  const { path } = firmwareImage();
  await signIn(page, GW);
  await openRoute(page, 'firmware-backup');
  const used = usedKb();
  const net = await context.newCDPSession(page);
  const speed = (offline: boolean, up: number) =>
    net.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: up });
  await net.send('Network.enable');
  await speed(false, 400 * 1024); // slow enough to be cut in the middle
  await choose(page, path);
  expect(
    await waitFor(() => usedKb() > used + 1024 || inMemory() !== '', 60_000, 1000),
    'the router is receiving'
  ).toBe(true);
  await page.waitForTimeout(4000);
  await expect(main(page).getByRole('button', { name: 'Uploading & checking…' }), 'not through yet').toBeVisible();
  await speed(true, 0);
  await expect(main(page).getByText('Upload failed. Check the file and try again.')).toBeVisible({ timeout: 120_000 });
  await expect(main(page).getByRole('button', { name: /Flash now/ })).toHaveCount(0);
  await speed(false, -1);
  expect(boot()).toBe(boot0);
  expect(changedConfigs(configs, configSnapshot(GW))).toEqual([]);
  expect(sh(GW, 'ubus call system board >/dev/null && echo up')).toBe('up');
  proof('FIRM-10', 'an upload cut in the middle leaves the router running and unchanged');

  await main(page).getByRole('button', { name: 'Choose another file' }).click();
  expect(
    await waitFor(() => inMemory() === '' && usedKb() < used + 512, 90_000),
    `memory after Cancel: ${usedKb()} KB, was ${used} KB`
  ).toBe(true);
  await choose(page, path);
  const flash = main(page).getByRole('button', { name: /Flash now/ });
  await expect(flash, 'the second try works').toBeVisible({ timeout: 300_000 });
  proof('FIRM-10', 'the page says that the upload failed and can be tried again');
  await main(page).getByRole('button', { name: 'Cancel' }).click();
  expect(await waitFor(() => inMemory() === '' && usedKb() < used + 512, 90_000)).toBe(true);
  proof('FIRM-10', 'no part of the image stays in memory after the next upload or Cancel');
});
