// HW-137: the router remembers names, so a name that resolves does not prove that the internet answers (DOC-01).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routerProbes } from '../src/lib/connectionCheck';
import { DIAG_TARGETS } from '../src/lib/defaults';
import { runChecks } from '../src/lib/doctorChecks';
import { createMockRouter } from './helpers/mockRouter';

const wanUp = {
  interface: [
    {
      interface: 'wan',
      up: true,
      proto: 'dhcp',
      l3_device: 'eth1',
      'ipv4-address': [{ address: '203.0.113.9', mask: 24 }],
      route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1' }],
      'dns-server': ['203.0.113.1']
    }
  ]
};
/** `line`: does the internet answer; `ping`: does a ping get through. openwrt.org is always in the memory. */
function router(line: boolean, ping: boolean) {
  const asked: string[] = [];
  const mock = createMockRouter({
    handlers: { 'network.interface.dump': () => wanUp },
    execHandlers: [
      { match: (c) => c.endsWith('ping'), reply: () => ({ code: ping ? 0 : 1, stdout: '' }) },
      {
        match: (c) => c.endsWith('nslookup'),
        reply: (_c, params) => {
          const name = params.at(-1)!;
          asked.push(name);
          if (name === DIAG_TARGETS.host) return { code: 0, stdout: 'Address: 1.2.3.4' };
          return { code: 1, stdout: line ? `** server can't find ${name}: NXDOMAIN` : ';; connection timed out' };
        }
      }
    ]
  });
  return { asked, restore: () => mock.restore() };
}
const wanLine = async () => (await runChecks({ allowPublicIpLookup: false })).find((f) => f.id === 'wan')!;

test('a remembered name does not make a dead line healthy', async () => {
  const r = router(false, false);
  try {
    const f = await wanLine();
    assert.equal(f.severity, 'crit');
    assert.match(f.title, /does not answer/);
    assert.equal(r.asked.length, 2, 'asked for a name nobody knows');
    assert.notEqual(r.asked[1], DIAG_TARGETS.host);
  } finally {
    r.restore();
  }
});
test('a line that answers is healthy, also when it does not let a ping through', async () => {
  for (const ping of [true, false]) {
    const r = router(true, ping);
    try {
      assert.equal((await wanLine()).severity, 'ok', `ping ${ping}`);
      if (!ping) assert.equal(await routerProbes().answersNow(), true);
    } finally {
      r.restore();
    }
  }
});
