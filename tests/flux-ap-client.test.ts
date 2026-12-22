import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createUbusClient, getVolatileAuthCreds, login, logout } from '../src/lib/ubus';
import { mockCall } from '../src/lib/mockUbus';
import {
  autoAuthenticateBeacons,
  getBeaconAuthState,
  getBeaconClient,
  invalidateBeaconSession,
  resetAllBeaconSessions,
  signInAllBeacons,
  signInBeacon,
  signOutBeacon,
  signInBeaconWithGatewayPassword,
  beaconAuthStates,
  setBeaconHttpAllowed
} from '../src/lib/beaconSession';
import { loadWireless } from '../src/lib/wireless';
import { loadLan } from '../src/lib/lan';
import { loadSystem, saveSystem, setPassword } from '../src/lib/system';
import { checkForUpdate, applyUpdate } from '../src/lib/update';
import { listPackages } from '../src/lib/software';
import { getBoard, getSysInfo } from '../src/lib/net';
import { createMockRouter, apCallBody } from './helpers/mockRouter';

test('flux.ap blocks loopback, metadata, WAN/public, and self IPs while relaying LAN beacon RPCs cleanly', () => {
  for (const bad of ['127.0.0.1', '169.254.169.254', '8.8.8.8', '192.168.1.1', '224.0.0.1', 'not-an-ip']) {
    const r = mockCall('flux.ap', 'call', { ip: bad, body: { jsonrpc: '2.0', id: 1, method: 'list', params: [] } }) as Record<string, unknown>;
    assert.equal(r.ok, false, `Expected SSRF block for ${bad}`);
  }
  const probeOk = mockCall('flux.ap', 'probe', { ip: '192.168.1.2' }) as Record<string, unknown>;
  assert.equal(probeOk.ok, true);
  assert.equal(probeOk.scheme, 'https');
  assert.equal(probeOk.tls, true);
});

test('createUbusClient & beaconSession isolate per-beacon memory sessions and parameterize lib modules', async () => {
  const router = createMockRouter({
    handlers: {
      'flux.ap.call': (p) => mockCall('flux.ap', 'call', p),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p)
    }
  });
  resetAllBeaconSessions();
  try {

  // Ensure Gateway mock state is separate from beacon 192.168.1.2 / 192.168.1.4
  const client = createUbusClient({ targetIp: '192.168.1.2' });
  await client.login('root', 'secret');
  assert.ok(client.getSession().includes('mockbeacon_192_168_1_2'));

  const [board, sys, lan, radios, sw] = await Promise.all([
    getBoard(client),
    getSysInfo(client),
    loadLan(client),
    loadWireless(client),
    listPackages(client)
  ]);
  assert.equal(board.hostname, 'office-beacon');
  assert.ok(sys.uptimeSec > 0);
  assert.equal(lan.ipaddr, '192.168.1.2');
  assert.equal(radios.length, 1);
  assert.equal(radios[0].ssids[0].ssid, 'Home-5G');
  assert.equal(sw.managed, true);

  // Check remote self-update on beacon 192.168.1.2 (v0.1.0-r1 -> v0.1.4-r1)
  const upd = await checkForUpdate(client);
  assert.equal(upd.items[0]?.to, '0.1.4-r1');
  await applyUpdate(upd, () => {}, client);
  const updAfter = await checkForUpdate(client);
  assert.equal(updAfter.items.length, 0);

  // Batch sign-in across multiple beacons without persisting secrets
  // 192.168.1.4 (garage-ap) has no HTTPS: it must not be signed in over HTTP without the opt-in.
  const batch = await signInAllBeacons(['192.168.1.2', '192.168.1.3', '192.168.1.4'], 'root', 'secret');
  assert.equal(batch.succeeded.length, 2);
  assert.equal(batch.failed.length, 1);
  assert.equal(batch.failed[0].ip, '192.168.1.4');
  assert.match(batch.failed[0].error, /no working HTTPS/);
  assert.equal(getBeaconAuthState('192.168.1.4').httpsRequired, true);
  setBeaconHttpAllowed('192.168.1.4', true);
  await signInBeacon('192.168.1.4', 'root', 'secret');
  assert.equal(getBeaconAuthState('192.168.1.4').authenticated, true);
  assert.equal(getBeaconAuthState('192.168.1.4').scheme, 'http');
  assert.equal(getBeaconAuthState('192.168.1.3').authenticated, true);
  assert.equal(Object.keys(get(beaconAuthStates)).length, 3);

  await signOutBeacon('192.168.1.3');
  assert.equal(getBeaconAuthState('192.168.1.3').authenticated, false);

  await signInBeacon('192.168.1.5', 'root', 'secret');
  assert.equal(getBeaconAuthState('192.168.1.5').scheme, 'https');
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});

