import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  call, login, logout, uciSet, uciDelete, findExternalUciChanges,
  setSession, getSession, UbusError
} from '../src/lib/ubus';
import { reloginRequired, session, stagedCount } from '../src/lib/stores';
import { summarizeUciChanges, getExternalConflictWarning } from '../src/lib/uciTx';
import { loadInterfaces, loadRoutesAndVlans } from '../src/lib/lan';
import {
  parseTxpowerList, txpowerRangeHint, htmodeOptions, ENC_OPTIONS, bandEncOptions,
  channelOptions, channelOptionLabel, supportedWifiModes, wifiModeFromHtmode, widthOptionsForMode, switchWifiMode
} from '../src/lib/wireless';
import { WIFI_ENC_LABELS } from '../src/lib/segmentsModel';
import { wifiQrPayload } from '../src/lib/qr';
import { loadRules } from '../src/lib/firewall';
import { providersFromFiles } from '../src/lib/ddns';
import { parseLedTriggers, loadLeds } from '../src/lib/system';
import { loadQos } from '../src/lib/qos';
import { startRollbackConfirm, keepChanges, revertChanges, confirmState } from '../src/lib/confirm';

type RpcHandler = (obj: string, method: string, params: Record<string, unknown>, sid: string) => unknown;

const originalFetch = globalThis.fetch;
let seenCalls: Array<{ sid: string; obj: string; method: string; params: Record<string, unknown> }> = [];

function installMockFetch(handler: RpcHandler) {
  seenCalls = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    const [sid, obj, method, params] = body.params;
    seenCalls.push({ sid, obj, method, params });
    const out = handler(obj, method, params, sid);
    const result = Array.isArray(out) ? out : [0, out];
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }) as typeof fetch;
}

beforeEach(() => {
  setSession('00000000000000000000000000000000');
  session.set({ username: null, readOnly: false });
  reloginRequired.set(false);
  stagedCount.set(0);
});

afterEach(() => {
  setSession('00000000000000000000000000000000');
  globalThis.fetch = originalFetch;
});

test('session login uses NULL_SESSION, sends token afterward, and detects readOnly', async () => {
  installMockFetch((_obj, method) => {
    if (method === 'login') {
      return {
        ubus_rpc_session: '0123456789abcdef0123456789abcdef',
        timeout: 1800,
        expires: 1800,
        acls: { 'access-group': { 'flux-readonly': ['read'] } },
        data: { username: 'viewer' }
      };
    }
    return {};
  });

  await login('viewer', 'secret');
  assert.equal(seenCalls[0].sid, '00000000000000000000000000000000');
  assert.equal(getSession(), '0123456789abcdef0123456789abcdef');
  assert.equal(get(session).readOnly, true);

  await call('system', 'board');
  assert.equal(seenCalls[1].sid, '0123456789abcdef0123456789abcdef');

  await logout();
  assert.equal(getSession(), '00000000000000000000000000000000');
});

