// S0: both routers standalone (before any join). Every route opens on the real router without errors,
// fits the width, and only browsing changes nothing on the router (no /etc/config edits, nothing staged).
import { test, expect } from '@playwright/test';
import { GW, AP, configSnapshot, changedConfigs, uciChanges, uciGet, ubus } from './lib/router';
import { signIn, openRoute, watchErrors, sidewaysOverflow } from './lib/ui';
import { ALL_ROUTES } from './lib/routes';

for (const ip of [GW, AP]) {
  test(`@s0 ${ip}: every route opens without errors, fits, and browsing writes nothing`, async ({ page }) => {
    test.setTimeout(900_000);
    expect(uciGet(ip, 'flux.mesh.role'), 'lab precondition: standalone').toBe('standalone');
    const before = configSnapshot(ip);
    const errors = watchErrors(page);
    await signIn(page, ip);
    const problems: string[] = [];
    for (const id of ALL_ROUTES) {
      const mark = errors.length;
      await openRoute(page, id);
      await page.waitForTimeout(1500);
      const over = await sidewaysOverflow(page);
      if (over > 1) problems.push(`#${id}: scrolls sideways by ${over}px`);
      for (const e of errors.slice(mark)) problems.push(`#${id}: ${e}`);
    }
    expect(uciChanges(ip), 'browsing left staged UCI changes').toBe('');
    expect(changedConfigs(before, configSnapshot(ip)), 'browsing changed /etc/config').toEqual([]);
    expect(problems).toEqual([]);
  });

  test(`@s0 ${ip}: Overview shows the router's real identity`, async ({ page }) => {
    const board = ubus<{ release: { version: string } }>(ip, 'system', 'board');
    // The interface with the IPv4 default route is the WAN Flux must show (here: a Wi-Fi uplink, wwan).
    const dump = ubus<{ interface: { up: boolean; route?: { target: string; mask: number }[]; 'ipv4-address'?: { address: string }[] }[] }>(ip, 'network.interface', 'dump');
    const wan = dump.interface.find((i) => i.up && i.route?.some((r) => r.target === '0.0.0.0' && r.mask === 0));
    const wanIp = wan?.['ipv4-address']?.[0]?.address ?? '';
    expect(wanIp, 'router has an IPv4 default route').not.toBe('');
    await signIn(page, ip, 'overview');
    const main = page.locator('.main');
    await expect(main).toContainText(board.release.version, { timeout: 20_000 });
    await expect(main).toContainText(wanIp);
  });
}
