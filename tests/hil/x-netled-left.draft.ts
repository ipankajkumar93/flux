// The internet status light after R2 left the mesh: NL3 (it was an Adopted AP) and NL5 (it was a Monitored AP). R2
// leaves through its own page, as a person does. Both routers are packed first and put back at the end.
import { expect, test } from '@playwright/test';
import { expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { AP, GW, sh, trySh, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { packRouter, unpackRouter } from './lib/wayBack';

test.beforeAll(() => expectColumn());
test.beforeEach(async () => {
  test.setTimeout(1_800_000);
  await packRouter(AP, 25);
  await packRouter(GW, 27);
});
test.afterEach(async () => {
  test.setTimeout(1_800_000);
  await unpackRouter(GW);
  await unpackRouter(AP);
  for (const ip of [GW, AP]) sh(ip, '/etc/init.d/flux-netled restart; true');
});

/** Colours of the status light that are lit or blink, e.g. "green blue". */
const lit = (ip: string) =>
  sh(
    ip,
    "for c in red green blue; do d=/sys/class/leds/$c:status; if grep -q '\\[timer\\]' $d/trigger || [ $(cat $d/brightness) != 0 ]; then echo $c; fi; done"
  ).replace(/\n/g, ' ');
const steady = async (ip: string, want: string, what: string) => {
  expect(await waitFor(() => lit(ip) === want, 90_000, 1500), `${what}: ${lit(ip)}`).toBe(true);
};
const set = (ip: string, colour: string, on = '1') =>
  sh(
    ip,
    `uci set flux.netled=netled; uci set flux.netled.enabled=${on}; uci set flux.netled.style=colour; uci set flux.netled.colour_online=${colour}; uci commit flux; /etc/init.d/flux-netled restart; true`
  );

test('@mutate @risky @nlleft NL3 NL5 R2 leaves the mesh: each router shows its own choice', async ({ page }) => {
  const mode = uciGet(AP, 'flux.mesh.mode');
  expect(['adopt', 'monitor'], 'R2 is in the mesh').toContain(mode);
  set(AP, 'cyan');
  set(GW, 'purple');
  await steady(GW, 'red blue', 'Gateway purple');
  await steady(AP, mode === 'adopt' ? 'red blue' : 'green blue', 'R2 in the mesh');

  await signIn(page, AP);
  await openRoute(page, 'mesh-wi-fi');
  await page.locator('.main').getByRole('button', { name: 'Leave Mesh' }).click();
  const leave = page.getByRole('dialog', { name: 'Leave the network?' });
  await leave.getByRole('button', { name: 'Leave network' }).click();
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.role') === 'standalone', 180_000, 3000), 'R2 left').toBe(true);
  await steady(AP, 'green blue', 'its own colour');
  set(GW, 'purple', '0');
  await page.waitForTimeout(75_000); // an Adopted AP would have followed twice by now
  expect(lit(AP), 'the Gateway decides no more').toBe('green blue');
  expect((JSON.parse(sh(AP, 'cat /tmp/flux-netled.json')) as { gateway: unknown }).gateway).toBeNull();
  expect(trySh(GW, 'pgrep -f "net-led.uc run"'), 'the Gateway keeps its own: off').toBeNull();
  expect(uciGet(GW, 'flux.netled.colour_online')).toBe('purple');
  if (mode === 'monitor') proof('NL5', 'after leaving the mesh both keep their own choice', 'Monitored AP');
  else
    for (const role of ['Gateway', 'Adopted AP'] as const)
      proof('NL3', 'R2 out of the mesh: it uses its own setting again', role);
});
