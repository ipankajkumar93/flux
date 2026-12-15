import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleDevice, loadParental } from '../src/lib/parental';
import { createMockRouter } from './helpers/mockRouter';

const MAC = 'AA:BB:CC:00:00:01';
type Rule = { name?: string; weekdays?: string; start_time?: string; stop_time?: string };

function rules(router: ReturnType<typeof createMockRouter>): Rule[] {
  return Object.values(router.uci.firewall ?? {}).filter((s: { '.type'?: string }) => s['.type'] === 'rule') as Rule[];
}

// Regression (Phase 3, C-61 High, 2026-12-15): the after-midnight part of an overnight schedule got the
// same weekdays as the evening part, so "Mon-Fri 22:00-07:00" blocked Monday morning (no Sunday night
// before it) and left Saturday morning open.
test('overnight schedule: the after-midnight part runs on the following days', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        wan: { '.type': 'zone', name: 'wan', network: ['wan'] },
        lan: { '.type': 'zone', name: 'lan', network: ['lan'] }
      }
    }
  });
  try {
    await scheduleDevice(MAC, 'Kid', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], '22:00', '07:00');
    const r = rules(router);
    const part1 = r.find((x) => x.name === 'Parental: Kid');
    const part2 = r.find((x) => x.name === 'Parental: Kid (part 2)');
    assert.equal(part1?.weekdays, 'Mon Tue Wed Thu Fri');
    assert.equal(part2?.weekdays, 'Tue Wed Thu Fri Sat');

    const back = (await loadParental())[MAC];
    assert.deepEqual(back?.days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], 'screen still shows the chosen evenings');

    router.uci.firewall = { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } };
    await scheduleDevice(MAC, 'Kid', ['Sun'], '23:00', '06:00');
    assert.equal(
      rules(router).find((x) => x.name === 'Parental: Kid (part 2)')?.weekdays,
      'Mon',
      'Sunday night wraps to Monday'
    );
  } finally {
    router.restore();
  }
});