test('Option A volatile auto-auth unlocks matching beacons, flags mismatch cleanly, wipes on logout, and Admin tab renames hostname', async () => {
  const rejectBeaconIp = '192.168.1.3';
  const router = createMockRouter({
    handlers: {
      'session.login': ({ username, password }) => {
        if (username !== 'root' || password !== 'gw-pass-1234!') return { ubus_rpc_session: null };
        return { ubus_rpc_session: 'gw-sess-1', timeout: 1800, expires: 1800, acls: {}, data: { username: 'root' } };
      },
      'session.destroy': () => ({}),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p: Record<string, unknown>) => {
        if (p?.ip === rejectBeaconIp && apCallBody(p).method === 'call' && apCallBody(p).params[1] === 'session' && apCallBody(p).params[2] === 'login') {
          return { ok: true, http_status: 200, response: { jsonrpc: '2.0', id: 1, error: { code: -32002, message: 'Access denied' } } };
        }
        return mockCall('flux.ap', 'call', p);
      }
    }
  });
  resetAllBeaconSessions();
  try {
    await login('root', 'gw-pass-1234!');
    assert.deepEqual(getVolatileAuthCreds(), { username: 'root', password: 'gw-pass-1234!' });

    // S-10: nothing is sent until the admin confirms a beacon. Confirming 192.168.1.2 with the Gateway
    // password works; 192.168.1.3 rejects it, stays unconfirmed and is flagged "sign in needed".
    await signInBeaconWithGatewayPassword('192.168.1.2');
    await assert.rejects(() => signInBeaconWithGatewayPassword('192.168.1.3'), /Invalid username or password/);
    const res1 = await autoAuthenticateBeacons(['192.168.1.2', '192.168.1.3']);
    assert.deepEqual(res1.succeeded, ['192.168.1.2']);
    assert.equal(res1.failed.length, 1);
    assert.equal(res1.failed[0].ip, '192.168.1.3');
    assert.match(getBeaconAuthState('192.168.1.3').lastError, /Sign in needed/);

    // Subsequent poll without forceRetry does NOT hammer rejected beacon again
    let loginCallsToRejected = 0;
    const origApCall = router.handlers['flux.ap.call'];
    router.handlers['flux.ap.call'] = (p: Record<string, unknown>, ctx) => {
      if (p?.ip === '192.168.1.3' && apCallBody(p).params[1] === 'session' && apCallBody(p).params[2] === 'login') loginCallsToRejected++;
      return origApCall?.(p, ctx);
    };
    const res2 = await autoAuthenticateBeacons(['192.168.1.2', '192.168.1.3']);
    assert.equal(loginCallsToRejected, 0);
    assert.deepEqual(res2.succeeded, ['192.168.1.2']);

    // Manage Beacon -> Admin: rename hostname & update login password on beacon 192.168.1.2
    const bClient = getBeaconClient('192.168.1.2');
    const sysCfg = await loadSystem(bClient);
    assert.equal(sysCfg.hostname, 'office-beacon');
    await saveSystem({ ...sysCfg, hostname: 'office-beacon-v2' }, bClient);
    const boardAfter = await getBoard(bClient);
    assert.equal(boardAfter.hostname, 'office-beacon-v2');
    await setPassword('NewBeaconPass!123', bClient);

    // Simulating a beacon reboot drops the token & allows Option A seamless re-auth without prompting
    invalidateBeaconSession('192.168.1.2');
    assert.equal(getBeaconAuthState('192.168.1.2').authenticated, false);
    const resReauth = await autoAuthenticateBeacons(['192.168.1.2']);
    assert.deepEqual(resReauth.succeeded, ['192.168.1.2']);
    assert.equal(getBeaconAuthState('192.168.1.2').authenticated, true);

    // Gateway logout wipes volatile creds and every cached beacon session
    await logout();
    assert.equal(getVolatileAuthCreds(), null);
    assert.equal(getBeaconAuthState('192.168.1.2').authenticated, false);
  } finally {
    resetAllBeaconSessions();
    await logout().catch(() => {});
    router.restore();
  }
});