test('recorded OpenWrt 25.12 network.interface.dump & uci.changes contracts', async () => {
  installMockFetch((obj, method) => {
    if (obj === 'network.interface' && method === 'dump') {
      return {
        interface: [
          {
            interface: 'lan',
            up: true,
            pending: false,
            proto: 'static',
            l3_device: 'br-lan',
            uptime: 1200,
            'ipv4-address': [{ address: '192.168.1.1', mask: 24 }],
            'ipv6-address': [{ address: 'fd00::1', mask: 60 }]
          },
          {
            interface: 'wan',
            up: true,
            pending: false,
            proto: 'dhcp',
            l3_device: 'wan',
            uptime: 1180,
            'ipv4-address': [{ address: '203.0.113.10', mask: 24 }]
          }
        ]
      };
    }
    return {};
  });

  const ifaces = await loadInterfaces();
  assert.equal(ifaces.length, 2);
  assert.equal(ifaces[0].name, 'lan');
  assert.deepEqual(ifaces[0].ipv4, ['192.168.1.1/24']);
  assert.deepEqual(ifaces[0].ipv6, ['fd00::1/60']);

  const diffs = summarizeUciChanges({
    wireless: [['set', 'wifinet0', 'key', 'SecretPass1!']],
    network: [['remove', 'guest', 'disabled']]
  });
  assert.equal(diffs[0].value, '••••••••');
  assert.match(diffs[1].summary, /Removed Disabled/);

  // Filter OpenWrt libiwinfo 255 dBm fallback sentinel & sort ascending
  const txOpts = parseTxpowerList([
    { dbm: 20, mw: 100, active: true },
    { dbm: 255, mw: 2147483647, active: false },
    { dbm: 10, mw: 10, active: false },
    { dbm: -1, mw: 0, active: false }
  ]);
  assert.deepEqual(txOpts.map((o) => o.dbm), [10, 20]);
  assert.match(txpowerRangeHint({ txpowerOptions: txOpts, activeTxPower: 20 }), /10–20 dBm/);
  assert.match(txpowerRangeHint({ txpowerOptions: [], activeTxPower: null }), /0–30 dBm/);
});

test('failure paths: timeout, session expiry, uciDelete revert, and external LuCI edits', async () => {
  // 1. Timeout (AbortError) -> UbusError(7)
  globalThis.fetch = (async () => {
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  }) as typeof fetch;
  await assert.rejects(() => call('uci', 'get', { config: 'system' }, { retries: 0 }), (e: unknown) => {
    assert.ok(e instanceof UbusError);
    assert.equal(e.code, 7);
    return true;
  });

  // 2. Expired session triggers reloginRequired instead of blind retry
  installMockFetch((_obj, method) => {
    if (method === 'login') {
      return {
        ubus_rpc_session: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        timeout: 1800,
        expires: 1800,
        acls: { 'access-group': { flux: ['read', 'write'] } },
        data: { username: 'root' }
      };
    }
    return [6, null]; // UBUS_STATUS_PERMISSION_DENIED
  });
  await login('root', '');
  await assert.rejects(() => call('uci', 'get', { config: 'system' }));
  assert.equal(get(reloginRequired), true);

  // 3. uciDelete failure calls discardStaged (uci.revert)
  setSession('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  installMockFetch((obj, method) => {
    if (obj === 'uci' && method === 'delete') return [4, null];
    return {};
  });
  await assert.rejects(() => uciDelete('dhcp', 'bad_section'));
  assert.equal(seenCalls.some((c) => c.obj === 'uci' && c.method === 'revert' && c.params.config === 'dhcp'), true);

  // 4. Concurrent LuCI edits detected when external config is not in Flux staged set
  installMockFetch((obj, method) => {
    if (obj === 'uci' && method === 'changes') {
      return {
        changes: {
          network: [['set', 'lan', 'ipaddr', '192.168.2.1']],
          dhcp: [['set', 'lan', 'limit', '200']]
        }
      };
    }
    return {};
  });
  await uciSet('dhcp', 'lan', { start: '100' });
  const ext = await findExternalUciChanges();
  assert.deepEqual(Object.keys(ext), ['network']);
  const warn = await getExternalConflictWarning(['network', 'dhcp']);
  assert.match(warn || '', /network/);
});

test('rollback confirm lifecycle & sequential callback safety', async () => {
  installMockFetch((obj, method) => {
    if (obj === 'session' && method === 'access') return { access: true };
    return {};
  });

  let firstReverted = false;
  let secondKept = false;
  startRollbackConfirm('First edit', { timeout: 30, onRevert: () => { firstReverted = true; } });
  startRollbackConfirm('Second edit', { timeout: 30, onKeep: () => { secondKept = true; } });

  assert.equal(get(confirmState).lifecycle, 'applied-pending-confirm');
  await keepChanges();
  assert.equal(secondKept, true);
  assert.equal(firstReverted, false);
  assert.equal(get(confirmState).lifecycle, 'confirmed');

  startRollbackConfirm('Third edit', { timeout: 30 });
  await revertChanges();
  assert.equal(get(confirmState).lifecycle, 'rolled-back');
  assert.equal(seenCalls.some((c) => c.obj === 'uci' && c.method === 'rollback'), true);
});

