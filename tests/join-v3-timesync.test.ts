import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkBeaconIpConflict,
  computeProfileRev,
  decryptJoinCode,
  encryptJoinCode,
  pickNextFreeMeshIp,
  type JoinV3Payload
} from '../src/lib/meshCrypto';
import {
  classifyJoinTimeError,
  enableGatewayNtpServer,
  ensureRouterClockSynced,
  formatClockOffset,
  readRouterTimeState,
  configureBeaconTimeAndCountry
} from '../src/lib/timeSync';
import { createMockRouter } from './helpers/mockRouter';

/** The ubus call function the time-sync helpers take (the fake answers only what they ask). */
type CallFn = NonNullable<Parameters<typeof readRouterTimeState>[0]>;

const KEY = 'K7QM-2XPA-9RTD-4WNB-HC3E';

test('join code FM5: opens only with its key, rejects tampering, expiry and older formats, and resolves IP conflicts', () => {

  const now = 1_796_886_000;
  const payload: JoinV3Payload = {
    v: 5,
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

  const c1 = encryptJoinCode(payload, KEY, '00112233445566778899aabbccddeeff');
  const c2 = encryptJoinCode({ ...payload, iat: now + 30 }, KEY, 'ffeeddccbbaa99887766554433221100');
  assert.ok(c1.startsWith('FM5.'));
  assert.notEqual(c1, c2);

  // A code opens for 10 minutes
  const d1 = decryptJoinCode(c1, KEY, now + 590);
  const d2 = decryptJoinCode(c2, KEY, now + 590);
  assert.equal(d1.ok, true);
  assert.equal(d2.ok, true);
  assert.equal(d1.payload?.ssids.length, 2);
  assert.equal(d1.payload?.country, 'IN');
  assert.equal(d1.payload?.zonename, 'Asia/Kolkata');

  assert.equal(decryptJoinCode(c1, 'K7QM-2XPA-9RTD-4WNB-HC3F', now + 10).error, 'key', 'one character off');
  assert.equal(decryptJoinCode(c1, '11112222', now + 10).error, 'key', 'a PIN is not a key');
  assert.equal(decryptJoinCode('FM3.abc', KEY, now).error, 'old');

  // Tampered envelope rejected
  const tampered = c1.slice(0, -4) + 'AAAA';
  assert.equal(decryptJoinCode(tampered, KEY, now + 10).ok, false);

  // The router opens the same bytes: scripts/test/plugin-checks.sh carries this code (cross-checked there).
  const vector = encryptJoinCode({ ...payload, iat: 1 }, KEY, '00112233445566778899aabbccddeeff');
  assert.ok(readFileSync('scripts/test/plugin-checks.sh', 'utf8').includes(vector), `update JOIN_VECTOR: ${vector}`);

  // Expired (> 10 minutes) & future skew (> 120s)
  const expired = decryptJoinCode(c1, KEY, now + 601);
  assert.equal(expired.ok, false);
  assert.equal(expired.error, 'expired');

  const future = decryptJoinCode(c1, KEY, now - 125);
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

  const initState = await readRouterTimeState(fakeCall as CallFn);
  assert.equal(initState.beforeBuildDate, true);
  assert.equal(initState.needsSync, true);

  // Read-only session blocks auto clock sync
  const ro = await ensureRouterClockSynced({ readOnly: true, callFn: fakeCall as CallFn });
  assert.equal(ro.status, 'readonly_blocked');
  assert.equal(setCount, 0);

  // Suspect browser reference (> 5 min disagree with Gateway) aborts auto-write
  const suspect = await ensureRouterClockSynced({
    readOnly: false,
    referenceEpochSec: Math.floor(Date.now() / 1000) + 900,
    callFn: fakeCall as CallFn
  });
  assert.equal(suspect.status, 'clock_suspect');
  assert.equal(setCount, 0);

  // Writable sync succeeds and reads back
  const synced = await ensureRouterClockSynced({ readOnly: false, callFn: fakeCall as CallFn });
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

    // Enabling Gateway NTP server commits system UCI immediately without a 90s auto-revert rollback timer
    const preCalls = router.calls.length;
    await enableGatewayNtpServer(false);
    const ntpCalls = router.calls.slice(preCalls);
    assert.equal(router.uci.system.ntp.enable_server, '1');
    assert.equal(ntpCalls.some((c) => c.object === 'uci' && c.method === 'apply'), false);
    assert.equal(ntpCalls.some((c) => c.object === 'uci' && c.method === 'commit' && (c.params as { config?: unknown } | undefined)?.config === 'system'), true);
  } finally {
    router.restore();
  }
});

