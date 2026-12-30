// WAN-12: a WAN interface of a type Flux does not offer (DS-Lite, MAP-E, made in LuCI) and a line with IPv6 only. The
// line itself is lib/ispLine.ts; the protocol packages are not needed for what the page shows and writes.
import { expect, test } from '@playwright/test';
import { ON_AP } from './lib/dut';
import { LINE, closeLine, openLine, resetLine, wanState } from './lib/ispLine';
import { proof } from './lib/proof';
import { GW, sh, waitFor } from './lib/router';
import { applyWan, connectionType, field, livePanel, openWan } from './lib/wanForm';

test.skip(ON_AP, 'Gateway row');
test.beforeAll(async () => {
  test.setTimeout(400_000);
  await openLine();
});
test.beforeEach(async () => {
  test.setTimeout(600_000);
  await resetLine();
});
test.afterAll(async () => {
  test.setTimeout(400_000);
  await closeLine();
});

const LUCI: Record<string, Record<string, string>> = {
  dslite: { proto: 'dslite', peeraddr: '2001:db8:ff::1', tunlink: 'wan6', encaplimit: 'ignore' },
  map: {
    proto: 'map',
    maptype: 'map-e',
    peeraddr: '2001:db8:ff::1',
    ipaddr: '192.0.2.0',
    ip4prefixlen: '24',
    ip6prefix: '2001:db8::',
    ip6prefixlen: '40',
    ealen: '16',
    psidlen: '8',
    offset: '4',
    tunlink: 'wan6'
  }
};
function luciMade(kind: string): void {
  const set = Object.entries(LUCI[kind]!).map(([k, v]) => `uci set network.wan.${k}='${v}'`);
  sh(
    GW,
    `uci delete network.wan; uci set network.wan=interface; ${set.join('; ')}; uci commit network; ubus call network reload`
  );
}
const options = () =>
  Object.fromEntries(
    sh(GW, "uci show network.wan | sed -n 's/^network\\.wan\\.//p'")
      .split('\n')
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^'|'$/g, '')])
  );

test('@mutate @wanother WAN-12 DS-Lite and MAP-E are shown with their own name', async ({ page }) => {
  for (const kind of Object.keys(LUCI)) {
    luciMade(kind);
    await openWan(page);
    await expect(connectionType(page)).toHaveValue(kind);
    await expect(connectionType(page).locator('option:checked')).toHaveText(
      new RegExp(kind === 'map' ? 'map' : 'ds-?lite', 'i')
    );
    await expect(livePanel(page)).not.toContainText('DHCP');
    expect(options(), 'looking changes nothing').toEqual(LUCI[kind]);
  }
  proof('WAN-12', 'an interface of another type (ds-lite, map-e) made in LuCI is shown with its own name, not as DHCP');
});

test('@mutate @wanother WAN-12 Saving another field keeps every option of such an interface', async ({ page }) => {
  for (const kind of Object.keys(LUCI)) {
    luciMade(kind);
    await openWan(page);
    await field(page, 'MTU').fill('1400');
    await applyWan(page);
    expect(options(), kind).toEqual({ ...LUCI[kind], mtu: '1400' });
  }
  proof('WAN-12', 'saving another field of the page keeps type and options of that interface');
});

test('@mutate @wanother WAN-12 A line with IPv6 only', async ({ page }) => {
  sh(
    GW,
    `uci delete network.wan; uci set network.wan=interface; uci set network.wan.proto=static; uci set network.wan.device='${LINE}'
uci set network.wan.ip6addr='2001:db8:aa::2/64'; uci set network.wan.ip6gw='2001:db8:aa::1'; uci commit network; ubus call network reload`
  );
  expect(await waitFor(() => wanState().up, 30_000), 'the line is up').toBe(true);
  expect(wanState().address, 'without an IPv4 address').toBe('');
  await openWan(page);
  await expect(livePanel(page)).toContainText('Connected', { timeout: 30_000 });
  await expect(livePanel(page)).toContainText(/no IPv4|IPv6 only|only IPv6/i);
  await expect(page.locator('.toast-error, .main .load-error')).toHaveCount(0);
  proof('WAN-12', 'an IPv6-only line: the page says that there is no IPv4 address instead of an error');
});
