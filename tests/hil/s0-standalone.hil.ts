// S0-R: every page of both routers opens without errors, fits at 1440 and 375 px, and looking changes nothing.
// S0-ID: the Overview shows the router's own release and internet address.
import { expect, test } from '@playwright/test';
import { ON_AP } from './lib/dut';
import { proof } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, ubus, uciChanges } from './lib/router';
import { signIn } from './lib/ui';
import { sweepRoutes } from './lib/sweep';

test.skip(ON_AP, 'one run looks at both routers');

test('@s0 S0-R every page of both routers, wide and narrow', async ({ browser }, info) => {
  test.skip(info.project.name !== 'desktop', 'sets both sizes itself');
  test.setTimeout(2_400_000);
  const errors: string[] = [];
  const wide: string[] = [];
  const before = { [GW]: configSnapshot(GW), [AP]: configSnapshot(AP) };
  for (const ip of [GW, AP])
    for (const width of [1440, 375]) {
      const phone = width === 375 ? { isMobile: true, hasTouch: true } : {};
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 850 }, ...phone });
      const page = await ctx.newPage();
      await signIn(page, ip);
      const { problems, text } = await sweepRoutes(page);
      for (const p of problems) (p.includes('scrolls sideways') ? wide : errors).push(`${ip} at ${width}: ${p}`);
      for (const [id, t] of Object.entries(text))
        if (t.trim() === '') errors.push(`${ip} at ${width}: #${id} is empty`);
      await ctx.close();
    }
  for (const ip of [GW, AP]) {
    expect(uciChanges(ip), `nothing staged on ${ip}`).toBe('');
    expect(changedConfigs(before[ip]!, configSnapshot(ip)), `/etc/config of ${ip}`).toEqual([]);
  }
  proof('S0-R', 'looking at every page writes nothing: /etc/config unchanged, nothing staged');
  expect.soft(wide).toEqual([]);
  if (!wide.length) proof('S0-R', 'no page scrolls sideways at 1440 and 375 px');
  expect(errors).toEqual([]);
  proof(
    'S0-R',
    'every page opens at 1440 and 375 px without an error on the page, in the console, in the network or from the router'
  );
});

test('@s0 S0-ID the Overview names the release and the internet address', async ({ page }) => {
  for (const ip of [GW, AP]) {
    const board = ubus<{ release: { version: string } }>(ip, 'system', 'board');
    type Net = {
      up: boolean;
      route?: { target: string; mask: number }[];
      'ipv4-address'?: { address: string }[];
    };
    const wan = ubus<{ interface: Net[] }>(ip, 'network.interface', 'dump').interface.find(
      (i) => i.up && i.route?.some((r) => r.target === '0.0.0.0' && r.mask === 0)
    );
    const address = wan?.['ipv4-address']?.[0]?.address ?? '';
    expect(address, `${ip} has a default route`).not.toBe('');
    await signIn(page, ip, 'overview');
    await expect(page.locator('.main')).toContainText(board.release.version, { timeout: 20_000 });
    await expect(page.locator('.main')).toContainText(address);
  }
  proof('S0-ID', "the firmware shown is the router's own release");
  proof('S0-ID', 'the internet address shown is the one of the default route');
});
