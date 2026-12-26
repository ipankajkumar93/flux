import test from 'node:test';
import assert from 'node:assert/strict';
import { login, logout } from '../src/lib/ubus';
import { mockCall } from '../src/lib/mockUbus';
import { createMockRouter } from './helpers/mockRouter';
import {
  autoAuthenticateBeacons,
  getBeaconAuthState,
  invalidateBeaconSession,
  isBeaconTrusted,
  resetAllBeaconSessions,
  signInBeacon,
  signInBeaconWithGatewayPassword
} from '../src/lib/beaconSession';

// Regression (Phase 2, S-10 Critical, 2026-12-14): any LAN host announcing `_flux._tcp` with a
// role lands in the mesh node list, and opening Beacons/Updates/Audit replayed the Gateway's admin
// username + password to every listed node. The Gateway password may only go to a beacon the admin
// confirmed in this browser session (typed credentials or an explicit "use my Gateway password").
test('Gateway password is never sent to a beacon the admin has not confirmed', async () => {
  const loginsSentTo: { ip: string; password: string }[] = [];
  const router = createMockRouter({
    handlers: {
      'session.login': ({ username, password }: { username?: string; password?: string }) =>
        username === 'root' && password === 'gw-pass-1234!'
          ? { ubus_rpc_session: 'gw-sess-1', timeout: 1800, expires: 1800, acls: {}, data: { username: 'root' } }
          : { ubus_rpc_session: null },
      'session.destroy': () => ({}),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p: { ip?: string; body?: { params?: [unknown, unknown, unknown, { password?: string }?] } }) => {
        const params = p?.body?.params;
        if (params?.[1] === 'session' && params?.[2] === 'login') {
          loginsSentTo.push({ ip: String(p.ip), password: String(params[3]?.password) });
        }
        return mockCall('flux.ap', 'call', p);
      }
    }
  });
  resetAllBeaconSessions();
  try {
    await login('root', 'gw-pass-1234!');

    // A rogue announcer shows up in the node list: no login, no password sent.
    const res = await autoAuthenticateBeacons(['192.168.1.66']);
    assert.deepEqual(res.succeeded, []);
    assert.equal(res.failed[0]?.ip, '192.168.1.66');
    assert.match(res.failed[0]?.error ?? '', /sign in/i);
    assert.equal(loginsSentTo.length, 0, 'Gateway password must not leave for an unconfirmed node');
    assert.equal(isBeaconTrusted('192.168.1.66'), false);

    // Explicit consent for one beacon: sends the Gateway password to that IP only.
    await signInBeaconWithGatewayPassword('192.168.1.2');
    assert.equal(getBeaconAuthState('192.168.1.2').authenticated, true);
    assert.deepEqual(
      loginsSentTo.map((l) => l.ip),
      ['192.168.1.2']
    );
    assert.equal(isBeaconTrusted('192.168.1.2'), true);

    // A confirmed beacon re-authenticates silently after its session drops (e.g. reboot).
    invalidateBeaconSession('192.168.1.2');
    assert.deepEqual((await autoAuthenticateBeacons(['192.168.1.2', '192.168.1.66'])).succeeded, ['192.168.1.2']);
    assert.deepEqual([...new Set(loginsSentTo.map((l) => l.ip))], ['192.168.1.2']);

    // Typing credentials for a beacon also confirms it.
    await signInBeacon('192.168.1.3', 'root', 'gw-pass-1234!').catch(() => {});
    assert.equal(isBeaconTrusted('192.168.1.3'), getBeaconAuthState('192.168.1.3').authenticated);

    // Logout forgets every confirmation.
    await logout();
    assert.equal(isBeaconTrusted('192.168.1.2'), false);
  } finally {
    resetAllBeaconSessions();
    await logout().catch(() => {});
    router.restore();
  }
});
