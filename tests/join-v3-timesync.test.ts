import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBeaconIpConflict,
  computeProfileRev,
  decryptJoinV3,
  encryptJoinV3,
  isValidPairingPin,
  pickNextFreeMeshIp,
  type JoinV3Payload
} from '../src/lib/meshCrypto';
import {
  classifyJoinTimeError,
  ensureRouterClockSynced,
  formatClockOffset,
  readRouterTimeState,
  configureBeaconTimeAndCountry
} from '../src/lib/timeSync';
import { createMockRouter } from './helpers/mockRouter';

test('meshCrypto Join v3 enforces 8-digit PIN, rotates ciphertext every 30s, rejects tampering/expiry, and resolves IP conflicts', () => {
  assert.equal(isValidPairingPin('48291037'), true);
  assert.equal(isValidPairingPin('1234567'), false);
  assert.equal(isValidPairingPin('1234abcd'), false);

  const now = 1_796_886_000;
  const payload: JoinV3Payload = {
    v: 3,
    mesh_id: 'flux',
    main_ip: '192.168.1.1',
    mask: '255.255.255.0',
    gw_ip: '192.168.1.1',
    country: 'IN',
    zonename: 'Asia/Kolkata',
    timezone: 'IST-5:30',
    ntp_server_ready: true,
    profile_rev: computeProfileRev('IN', [
      { ssid: 'Home-5G', enc: 'sae-mixed', key: 'StrongPass12!', roaming: true },
      { ssid: 'Home-2.4G', enc: 'sae-mixed', key: 'StrongPass12!', roaming: true }
    ]),
    used_ips: ['192.168.1.1', '192.168.1.2'],
    ssids: [
      { ssid: 'Home-5G', enc: 'sae-mixed', key: 'StrongPass12!', hidden: false, isolate: false, roaming: true },
      { ssid: 'Home-2.4G', enc: 'sae-mixed', key: 'StrongPass12!', hidden: false, isolate: false, roaming: true }
    ],
    iat: now,
    nonce: 'abcdef0123456789'
  };

  const c1 = encryptJoinV3(payload, '48291037', '00112233445566778899aabbccddeeff');
  const c2 = encryptJoinV3({ ...payload, iat: now + 30 }, '48291037', 'ffeeddccbbaa99887766554433221100');
  assert.ok(c1.startsWith('FM3.'));
  assert.notEqual(c1, c2);

  // Both rotated codes decrypt within 10 minutes with the same PIN
  const d1 = decryptJoinV3(c1, '48291037', now + 590);
  const d2 = decryptJoinV3(c2, '48291037', now + 590);
  assert.equal(d1.ok, true);
  assert.equal(d2.ok, true);
  assert.equal(d1.payload?.ssids.length, 2);
  assert.equal(d1.payload?.country, 'IN');
  assert.equal(d1.payload?.zonename, 'Asia/Kolkata');

  // Wrong PIN rejected
  const wrongPin = decryptJoinV3(c1, '11112222', now + 10);
  assert.equal(wrongPin.ok, false);
  assert.equal(wrongPin.error, 'pin');

  // Tampered envelope rejected
  const tampered = c1.slice(0, -4) + 'AAAA';
  assert.equal(decryptJoinV3(tampered, '48291037', now + 10).ok, false);

  // Expired (> 10 minutes) & future skew (> 120s)
  const expired = decryptJoinV3(c1, '48291037', now + 601);
  assert.equal(expired.ok, false);
  assert.equal(expired.error, 'expired');

  const future = decryptJoinV3(c1, '48291037', now - 125);
  assert.equal(future.ok, false);
  assert.equal(future.error, 'future');

  // Conflict & next-free-IP checks
  assert.equal(checkBeaconIpConflict('192.168.1.1', '192.168.1.1', '255.255.255.0', payload.used_ips), 'gateway');
  assert.equal(checkBeaconIpConflict('192.168.1.2', '192.168.1.1', '255.255.255.0', payload.used_ips), 'peer');
  assert.equal(checkBeaconIpConflict('192.168.10.1', '192.168.1.1', '255.255.255.0', payload.used_ips), 'outside_subnet');
  assert.equal(checkBeaconIpConflict('192.168.1.3', '192.168.1.1', '255.255.255.0', payload.used_ips), 'ok');
  assert.equal(pickNextFreeMeshIp('192.168.1.1', '255.255.255.0', payload.used_ips), '192.168.1.3');
});

test('timeSync reads luci.getUnixtime, corrects uninitialized RTC, guards suspect browser clocks, and updates NTP/country', async () => {
  assert.equal(formatClockOffset(3 * 3600 + 12 * 60), '3h 12m');
  assert.match(classifyJoinTimeError(1000, 1700), /expired/i);
  assert.match(classifyJoinTimeError(2000, 1000), /future/i);

  let routerTime = 1_792_273_000; // earlier than OpenWrt 25.12.6 builddate 1792273538
  let setCount = 0;
  const fakeCall = async (obj: string, method: string, params: Record<string, unknown> = {}) => {
    if (obj === 'luci' && method === 'getUnixtime') return { result: routerTime };
    if (obj === 'luci' && method === 'setLocaltime') {
      setCount++;
      routerTime = Number(params.localtime || routerTime);
      return {};
    }
    if (obj === 'system' && method === 'board') return { release: { builddate: '1792273538' } };
    if (obj === 'uci' && method === 'get') return { values: { '@system[0]': { '.type': 'system', zonename: 'UTC', timezone: 'UTC' } } };
    return {};
  };

  const initState = await readRouterTimeState(fakeCall as any);
  assert.equal(initState.beforeBuildDate, true);
  assert.equal(initState.needsSync, true);

  // Read-only session blocks auto clock sync
  const ro = await ensureRouterClockSynced({ readOnly: true, callFn: fakeCall as any });
  assert.equal(ro.status, 'readonly_blocked');
  assert.equal(setCount, 0);

  // Suspect browser reference (> 5 min disagree with Gateway) aborts auto-write
  const suspect = await ensureRouterClockSynced({
    readOnly: false,
    referenceEpochSec: Math.floor(Date.now() / 1000) + 900,
    callFn: fakeCall as any
  });
  assert.equal(suspect.status, 'clock_suspect');
  assert.equal(setCount, 0);

  // Writable sync succeeds and reads back
  const synced = await ensureRouterClockSynced({ readOnly: false, callFn: fakeCall as any });
  assert.equal(synced.status, 'corrected');
  assert.equal(setCount, 1);

  // NTP server priority & country sync check
  const router = createMockRouter({
    uci: {
      system: {
        '@system[0]': { '.type': 'system', zonename: 'UTC', timezone: 'UTC' },
        ntp: { '.type': 'timeserver', enabled: '1', server: ['0.openwrt.pool.ntp.org'] }
      },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', country: 'US' }
      }
    }
  });
  try {
    await configureBeaconTimeAndCountry({
      gatewayIp: '192.168.1.1',
      zonename: 'Asia/Kolkata',
      timezone: 'IST-5:30',
      country: 'IN',
      applyTimezone: true,
      applyCountry: true
    });
    assert.deepEqual(router.uci.system.ntp.server, ['192.168.1.1', '0.openwrt.pool.ntp.org']);
    assert.equal(router.uci.system['@system[0]'].zonename, 'Asia/Kolkata');
    assert.equal(router.uci.wireless.radio0.country, 'IN');
  } finally {
    router.restore();
  }
});
