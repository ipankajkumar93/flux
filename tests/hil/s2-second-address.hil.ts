// MESH-09 (HW-71): an access point that also answers at a second LAN address is one router in Flux, not two.
import { test, expect } from '@playwright/test';
import { AP, GW, sh, trySh } from './lib/router';
import { proofBoth } from './lib/proof';
import { ON_AP } from './lib/dut';

test.skip(ON_AP, 'Looks at the Gateway');
const SECOND = '192.168.1.222';

test('@mutate @mesh9 MESH-09 An access point with a second LAN address is listed once, at its known address', async () => {
  test.setTimeout(200_000);
  const agents = () =>
    (
      JSON.parse(sh(GW, `ubus -t 30 call flux.mesh nodes '{"refresh":true}'`, 60_000)) as {
        nodes: { ip: string; role: string; online: boolean }[];
      }
    ).nodes.filter((n) => n.role === 'agent');
  const known = () => Object.keys(JSON.parse(sh(GW, 'cat /etc/flux/mesh-peers.json')) as object);
  const cache = known();
  expect(agents().map((n) => n.ip)).toEqual([AP]);
  sh(AP, `ip addr add ${SECOND}/24 dev br-lan`); // runtime only
  try {
    expect(trySh(GW, `ping -c2 -W2 ${SECOND} >/dev/null && echo ok`)).toBe('ok');
    trySh(AP, 'ubus call umdns reload; sleep 2');
    for (let i = 0; i < 4; i++) {
      const list = agents();
      console.log(`MESH-09 round ${i + 1}: ${JSON.stringify(list.map((n) => [n.ip, n.online]))}`);
      expect(list.map((n) => n.ip)).toEqual([AP]);
      expect(list[0]!.online).toBe(true);
      await new Promise((r) => setTimeout(r, 4000));
    }
    proofBoth('MESH-09', 'with a second LAN address it is listed once, at its known address');
    proofBoth('MESH-09', 'it is shown online');
  } finally {
    trySh(AP, `ip addr del ${SECOND}/24 dev br-lan; ubus call umdns reload; true`);
  }
  expect(
    agents().map((n) => n.ip),
    'and once without it'
  ).toEqual([AP]);
  expect(known()).toEqual(cache);
  proofBoth('MESH-09', 'without the second address: still once, nothing else remembered');
});