test('rpcd ucode blocks in flux.mesh and flux.ap avoid JS-only syntax (>>> / Boolean / unimported stdin)', () => {
  for (const rel of ['openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'openwrt/files-mesh/usr/libexec/rpcd/flux.ap']) {
    const src = readFileSync(join(process.cwd(), rel), 'utf8');
    assert.doesNotMatch(src, />>>/, `${rel} must not use JS-only >>> operator in ucode`);
    assert.doesNotMatch(src, /\bBoolean\(/, `${rel} must not use JS Boolean() in ucode`);
  }
  const apSrc = readFileSync(join(process.cwd(), 'openwrt/files-mesh/usr/libexec/rpcd/flux.ap'), 'utf8');
  assert.doesNotMatch(apSrc, /require\("uclient"\)/, 'flux.ap must not rely on uclient callback plumbing that fails with NO_DATA');
  assert.doesNotMatch(apSrc, /\bfinally\b|\bgetpid\(|\bmkstemp\(|\bsystem\(|\bint\(/, 'flux.ap must not use unsupported ucode keywords/builtins');
  assert.doesNotMatch(apSrc, /\(\?:/, 'flux.ap must use POSIX ERE regexes supported by OpenWrt ucode');
  assert.match(apSrc, /uclient-fetch/);

  const meshSrc = readFileSync(join(process.cwd(), 'openwrt/files-mesh/usr/libexec/rpcd/flux.mesh'), 'utf8');
  assert.match(meshSrc, /_collect_used_peers/);
  assert.match(meshSrc, /used_macs/);
  assert.match(meshSrc, /name=\$\{host_clean\};/);
  assert.match(meshSrc, /_probe_online_ips/);
  assert.match(meshSrc, /_clear_mesh_roaming/);
  assert.match(meshSrc, /delete peersCache\[ip\]/);
  assert.match(meshSrc, /json_add_string gateway_ip/);
  assert.match(meshSrc, /\/etc\/flux\/mesh-peers\.json/);
  assert.match(meshSrc, /c\.delete\("wireless", k, "country"\)/);
  assert.match(meshSrc, /let bandSsids = \[\]/);
  assert.match(meshSrc, /let normBandStr = \(v\) =>/);
  assert.match(meshSrc, /if \(!sb \|\| !r\.band \|\| sb == r\.band\)/);
  assert.match(meshSrc, /if \(!sname \|\| seenBandSsid\[sname\]\) continue/);
  assert.match(meshSrc, /if \(!matchedSections\[e\.id\]\) c\.delete\("wireless", e\.id\)/);
  assert.match(meshSrc, /_wpad_has_wnm/);
  assert.match(meshSrc, /wpad-basic/);
  assert.match(meshSrc, /reJoined/);
  assert.match(meshSrc, /flux\.mesh\.joined_at/);
  assert.match(meshSrc, /flux-mesh-removed\.json/);
  assert.match(meshSrc, /set_mode\)/);
  assert.match(meshSrc, /has_wnm/);
  assert.doesNotMatch(meshSrc, /STEER_RAW|STEER_CLIENTS/);

  const defaultsSrc = readFileSync(join(process.cwd(), 'openwrt/files-mesh/etc/uci-defaults/92-flux-mesh'), 'utf8');
  assert.match(defaultsSrc, /bss_transition/);
  assert.match(defaultsSrc, /wpad-basic/);

  const aclSrc = readFileSync(join(process.cwd(), 'openwrt/files/usr/share/rpcd/acl.d/flux.json'), 'utf8');
  assert.match(aclSrc, /"set_mode"/);
  assert.match(aclSrc, /"service":\s*\["list"\]/);
  assert.match(aclSrc, /"\/bin\/busybox":\s*\["list"\]/);
  assert.match(aclSrc, /"\/www\/cgi-bin\/luci":\s*\["list"\]/);
  assert.match(aclSrc, /"\/bin\/ping":\s*\["list"\]/);
  assert.doesNotMatch(aclSrc, /\["stat"\]/);
});

test('timeSync falls back to system info unixtime, not the UTC-offset-shifted localtime, when luci time methods are unavailable', async () => {
  const now = Math.floor(Date.now() / 1000);
  const fakeCall = async (obj: string, method: string) => {
    if (obj === 'luci') throw new Error('Access denied');
    // Router in UTC+5:30: procd reports localtime = epoch + 19800, unixtime = epoch.
    if (obj === 'system' && method === 'info') return { localtime: now + 19800, unixtime: now };
    if (obj === 'system' && method === 'board') return { release: { builddate: '1700000000' } };
    if (obj === 'uci' && method === 'get') return { values: {} };
    return {};
  };
  const st = await readRouterTimeState(fakeCall as CallFn);
  assert.ok(Math.abs(st.routerEpochSec - now) <= 1);
  assert.equal(st.needsSync, false);
});
