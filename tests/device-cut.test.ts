// HW-75: Pause, Block and Schedule must stop connections that are already open, at once and in both directions.
// The rules themselves run for real in scripts/test/device-cut-checks.sh (OpenWrt container) and on hardware
// (@parmore PAR-08, @cutnow); here: what Flux writes around them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FW_RULES_ERR_PATH } from '../src/lib/bandwidth';
import { setBlocked } from '../src/lib/devices';
import { clearDevice, loadParental, pauseDevice, scheduleDevice } from '../src/lib/parental';
import { pausePerson, saveBedtime } from '../src/lib/people';
import { TZWATCH_CRON_LINE } from '../src/lib/scheduleWatch';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const MAC = 'AA:BB:CC:DD:EE:01';
const CRON = '/etc/crontabs/root';

function cutRouter(opts: { cron?: string; err?: string } = {}) {
  const state = { cron: opts.cron ?? '', writes: 0 };
  const router = createMockRouter({
    uci: { firewall: {}, flux: { p_a: { '.type': 'person', name: 'Ana', mac: [MAC] } } },
    handlers: {
      'file.read': (p) => {
        if (p.path === CRON) return { data: state.cron };
        return { data: p.path === FW_RULES_ERR_PATH ? (opts.err ?? '') : '' };
      },
      'file.write': (p) => {
        if (p.path === CRON) {
          state.cron = String(p.data);
          state.writes++;
        }
        return {};
      }
    }
  });
  return { router, state };
}

test('Pause and Block register the include that cuts open connections', async () => {
  for (const change of [() => pauseDevice(MAC, 'Tab'), () => setBlocked(MAC, 'Tab', true, null)]) {
    const { router } = cutRouter();
    try {
      await change();
      assert.equal(router.uci.firewall?.flux_fw?.path, '/usr/share/flux/fw-include.sh');
    } finally {
      router.restore();
    }
  }
});

test('a Pause whose cut rules did not load is not reported as done', async () => {
  const { router } = cutRouter({ err: 'nft rejected the rules (exit 1)' });
  try {
    await assert.rejects(() => pauseDevice(MAC, 'Tab'), /could not load the Flux rules: nft rejected/);
  } finally {
    router.restore();
  }
});

test('a device schedule has the watcher; it stays while a bedtime needs it and goes with the last one', async () => {
  const { router, state } = cutRouter({
    cron: '0 3 * * * /bin/true # mine\n*/5 * * * * /usr/libexec/flux/tz-watch # flux-tzwatch\n'
  });
  try {
    await scheduleDevice(MAC, 'Tab', ['Mon'], '21:00', '07:00');
    assert.deepEqual(
      state.cron.trim().split('\n'),
      ['0 3 * * * /bin/true # mine', TZWATCH_CRON_LINE],
      'old line replaced'
    );
    await saveBedtime('p_a', { enabled: true, days: ['mon'], from: '21:00', to: '07:00' });
    assert.equal(state.writes, 1, 'already right: crontab untouched');
    await saveBedtime('p_a', { enabled: false, days: ['mon'], from: '21:00', to: '07:00' });
    assert.ok(state.cron.includes(TZWATCH_CRON_LINE), 'the device schedule still needs it');
    await clearDevice((await loadParental())[MAC]!.ids);
    assert.equal(state.cron, '0 3 * * * /bin/true # mine\n');
  } finally {
    router.restore();
  }
});

test('fw-rules.uc: both directions, before fw4, exactly the rules Flux writes', () => {
  const uc = readFileSync('openwrt/files/usr/libexec/flux/fw-rules.uc', 'utf8');
  assert.match(uc, /meta l4proto tcp reject with tcp reset/);
  assert.match(uc, /ip daddr @cut4_\$\{id\}/);
  assert.match(uc, /ip6 daddr @cut6_\$\{id\}/);
  assert.match(uc, /if \(from >= to\) continue;/, 'a backwards range would make nft refuse the whole table');
  const code = uc.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /fw4 (zone|device|network)/, 'fw4 holds its lock while it runs its includes');
  const upgrade = readFileSync('openwrt/files/etc/uci-defaults/90-flux', 'utf8');
  assert.ok(upgrade.includes(`echo '${TZWATCH_CRON_LINE}'`), 'schedules of an older version get the watcher');
});

test("a person's pause reloads the firewall before the change is confirmed, and again when it is not kept", async () => {
  const order = (calls: { object: string; method: string; params: Record<string, unknown> }[]) =>
    calls
      .map((c) => {
        const what = JSON.stringify(c.params);
        if (what.includes('/etc/init.d/firewall') && what.includes('reload')) return 'reload';
        return c.object === 'uci' && ['apply', 'confirm', 'rollback'].includes(c.method) ? c.method : '';
      })
      .filter(Boolean);
  const kept = cutRouter();
  try {
    await pausePerson('p_a', 'forever');
    assert.deepEqual(order(kept.router.calls), ['apply', 'reload', 'confirm']);
  } finally {
    kept.router.restore();
  }
  const lost = createMockRouter({
    uci: { firewall: {}, flux: { p_a: { '.type': 'person', name: 'Ana', mac: [MAC] } } },
    handlers: { 'uci.confirm': () => ubusError(5) }
  });
  try {
    await assert.rejects(() => pausePerson('p_a', 'forever'));
    assert.equal(order(lost.calls).filter((c) => c === 'reload').length, 2, 'the rules follow the restored settings');
  } finally {
    lost.restore();
  }
});