test('LuCI master-data parsers and dynamic loaders (DDNS, htmodes, LEDs, QoS, Bridges)', async () => {
  const providers = providersFromFiles(['duckdns.org.json', 'custom.dyndns.tld.json', 'duckdns.org.json', 'README', 'bad name.json']);
  assert.deepEqual(providers.map((p) => p.value), ['custom.dyndns.tld', 'duckdns.org']);
  assert.equal(providers[0].label, 'custom.dyndns.tld');
  assert.equal(providers[1].label, 'DuckDNS (duckdns.org)');

  assert.deepEqual(htmodeOptions('HE80', '5', ['HT20', 'HT40', 'VHT80', 'HE20']), ['HE80', 'HT20', 'HT40', 'VHT80', 'HE20']);
  assert.deepEqual(parseLedTriggers('none [default-on] timer heartbeat netdev\n'), ['none', 'default-on', 'timer', 'heartbeat', 'netdev']);

  installMockFetch((obj, method, params) => {
    if (obj === 'uci' && method === 'get' && params.config === 'system') {
      return {
        values: {
          led0: { '.type': 'led', name: 'Power', sysfs: 'green:power', trigger: 'default-on', default: '1' },
          led1: { '.type': 'led', name: 'Bad', sysfs: '../etc/passwd', trigger: 'none', default: '0' }
        }
      };
    }
    if (obj === 'file' && method === 'read' && params.path === '/sys/class/leds/green:power/trigger') {
      return { data: 'none timer [default-on] netdev phy0tpt\n' };
    }
    if (obj === 'network.interface' && method === 'dump') {
      return {
        interface: [
          { interface: 'wan', device: 'eth1', l3_device: 'eth1', up: true },
          { interface: 'lan', device: 'br-lan', l3_device: 'br-lan', up: true }
        ]
      };
    }
    if (obj === 'network.device' && method === 'status') {
      return {
        lo: { up: true, statistics: {} },
        eth1: { up: true, statistics: { rx_bytes: 100, tx_bytes: 50 } },
        'br-lan': { up: true, type: 'bridge', 'bridge-members': ['lan1', 'lan2'], statistics: {} },
        wg0: { up: true, statistics: {} }
      };
    }
    // HW-36: sqm-scripts installed (its runner exists).
    if (obj === 'file' && method === 'stat' && params.path === '/usr/lib/sqm/run.sh') return { path: params.path, type: 'file' };
    if (obj === 'uci' && method === 'get' && params.config === 'sqm') {
      return {
        values: {
          eth1: { '.type': 'queue', interface: 'pppoe-wan', enabled: '1', download: '100000', upload: '20000' }
        }
      };
    }
    if ((obj === 'uci' || obj === 'flux.config') && method === 'get' && params.config === 'network') {
      return {
        values: {
          guest_br: { '.type': 'device', type: 'bridge', name: 'br-guest' }
        }
      };
    }
    return {};
  });

  const leds = await loadLeds();
  assert.equal(leds.length, 2);
  assert.deepEqual(leds[0].triggers?.map((t) => t.value), ['default-on', 'netdev', 'none', 'timer']);
  // Path-traversal sysfs skips file.read and falls back safely
  assert.equal(seenCalls.some((c) => c.obj === 'file' && c.method === 'read' && String(c.params.path).includes('passwd')), false);

  const qos = await loadQos();
  assert.deepEqual(qos.devices, ['eth1', 'pppoe-wan', 'br-lan', 'wg0']);
  assert.equal(qos.devices.includes('lo'), false);

  const rv = await loadRoutesAndVlans();
  assert.equal(rv.bridges.includes('br-guest'), true);
  assert.equal(rv.bridges.includes('br-lan'), true);
});

