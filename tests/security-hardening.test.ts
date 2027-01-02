// Regression tests for the Dec 2026 security / anti-lockout hardening pass:
// join codes with a one-time key, verified rollback confirm, HTTPS redirect precheck + session hand-off,
// opt-in public IP lookup, detect-only clock check, per-beacon HTTP opt-in, ACL scope, rpcd helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  addPasswordToJoinCode,
  generateJoinKey,
  isValidJoinKey,
  JOIN_KEY_ALPHABET,
  normalizeJoinKey,
  randomHex,
  unwrapJoinCode
} from '../src/lib/meshCrypto';
import {
  applyWithVerifiedConfirm,
  buildHandoffUrl,
  confirmState,
  keepChanges,
  revertChanges,
  RollbackPendingError,
  startRollbackConfirm
} from '../src/lib/confirm';
import {
  createUbusClient,
  firewallApply,
  HttpsRequiredError,
  pendingRollbackSeconds,
  ROLLBACK_PENDING_CODE,
  uciApply,
  uciApplyRollback,
  uciCommit,
  uciConfirm,
  uciRollback,
  uciSet,
  type UbusClient
} from '../src/lib/ubus';
import { mockCall } from '../src/lib/mockUbus';
import { reserveIp } from '../src/lib/devices';
import { saveIpv6 } from '../src/lib/ipv6';
import { httpsRedirectProblem, setDefaultPage } from '../src/lib/system';
import { configureBeaconTimeAndCountry, ensureRouterClockSynced } from '../src/lib/timeSync';
import { cachedPublicIp } from '../src/lib/net';
import { applyAuditFixes, type AuditFinding } from '../src/lib/audit';
import { get } from 'svelte/store';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { readSource } from './helpers/source';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

function applies(calls: { object: string; method: string; params: Record<string, unknown> }[]) {
  return calls.filter(
    (c) => c.object === 'uci' && (c.method === 'apply' || c.method === 'confirm' || c.method === 'rollback')
  );
}

// ---------------------------------------------------------------- 1. join codes
/** The `code` of a thrown ubus/Flux error, if any. */
const errCode = (e: unknown): unknown => (e as { code?: unknown } | null)?.code;

test('one-time key: format, random, forgiving input; a code with password needs the same key', () => {
  const key = generateJoinKey();
  assert.match(key, /^[A-Z0-9]{4}(-[A-Z0-9]{4}){4}$/);
  for (const ch of key.replace(/-/g, '')) assert.ok(JOIN_KEY_ALPHABET.includes(ch), `bad char ${ch}`);
  assert.ok(!/[01OIL]/.test(key), 'no ambiguous characters');
  assert.notEqual(generateJoinKey(), key, 'keys are random');
  assert.equal(isValidJoinKey(key.toLowerCase().replace(/-/g, ' ')), true, 'case/separators ignored');
  assert.equal(normalizeJoinKey('K7QM-2XPA-9RTD-4WNB-HC3O'), '', 'O is not in the alphabet');
  assert.equal(isValidJoinKey('12345678'), false);

  const now = 1_800_000_000;
  const code = addPasswordToJoinCode('FM5.innercode', key, 'GwSecret!9', now);
  assert.ok(code.startsWith('FM5P.') && !code.includes('GwSecret') && !code.includes('innercode'));
  assert.deepEqual(unwrapJoinCode(code, key.toLowerCase(), now + 30), {
    ok: true,
    joinCode: 'FM5.innercode',
    gwPassword: 'GwSecret!9'
  });
  assert.match(unwrapJoinCode(code, generateJoinKey(), now).message ?? '', /Wrong one-time key/);
  assert.match(unwrapJoinCode(code, key, now + 601).message ?? '', /expired/);
  assert.match(unwrapJoinCode(code, key, now - 125).message ?? '', /future/);
  const tampered = 'FM5P.' + Buffer.from(JSON.stringify({ salt: 'aa', ct: 'bb', tag: 'cc' })).toString('base64');
  assert.equal(unwrapJoinCode(tampered, key, now).ok, false);
  assert.throws(() => addPasswordToJoinCode('FM5.x', 'not-a-key', 'pw', now));
  // PIN-keyed formats could be opened by trying all PINs: refused, whatever is typed (S-14, S-15).
  for (const old of ['FM3.a', 'FM3P.a', 'FM4P.a'])
    assert.match(unwrapJoinCode(old, key, now).message ?? '', /older Flux version/);
});

