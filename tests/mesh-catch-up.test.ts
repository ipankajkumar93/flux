// WIFI-13: an access point that was away while a Wi-Fi change was kept gets it when it is back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { mockCall } from '../src/lib/mockUbus';
import { resetAllBeaconSessions, signInBeacon } from '../src/lib/beaconSession';
import { confirmState } from '../src/lib/confirm';
import { catchUpMissedSyncs } from '../src/lib/meshCatchUp';
import {
  clearBeaconOutOfSync,
  forgetMissedSync,
  meshSyncState,
  missedSyncs,
  readGatewayMainWifiProfile,
  syncSingleAdoptedBeacon
} from '../src/lib/meshSync';
import { createMockRouter } from './helpers/mockRouter';

const AP = '192.168.1.2';
interface Ap {
  away: boolean;
  rev: string;
  mode: string;
  sent: number;
  refuse: boolean;
  expired: boolean;
}

async function withAp(fn: (ap: Ap, gwRev: string) => Promise<void>, changes: Record<string, unknown[][]> = {}) {
  const ap: Ap = { away: false, rev: 'old', mode: 'adopt', sent: 0, refuse: false, expired: false };
  const router = createMockRouter({
    changes,
    uci: {
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', country: 'IN' },
        a: {
          '.type': 'wifi-iface',
          device: 'radio0',
          mode: 'ap',
          network: 'lan',
          ssid: 'Home',
          encryption: 'psk2',
          key: 'Secret123!'
        }
      }
    },
    handlers: {
      'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux', profile_rev: 'rev-gw' }),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p: { body?: { id?: number; params?: unknown[] } }) => {
        if (ap.away) return { ok: false, error: `Beacon ${AP} unreachable` };
        const [, obj, method, args] = (p?.body?.params ?? []) as [
          unknown,
          string,
          string,
          { payload?: { profile_rev?: string } }
        ];
        const reply = (...result: unknown[]) => ({
          ok: true,
          scheme: 'https',
          response: { jsonrpc: '2.0', id: p?.body?.id ?? 1, result }
        });
        if (obj === 'session' && method === 'login') ap.expired = false;
        else if (ap.expired) return reply(6);
        if (obj === 'flux.mesh' && method === 'sync_wifi') {
          ap.sent++;
          if (ap.refuse) return reply(0, { ok: false, message: 'refused' });
          ap.rev = args.payload?.profile_rev ?? '';
          return reply(0, { ok: true });
        }
        if (obj === 'flux.mesh' && method === 'status')
          return reply(0, { role: 'agent', mode: ap.mode, profile_rev: ap.rev });
        return mockCall('flux.ap', 'call', p as Record<string, unknown>);
      }
    }
  });
  resetAllBeaconSessions();
  try {
    await signInBeacon(AP, 'root', 'secret');
    const gwRev = (await readGatewayMainWifiProfile()).profileRev;
    ap.away = true;
    assert.equal((await syncSingleAdoptedBeacon(AP)).ok, false);
    assert.deepEqual(get(missedSyncs), [AP], 'it did not answer: remembered');
    await fn(ap, gwRev);
  } finally {
    clearBeaconOutOfSync(AP);
    resetAllBeaconSessions();
    router.restore();
  }
}
const isOut = () => get(meshSyncState).outOfSyncIps.includes(AP);

test('WIFI-13: still away = nothing sent and still out of sync; back = synced once', () =>
  withAp(async (ap, gwRev) => {
    await catchUpMissedSyncs();
    assert.equal(ap.sent, 0);
    assert.ok(isOut());
    ap.away = false;
    await catchUpMissedSyncs();
    assert.equal(ap.sent, 1);
    assert.equal(ap.rev, gwRev);
    assert.ok(!isOut());
    assert.deepEqual(get(missedSyncs), []);
    await catchUpMissedSyncs();
    assert.equal(ap.sent, 1, 'not again');
  }));

test('WIFI-13: it restarted, so its session is gone: signed in again with the login that worked', () =>
  withAp(async (ap, gwRev) => {
    ap.away = false;
    ap.expired = true;
    await catchUpMissedSyncs();
    assert.equal(ap.rev, gwRev);
  }));

test('WIFI-13: only the answer was lost = nothing is sent again', () =>
  withAp(async (ap, gwRev) => {
    ap.away = false;
    ap.rev = gwRev;
    await catchUpMissedSyncs();
    assert.equal(ap.sent, 0);
    assert.ok(!isOut());
  }));

test('WIFI-13: a router that is no Adopted AP any more gets nothing', () =>
  withAp(async (ap) => {
    ap.away = false;
    ap.mode = 'monitor';
    await catchUpMissedSyncs();
    assert.equal(ap.sent, 0);
    assert.deepEqual(get(missedSyncs), []);
  }));

test('WIFI-13: a refusal is not repeated for ever', () =>
  withAp(async (ap) => {
    ap.away = false;
    ap.refuse = true;
    for (let i = 0; i < 6; i++) await catchUpMissedSyncs();
    assert.equal(ap.sent, 3);
    assert.ok(isOut(), 'still shown as out of sync');
  }));

test('WIFI-13: nothing is sent while a countdown runs', () =>
  withAp(async (ap) => {
    ap.away = false;
    const idle = get(confirmState);
    confirmState.set({ ...idle, active: true });
    try {
      await catchUpMissedSyncs();
      assert.equal(ap.sent, 0);
    } finally {
      confirmState.set(idle);
    }
    await catchUpMissedSyncs();
    assert.equal(ap.sent, 1);
  }));

test('WIFI-13: nothing is sent while Wi-Fi changes wait on the Gateway', () =>
  withAp(
    async (ap) => {
      ap.away = false;
      await catchUpMissedSyncs();
      assert.equal(ap.sent, 0);
      assert.deepEqual(get(missedSyncs), [AP]);
      forgetMissedSync(AP);
    },
    { wireless: [['set', 'a', 'key', 'x']] }
  ));
