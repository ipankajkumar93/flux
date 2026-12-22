// Beacon (AP) sessions kept in sessionStorage: restored on load, garbage ignored, and nothing breaks
// when storage is missing or refuses writes (private windows, embedded views). Own process: the
// restore runs at module load, so storage is filled before the import.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureBrowserShims } from './helpers/mockRouter';

const store = new Map<string, string>([
  [
    'flux-beacon-sessions',
    JSON.stringify({
      '192.168.1.2': { token: 'a'.repeat(32), readOnly: true, scheme: 'https', username: 'admin' },
      '192.168.1.3': { token: 'not-a-session-token' },
      '192.168.1.6': { token: 'c'.repeat(32) },
      '192.168.1.4': null
    })
  ],
  ['flux-beacon-allow-http', '{"192.168.1.2":true}'],
  ['flux-beacon-trusted', '[not json']
]);
let refuseWrites = false;
const fakeStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (refuseWrites) throw new Error('QuotaExceededError');
    store.set(k, v);
  },
  removeItem: (k: string) => {
    if (refuseWrites) throw new Error('QuotaExceededError');
    store.delete(k);
  }
};
Object.assign(globalThis, { sessionStorage: fakeStorage });
ensureBrowserShims();

const bs = await import('../src/lib/beaconSession');
/** ubus's anonymous session id: what a client without a sign-in sends. */
const NO_SESSION = '0'.repeat(32);

test('a stored session restores only with a well-formed token', () => {
  assert.deepEqual(bs.getBeaconAuthState('192.168.1.2'), {
    ip: '192.168.1.2',
    authenticated: true,
    readOnly: true,
    scheme: 'https',
    username: 'admin',
    lastError: ''
  });
  assert.equal(bs.getBeaconAuthState('192.168.1.3').authenticated, false);
  const bare = bs.getBeaconAuthState('192.168.1.6');
  assert.deepEqual(
    [bare.authenticated, bare.readOnly, bare.scheme, bare.username],
    [true, false, '', 'root'],
    'missing fields get safe defaults'
  );
  assert.equal(bs.getBeaconAuthState('192.168.1.4').authenticated, false);
});

test('a restored beacon counts as signed in without a new login; its client reuses the token', async () => {
  const r = await bs.signInAllBeacons(['192.168.1.2'], 'root', 'unused');
  assert.deepEqual(r, { succeeded: ['192.168.1.2'], failed: [] });
  assert.equal(bs.getBeaconClient('192.168.1.2').getSession(), 'a'.repeat(32));
});

test('garbage in storage reads as empty: a non-list opt-in, an unreadable trust list, a null session map', () => {
  assert.equal(bs.isBeaconHttpAllowed('192.168.1.2'), false);
  assert.equal(bs.isBeaconTrusted('192.168.1.2'), false);
  store.set('flux-beacon-sessions', 'null');
  assert.equal(bs.getBeaconClient('192.168.1.20').getSession(), NO_SESSION);
  store.set('flux-beacon-sessions', '{broken');
  assert.equal(bs.getBeaconClient('192.168.1.21').getSession(), NO_SESSION);
});

test('storage that refuses writes, or no storage at all, never throws', async () => {
  refuseWrites = true;
  try {
    bs.setBeaconHttpAllowed('192.168.1.5', true);
    bs.resetAllBeaconSessions();
  } finally {
    refuseWrites = false;
  }
  Reflect.deleteProperty(globalThis, 'sessionStorage');
  try {
    assert.equal(bs.isBeaconHttpAllowed('192.168.1.5'), false);
    bs.setBeaconHttpAllowed('192.168.1.5', true);
    assert.equal(bs.getBeaconClient('192.168.1.22').getSession(), NO_SESSION);
    bs.resetAllBeaconSessions();
  } finally {
    Object.assign(globalThis, { sessionStorage: fakeStorage });
  }
  // Not signed in to the Gateway in this tab: there is no password to reuse.
  await assert.rejects(() => bs.signInBeaconWithGatewayPassword('192.168.1.2'));
});