test('without a random source nothing is made (S-17)', () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
  try {
    assert.throws(() => randomHex(8), /no secure random/);
    assert.throws(() => generateJoinKey(), /no secure random/);
  } finally {
    if (real) Object.defineProperty(globalThis, 'crypto', real);
  }
  const mesh = read('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh');
  assert.doesNotMatch(mesh, /48291037|2654435761|sha256\("" \+ time\(\)\)/, 'no fixed or time-based secrets');
  assert.doesNotMatch(read('src/lib/meshCrypto.ts'), /Math\.random/);
});

test('Beacons screen: the password goes into a code only after "Automatically" was picked', () => {
  const src = readSource('src/screens/Beacons.svelte');
  assert.match(src, /let pairMode = \$state<'' \| 'auto' \| 'plain'>\(''\);/);
  assert.match(src, /pairMode === 'auto' \? addPasswordToJoinCode\(/);
  assert.match(
    src,
    /\{#if codesReady && \$session\.readOnly\}/,
    'no join code before a choice is made, and none for read-only users'
  );
});

// ---------------------------------------------------------------- 2/3. verified confirm
test('applyWithVerifiedConfirm confirms only after the router answers, and never when it does not', async () => {
  const router = createMockRouter({ uci: { dhcp: {} } });
  try {
    await applyWithVerifiedConfirm({ configs: ['dhcp'] });
    assert.deepEqual(
      applies(router.calls).map((c) => c.method),
      ['apply', 'confirm']
    );
    assert.deepEqual(applies(router.calls)[0].params, { rollback: true, timeout: 110 });
    const confirmIdx = router.calls.findIndex((c) => c.method === 'confirm');
    const accessBefore = router.calls
      .slice(0, confirmIdx)
      .filter((c) => c.object === 'session' && c.method === 'access').length;
    assert.ok(accessBefore >= 2, 'two successful probes before confirm');

    // Router stops answering: no confirm, best-effort rollback, clear error
    router.calls.length = 0;
    router.handlers['session.access'] = () => ubusError(7);
    await assert.rejects(() => applyWithVerifiedConfirm({ configs: ['dhcp'] }), RollbackPendingError);
    assert.deepEqual(
      applies(router.calls).map((c) => c.method),
      ['apply', 'rollback']
    );

    // Rollback timer already expired (confirm -> NO_DATA): reported as rolled back, not success
    delete router.handlers['session.access'];
    router.handlers['uci.confirm'] = () => ubusError(5);
    await assert.rejects(() => applyWithVerifiedConfirm({}), /rolled back/);
  } finally {
    router.restore();
  }
});

test('Config Health fixes no longer confirm blindly: unreachable router -> not confirmed, reported failed', async () => {
  const router = createMockRouter({
    uci: { firewall: { wan_zone: { '.type': 'zone', name: 'wan', input: 'ACCEPT' } } },
    handlers: {
      'flux.mesh.status': () => ({ role: 'standalone' }),
      'session.access': () => ubusError(7)
    }
  });
  try {
    const f: AuditFinding = {
      id: '192.168.1.1:wan-open-input:wan_zone',
      ruleId: 'wan-open-input',
      routerIp: '192.168.1.1',
      routerName: 'Gateway',
      routerRole: 'gateway',
      severity: 'critical',
      category: 'security',
      title: 'WAN open',
      description: '',
      fixable: true,
      meta: { section: 'wan_zone' }
    };
    const res = await applyAuditFixes([f], { gatewayIp: '192.168.1.1', localIp: '192.168.1.1' });
    assert.equal(res.applied, 0);
    assert.equal(res.failed.length, 1);
    assert.match(res.failed[0].error, /not confirmed/);
    assert.ok(!router.calls.some((c) => c.method === 'confirm'), 'must not confirm while unreachable');

    delete router.handlers['session.access'];
    router.calls.length = 0;
    const ok = await applyAuditFixes([f], { gatewayIp: '192.168.1.1', localIp: '192.168.1.1' });
    assert.equal(ok.applied, 1);
    assert.deepEqual(
      applies(router.calls).map((c) => c.method),
      ['apply', 'confirm']
    );
  } finally {
    router.restore();
  }
});

test('beacon clock/country sync now confirms its rollback (previously rpcd silently reverted it)', async () => {
  const router = createMockRouter({
    uci: {
      system: {
        '@system[0]': { '.type': 'system', hostname: 'b' },
        ntp: { '.type': 'timeserver', enabled: '1', server: [] }
      },
      wireless: { radio0: { '.type': 'wifi-device', country: 'US' } }
    }
  });
  try {
    await configureBeaconTimeAndCountry({
      gatewayIp: '192.168.1.1',
      country: 'DE',
      applyTimezone: false,
      applyCountry: true
    });
    const seq = applies(router.calls);
    assert.deepEqual(
      seq.map((c) => c.method),
      ['apply', 'confirm']
    );
    assert.equal(seq[0].params.rollback, true);
    assert.equal(router.uci.wireless.radio0.country, 'DE');
  } finally {
    router.restore();
  }
});

// ---------------------------------------------------------------- 4. rollback on risky writes
test('DHCP leases, IPv6, uhttpd default page and non-interactive firewall applies use rollback + confirm', async () => {
  const router = createMockRouter({
    uci: {
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ra: 'server', dhcpv6: 'server' } },
      network: { wan6: { '.type': 'interface', proto: 'dhcpv6' } },
      uhttpd: { main: { '.type': 'uhttpd', index_page: ['index.html'] } },
      firewall: {}
    }
  });
  try {
    const expectRollbackConfirm = (label: string) => {
      const seq = applies(router.calls);
      assert.deepEqual(
        seq.map((c) => c.method),
        ['apply', 'confirm'],
        label
      );
      assert.equal(seq[0].params.rollback, true, label);
      router.calls.length = 0;
    };
    await reserveIp('aa:bb:cc:00:00:09', '192.168.1.90', 'tv', null);
    expectRollbackConfirm('reserveIp');
    await saveIpv6({ wanEnabled: true, lanMode: 'relay', hasWan6: true, dns: [] });
    expectRollbackConfirm('saveIpv6');
    await setDefaultPage(true);
    expectRollbackConfirm('setDefaultPage');
    await firewallApply(false);
    expectRollbackConfirm('firewallApply(false)');

    // Interactive path: rollback armed, confirm left to the Keep/Revert dialog
    await firewallApply(true, 90);
    assert.deepEqual(
      applies(router.calls).map((c) => c.method),
      ['apply']
    );
  } finally {
    router.restore();
  }
});