test('Wireless LuCI Operating Frequency (Mode, Channel+MHz, Width) and Firewall rule protocol parity', async () => {
  // Channel + MHz formatting from iwinfo.freqlist
  const chOpts = channelOptions('5', '36', [{ channel: '36', mhz: 5180 }, { channel: '40', mhz: 5200 }]);
  assert.equal(channelOptionLabel(chOpts[0]), 'auto');
  assert.equal(channelOptionLabel(chOpts[1]), '36 (5180 MHz)');
  assert.equal(chOpts[1].channel, '36');

  // Mode + Width derived from iwinfo.hwmodes & iwinfo.htmodes, writing exact UCI htmode keys
  const modes5 = supportedWifiModes(['a', 'n', 'ac', 'ax'], ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'HE20', 'HE40', 'HE80'], '5', 'HE80');
  assert.deepEqual(modes5, ['Legacy', 'N', 'AC', 'AX']);
  assert.equal(wifiModeFromHtmode('HE80'), 'AX');
  const axWidths = widthOptionsForMode('AX', '5', ['HT20', 'HT40', 'VHT80', 'HE20', 'HE40', 'HE80'], 'HE80');
  assert.deepEqual(axWidths.map((w) => [w.value, w.label]), [['HE20', '20 MHz'], ['HE40', '40 MHz'], ['HE80', '80 MHz']]);
  assert.equal(switchWifiMode('HE80', 'AC', '5', ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80']), 'VHT80');
  assert.equal(switchWifiMode('VHT80', 'N', '5', ['HT20', 'HT40', 'VHT80']), 'HT40');
  assert.equal(switchWifiMode('HT40', 'Legacy', '5', ['HT20', 'HT40']), 'NOHT');

  // 'all' stays 'all'; without a protocol fw4 takes TCP and UDP (container, HW-123)
  installMockFetch((obj, method, params) => {
    if (obj === 'uci' && method === 'get' && params.config === 'firewall') {
      return {
        values: {
          r1: { '.type': 'rule', name: 'Allow-Ping', src: 'wan', target: 'ACCEPT', proto: 'icmp' },
          r2: { '.type': 'rule', name: 'Allow-Any-Explicit', src: 'lan', dest: 'wan', target: 'ACCEPT', proto: 'all' },
          r3: { '.type': 'rule', name: 'Allow-Any-Omitted', src: 'lan', dest: 'wan', target: 'ACCEPT' }
        }
      };
    }
    return {};
  });
  const fwRules = await loadRules();
  assert.deepEqual(fwRules.map((r) => [r.name, r.proto]), [
    ['Allow-Ping', 'icmp'],
    ['Allow-Any-Explicit', 'all'],
    ['Allow-Any-Omitted', 'tcp udp']
  ]);

  // Wireless security options match OpenWrt 25.12 LuCI keys & labels
  assert.deepEqual(ENC_OPTIONS.map((o) => o.v), [
    'psk2', 'sae', 'sae-mixed', 'sae-compat', 'psk-mixed', 'psk', 'owe', 'none'
  ]);
  assert.deepEqual(WIFI_ENC_LABELS.map((o) => o.value), ENC_OPTIONS.map((o) => o.v));
  assert.deepEqual(bandEncOptions('6').map((o) => o.v), ['sae', 'owe']);
  assert.equal(wifiQrPayload('MyNet', 'secret123', 'sae-compat'), 'WIFI:T:WPA;S:MyNet;P:secret123;H:false;;');
  assert.equal(wifiQrPayload('OpenNet', 'ignored', 'owe'), 'WIFI:T:nopass;S:OpenNet;P:;H:false;;');
});