test('library writes no longer use plain uciApply for network/dhcp/firewall/uhttpd/mwan3/vpn configs', () => {
  for (const f of ['src/lib/ipv6.ts', 'src/lib/dualwan.ts', 'src/lib/vpn.ts', 'src/lib/devices.ts']) {
    assert.doesNotMatch(read(f), /\buciApply\(\)/, f);
  }
  const lan = read('src/lib/lan.ts');
  assert.doesNotMatch(lan, /\buciApply\(\)/);
  const sys = read('src/lib/system.ts');
  assert.match(sys, /setDefaultPage[\s\S]*?applyWithVerifiedConfirm\(\{ configs: \['uhttpd'\] \}\)/);
  assert.match(sys, /export async function setHttpsRedirect[\s\S]*?uciApplyRollback\(120\)/);
  assert.doesNotMatch(read('src/lib/audit.ts'), /uciApplyRollback\(90\);\s*await client\.uciConfirm/);
});

// ---------------------------------------------------------------- HTTPS redirect + hand-off
test('HTTPS redirect precheck and https:// hand-off carry the rpcd session to the new origin', async () => {
  const router = createMockRouter({ uci: { uhttpd: { main: { '.type': 'uhttpd' } } } });
  try {
    assert.match(await httpsRedirectProblem(), /no HTTPS listener/);
    router.uci.uhttpd.main.listen_https = ['0.0.0.0:443'];
    assert.match(await httpsRedirectProblem(), /No TLS library/);
    router.stats['/lib/libustream-ssl.so'] = { type: 'file', size: 1 };
    assert.equal(await httpsRedirectProblem(), '');

    const sid = 'deadbeef000000000000000000000001';
    assert.equal(
      buildHandoffUrl({ host: '192.168.1.1', protocol: 'https:', query: { confirm: '1' }, handoffSession: sid }),
      `https://192.168.1.1/flux/?confirm=1#flux_sid=${sid}`
    );
    assert.doesNotMatch(buildHandoffUrl({ host: 'h', protocol: 'https:', handoffSession: '0'.repeat(32) }), /flux_sid/);

    (globalThis.location as { protocol: string }).protocol = 'http:';
    startRollbackConfirm('HTTPS redirect on', { timeout: 120, newProtocol: 'https:' });
    const st = get(confirmState);
    assert.equal(st.newOrigin, 'https://192.168.1.1');
    assert.match(st.newUrl ?? '', /^https:\/\/192\.168\.1\.1\/flux\/\?confirm=1#flux_sid=deadbeef0+1$/);
    await revertChanges();
  } finally {
    (globalThis.location as { protocol: string }).protocol = 'https:';
    router.restore();
  }
  assert.match(read('src/lib/ubus.ts'), /function consumeHandoffSession[\s\S]*history\.replaceState/);
});

// ---------------------------------------------------------------- 7/8. no automatic side effects
test('public IP is never fetched automatically; login clock check is detect-only', async () => {
  let fetched = 0;
  const router = createMockRouter({
    fetchRoutes: [
      {
        match: (u) => u.includes('ipify'),
        respond: () => {
          fetched++;
          return new Response('{"ip":"1.2.3.4"}');
        }
      }
    ],
    handlers: {
      'luci.getUnixtime': () => ({ result: Math.floor(Date.now() / 1000) - 3600 }),
      'system.board': () => ({ release: { builddate: '1700000000' } })
    }
  });
  try {
    assert.equal(cachedPublicIp(), null);
    assert.equal(fetched, 0);
    for (const f of ['src/screens/NetworkMap.svelte', 'src/screens/Wan.svelte']) {
      const src = readSource(f);
      assert.match(src, /on:?click=\{lookupPublicIp\}/, f);
      assert.equal(
        (src.match(/getPublicIp\(\)/g) || []).length,
        1,
        `${f}: only the button handler may call getPublicIp`
      );
    }

    const res = await ensureRouterClockSynced({ detectOnly: true });
    assert.equal(res.status, 'needs_sync');
    assert.ok(!router.calls.some((c) => c.method === 'setLocaltime'), 'detect-only must not write the clock');
    assert.match(read('src/components/Shell.svelte'), /ensureRouterClockSynced\(\{[^}]*detectOnly: true/);
  } finally {
    router.restore();
  }
});

// ---------------------------------------------------------------- 9. flux.ap HTTP opt-in
test('beacon client sends allow_http only when opted in and surfaces HttpsRequiredError', async () => {
  let allow = false;
  const seen: unknown[] = [];
  const router = createMockRouter({
    handlers: {
      'flux.ap.call': (p) => {
        seen.push(p.allow_http);
        if (!p.allow_http) return { ok: false, https_required: true, error: 'Beacon is not reachable over HTTPS' };
        return {
          ok: true,
          scheme: 'http',
          response: {
            jsonrpc: '2.0',
            id: 1,
            result: [0, { ubus_rpc_session: 'ab'.repeat(16), acls: {}, data: { username: 'root' } }]
          }
        };
      }
    }
  });
  try {
    const c = createUbusClient({ targetIp: '192.168.1.9', allowHttp: () => allow });
    await assert.rejects(
      () => c.login('root', 'pw'),
      (e: unknown) => e instanceof HttpsRequiredError && e.httpsRequired === true
    );
    allow = true;
    await c.login('root', 'pw');
    assert.equal(c.getTransportScheme(), 'http');
    assert.deepEqual(seen, [false, true]);
  } finally {
    router.restore();
  }

  const ap = read('openwrt/files-mesh/usr/libexec/rpcd/flux.ap');
  assert.match(ap, /let allowHttp = method == "probe" \|\| args\.allow_http === true;/);
  assert.match(ap, /https_required = true/);
  assert.match(ap, /import \{ cursor \} from "uci";/);
  assert.doesNotMatch(ap, /name == "wan"/, 'WAN detected by masq zone, not by name');
});

// ---------------------------------------------------------------- 5. ACL + 10-13 router side
test('ACL lists UCI configs explicitly (no wildcard, no rpcd/luci) and allows the HTTPS precheck stat', () => {
  const acl = JSON.parse(read('openwrt/files/usr/share/rpcd/acl.d/flux.json'));
  for (const side of ['read', 'write'] as const) {
    const list: string[] = acl.flux[side].uci;
    assert.ok(Array.isArray(list) && list.length > 5, side);
    assert.ok(!list.includes('*'), `${side}: no uci wildcard`);
    assert.ok(!list.includes('rpcd') && !list.includes('luci'), `${side}: no rpcd/luci`);
    const base = side === 'read' ? ['wireless', 'firewall', 'dhcp', 'system', 'uhttpd', 'flux'] : ['network', 'wireless', 'firewall', 'dhcp', 'system', 'uhttpd', 'flux'];
    for (const need of base) assert.ok(list.includes(need), `${side}: ${need}`);
    if (side === 'read') {
      assert.ok(!list.includes('network') && !list.includes('ddns'), 'read: secret configs go through flux.config');
      assert.deepEqual(acl.flux.read.ubus['flux.config'], ['get', 'changes']);
    }
  }
  assert.deepEqual(acl.flux.read.file['/lib/libustream-ssl.so'], ['list']);
  assert.match(acl.flux.description, /root-equivalent/);
});

test('rpcd helpers and packaging: escaped monitor JSON, side-effect-free mesh status, LAN device discovery, cron cleanup', () => {
  const mesh = read('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh');
  const status = mesh.slice(mesh.indexOf('\t\t\tstatus)'), mesh.indexOf('\t\t\tidentity)'));
  assert.ok(status.length > 100);
  assert.doesNotMatch(
    status,
    /_join_code|_new_join_key|json_add_string (pin|key|code)/,
    'status (read ACL) gives no secrets'
  );
  assert.doesNotMatch(mesh, /\/sys\/class\/net\/br-lan/);
  assert.match(mesh, /_lan_dev\(\)/);

  const mon = read('openwrt/files/usr/libexec/rpcd/flux.monitor');
  const caps = mon.slice(mon.indexOf('emit_capabilities()'), mon.indexOf('emit_downtime_log()'));
  assert.match(caps, /json_add_string iperfServer/);
  assert.doesNotMatch(caps, /printf '\{"available"/);

  const mk = read('openwrt/Makefile');
  assert.match(mk, /if \[ \$\$\? -le 1 \]; then mv \/tmp\/flux-cron\.tmp \/etc\/crontabs\/root/);
});

// ---------------------------------------------------------------- follow-up: confirm-flow bugs
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('Keep never reports "kept" when the router already rolled back (confirm -> NO_DATA)', async () => {
  const router = createMockRouter();
  try {
    let kept = 0,
      reverted = 0;
    startRollbackConfirm('LAN change', {
      timeout: 30,
      configs: ['network'],
      onKeep: () => kept++,
      onRevert: () => reverted++
    });
    router.handlers['uci.confirm'] = () => ubusError(5);
    await keepChanges();
    assert.equal(kept, 0, 'onKeep must not fire');
    assert.equal(reverted, 1, 'UI reloads via onRevert');
    assert.equal(get(confirmState).lifecycle, 'rolled-back');
    assert.equal(get(confirmState).active, false);
    assert.ok(
      router.calls.some((c) => c.method === 'revert' && c.params?.config === 'network'),
      'restored staging cleared'
    );
  } finally {
    router.restore();
  }
});

test('Keep failing for another reason keeps the dialog open so the user can retry or revert', async () => {
  const router = createMockRouter();
  try {
    let kept = 0;
    startRollbackConfirm('Wi-Fi change', { timeout: 30, onKeep: () => kept++ });
    router.handlers['uci.confirm'] = () => ubusError(6);
    await keepChanges();
    assert.equal(kept, 0);
    assert.equal(get(confirmState).active, true, 'countdown still running');
    assert.equal(get(confirmState).lifecycle, 'failed');
    delete router.handlers['uci.confirm'];
    await keepChanges();
    assert.equal(kept, 1);
    assert.equal(get(confirmState).lifecycle, 'confirmed');
  } finally {
    router.restore();
  }
});

function fakeBeaconClient(opts: { reachable: boolean; confirmCode?: number }) {
  const calls: string[] = [];
  const err = (code: number) => Object.assign(new Error(`ubus ${code}`), { code });
  // A beacon client fake: only what the rollback confirm uses.
  const client = {
    targetIp: '192.168.1.2',
    getSession: () => 'ab'.repeat(16),
    call: async (obj: string, method: string) => {
      calls.push(`${obj}.${method}`);
      if (obj === 'session' && method === 'access' && !opts.reachable) throw err(-1);
      return {};
    },
    uciConfirm: async () => {
      calls.push('uci.confirm');
      if (opts.confirmCode) throw err(opts.confirmCode);
      return {};
    },
    uciRollback: async () => {
      calls.push('uci.rollback');
      return {};
    },
    uciRevert: async (cfg?: string) => {
      calls.push(`uci.revert:${cfg ?? '*'}`);
    }
  } as unknown as UbusClient;
  return { client, calls };
}

test('a still-open confirm for another router is confirmed only after that router answers', async () => {
  const router = createMockRouter();
  try {
    // Reachable beacon: previous change is verified, then confirmed, and its onKeep fires
    const ok = fakeBeaconClient({ reachable: true });
    let prevKept = 0,
      prevReverted = 0;
    startRollbackConfirm('Beacon Wi-Fi', {
      timeout: 30,
      client: ok.client,
      onKeep: () => prevKept++,
      onRevert: () => prevReverted++
    });
    startRollbackConfirm('Gateway LAN', { timeout: 30 });
    await tick();
    assert.deepEqual(ok.calls, ['session.access', 'uci.confirm', 'flux.history.record']);
    assert.equal(prevKept, 1);
    assert.equal(prevReverted, 0);
    assert.equal(get(confirmState).label, 'Gateway LAN', 'new dialog owns the UI');
    await revertChanges();

    // Unreachable beacon: never confirmed blindly; left for rpcd's timer to roll back
    const down = fakeBeaconClient({ reachable: false });
    let downKept = 0;
    startRollbackConfirm('Beacon VLAN', { timeout: 30, client: down.client, onKeep: () => downKept++ });
    startRollbackConfirm('Gateway firewall', { timeout: 30 });
    await tick();
    assert.ok(!down.calls.includes('uci.confirm'), 'must not confirm an unverified change');
    assert.equal(downKept, 0);
    await revertChanges();

    // Window already expired on the beacon: reported as rolled back, staging cleared, onRevert fires
    const gone = fakeBeaconClient({ reachable: true, confirmCode: 5 });
    let goneKept = 0,
      goneReverted = 0;
    startRollbackConfirm('Beacon guest', {
      timeout: 30,
      client: gone.client,
      configs: ['wireless'],
      onKeep: () => goneKept++,
      onRevert: () => goneReverted++
    });
    startRollbackConfirm('Gateway DHCP', { timeout: 30 });
    await tick();
    assert.equal(goneKept, 0);
    assert.equal(goneReverted, 1);
    assert.ok(gone.calls.includes('uci.revert:wireless'));
    await revertChanges();

    // No previous dialog: nothing is confirmed in the background
    const before = router.calls.filter((c) => c.method === 'confirm').length;
    startRollbackConfirm('Lone change', { timeout: 30 });
    await tick();
    assert.equal(router.calls.filter((c) => c.method === 'confirm').length, before);
    await revertChanges();
  } finally {
    router.restore();
  }
});

test('uninstall removes every Flux-owned cron line, including the scheduled reboot', () => {
  const mk = read('openwrt/Makefile');
  assert.match(
    mk,
    /grep -v '# flux-wan-probe\\\|# flux-speedtest\\\|# flux-reboot\\\|# flux-wifisched\\\|# flux-snapshot\\\|# flux-alerts-mesh\\\|# flux-tzwatch\\\|# flux-usage\\\|# flux-autochan' \/etc\/crontabs\/root/
  );
  assert.match(read('src/lib/system.ts'), /const CRON_MARK = '# flux-reboot';/);
});

// ---------------------------------------------------------------- pending-rollback guard
test('while a rollback window is open, plain apply / commit / another rollback-apply are refused client-side', async () => {
  const router = createMockRouter({
    rollbackGuard: true,
    uci: { network: { lan: { '.type': 'interface' } }, system: { s: { '.type': 'system' } } }
  });
  try {
    await uciSet('network', 'lan', { ipaddr: '192.168.9.1' });
    await uciApplyRollback(60);
    assert.ok(pendingRollbackSeconds() > 55);
    assert.ok(Number(sessionStorage.getItem('flux-rollback-pending')) > Date.now(), 'survives a reload of this tab');

    const appliesBefore = router.calls.filter((c) => c.method === 'apply').length;
    const isGuard = (e: unknown) =>
      errCode(e) === ROLLBACK_PENDING_CODE && /press Keep or Revert/.test(String((e as Error | null)?.message));
    // HW-120: rpcd refuses `uci revert` in the window too, so nothing may be staged in the first place.
    const setsBefore = router.calls.filter((c) => c.method === 'set').length;
    await assert.rejects(() => uciSet('system', 's', { hostname: 'x' }), isGuard);
    assert.equal(router.calls.filter((c) => c.method === 'set').length, setsBefore, 'the edit never reached the router');
    await assert.rejects(() => uciApply(), isGuard);
    await assert.rejects(() => uciCommit('system'), isGuard);
    await assert.rejects(() => uciApplyRollback(30), isGuard);
    await assert.rejects(() => applyWithVerifiedConfirm({ configs: ['system'] }), isGuard);
    assert.equal(
      router.calls.filter((c) => c.method === 'apply' || c.method === 'commit').length,
      appliesBefore,
      'nothing reached rpcd'
    );

    // Keep -> window closed -> plain apply allowed again
    await uciConfirm();
    assert.equal(pendingRollbackSeconds(), 0);
    assert.equal(sessionStorage.getItem('flux-rollback-pending'), null);
    await uciSet('system', 's', { hostname: 'ok' });
    await uciApply();

    // Revert closes it too; so does confirm -> NO_DATA (router already rolled back)
    await uciSet('network', 'lan', { ipaddr: '192.168.9.2' });
    await uciApplyRollback(60);
    await uciRollback();
    assert.equal(pendingRollbackSeconds(), 0);
    await uciSet('network', 'lan', { ipaddr: '192.168.9.3' });
    await uciApplyRollback(60);
    router.handlers['uci.confirm'] = () => ubusError(5);
    await assert.rejects(() => uciConfirm());
    assert.equal(pendingRollbackSeconds(), 0);

    // Confirm denied (another session owns the window): still pending
    delete router.handlers['uci.confirm'];
    await uciSet('network', 'lan', { ipaddr: '192.168.9.4' });
    await uciApplyRollback(60);
    router.handlers['uci.confirm'] = () => ubusError(6);
    await assert.rejects(() => uciConfirm());
    assert.ok(pendingRollbackSeconds() > 0);

    // The window expires on its own after the router timeout (UI timeout + ROLLBACK_MARGIN_S)
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 90_000;
      assert.equal(pendingRollbackSeconds(), 0);
      await uciSet('system', 's', { hostname: 'later' });
      await uciApply();
    } finally {
      Date.now = realNow;
    }
  } finally {
    router.restore();
  }
});

test('HW-120: another tab or LuCI waits for Keep: the refused edit is taken back as soon as the router allows it', async () => {
  let waits = true; // rpcd refuses apply AND revert while any change waits for its confirm
  const sent: string[] = [];
  const step = (name: string) => () => {
    sent.push(waits && name !== 'set' ? `${name} refused` : name);
    return waits && name !== 'set' ? ubusError(6) : {};
  };
  const router = createMockRouter({
    rollbackGuard: true,
    uci: { system: { s: { '.type': 'system' } } },
    handlers: { 'uci.set': step('set'), 'uci.apply': step('apply'), 'uci.revert': step('revert') }
  });
  try {
    await uciSet('system', 's', { hostname: 'x' });
    await assert.rejects(() => uciApplyRollback(30), /earlier change/);
    await assert.rejects(() => uciSet('system', 's', { hostname: 'y' }), /earlier change/);
    assert.deepEqual(sent, ['set', 'apply refused', 'revert refused', 'revert refused'], 'nothing new on top of the leftover');
    waits = false;
    sent.length = 0;
    await uciSet('system', 's', { hostname: 'z' });
    assert.deepEqual(sent, ['revert', 'set'], 'the old edit goes before the new one is staged');
  } finally {
    router.restore();
  }
});

test('each beacon client tracks its own rollback window', async () => {
  const router = createMockRouter({
    rollbackGuard: true,
    handlers: { 'flux.ap.call': (p) => mockCall('flux.ap', 'call', p) }
  });
  try {
    const b = createUbusClient({ targetIp: '192.168.1.2' });
    await b.login('root', 'secret');
    await b.uciSet('system', '@system[0]', { hostname: 'beacon-a' });
    await b.uciApplyRollback(60);
    const isGuard = (e: unknown) => errCode(e) === ROLLBACK_PENDING_CODE;
    await assert.rejects(() => b.uciSet('system', '@system[0]', { hostname: 'beacon-b' }), isGuard);
    await assert.rejects(() => b.uciApply(), isGuard);
    // The Gateway's own window is independent
    assert.equal(pendingRollbackSeconds(), 0);
    await b.uciConfirm();
    await b.uciSet('system', '@system[0]', { hostname: 'beacon-c' });
    await b.uciApply();
  } finally {
    router.restore();
  }
});

test('the page behind the Keep/Revert dialog is inert and the command palette is disabled', () => {
  assert.match(read('src/components/Shell.svelte'), /<div class="app" inert=\{\$confirmState\.active\}>/);
  const pal = read('src/components/CommandPalette.svelte');
  assert.match(pal, /if \(\$confirmState\.active\) return;/);
  assert.match(pal, /if \(\$confirmState\.active && \$paletteOpen\) paletteOpen\.set\(false\);/);
  assert.match(read('src/components/ConfirmApply.svelte'), /tabindex="-1" use:focusOnOpen/);
});

test('confirmAdminPassword re-checks the password without replacing the current session', async () => {
  const { confirmAdminPassword, getSession, setSession, getVolatileAuthCreds } = await import('../src/lib/ubus');
  const router = createMockRouter({
    handlers: {
      'session.login': (p: Record<string, unknown>) =>
        p.password === 'right-pass'
          ? { ubus_rpc_session: 'b'.repeat(32), timeout: 10, data: { username: 'root' } }
          : ubusError(6)
    }
  });
  try {
    setSession('a'.repeat(32));
    assert.equal(await confirmAdminPassword('wrong'), false);
    assert.equal(getVolatileAuthCreds()?.password === 'wrong', false);
    assert.equal(await confirmAdminPassword('right-pass'), true);
    assert.equal(getVolatileAuthCreds()?.password, 'right-pass');
    assert.equal(getSession(), 'a'.repeat(32), 'current session untouched');
    const probe = router.calls.find((c) => c.object === 'session' && c.method === 'login');
    assert.equal(probe?.params?.timeout, 10, 'probe session is short-lived');
  } finally {
    router.restore();
  }
  assert.match(
    read('vite.config.ts'),
    /process\.env\.ROUTER && process\.env\.VITE_MOCK === undefined\) process\.env\.VITE_MOCK = 'false'/
  );
});
