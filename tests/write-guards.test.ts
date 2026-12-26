// U-GUARDS: the last check before a value reaches UCI (S-32), service reloads inside the rollback window (S-37),
// plugins cannot apply without a way back (S-38), what deleting a Wi-Fi network costs (S-39), unused grants (S-41).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { hasControlChar } from '../src/lib/validate';
import { createUbusClient, uciAdd, uciSet } from '../src/lib/ubus';
import { setDefaultPage } from '../src/lib/system';
import { makeApi } from '../src/lib/pluginApi';
import { applyAuditFixes, type AuditFinding } from '../src/lib/audit';
import { deleteSsidWarnings } from '../src/lib/wirelessRun';
import { httpsUrl, isPlainHttp } from '../src/lib/plainHttp';
import type { WifiRadio, WifiSsid } from '../src/lib/wireless';

const UCI = {
  network: { lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1' } },
  uhttpd: { main: { '.type': 'uhttpd', listen_http: ['0.0.0.0:80'] } }
};

test('a value with a line break or control character never reaches the router; the message names no value', async () => {
  assert.deepEqual(['a\nb', 'a\rb', 'a\0b', 'a\x7fb'].map(hasControlChar), [true, true, true, true]);
  assert.deepEqual(['Küche 5 GHz', 'a\tb', '', '📶'].map(hasControlChar), [false, false, false, false]);

  const router = createMockRouter({ uci: UCI });
  try {
    const secret = 'pw\n\toption x y';
    await assert.rejects(
      uciSet('network', 'lan', { password: secret }),
      (e: Error) => /"password" contains a line break/.test(e.message) && !e.message.includes('option x')
    );
    await assert.rejects(uciSet('network', 'lan', { dns: ['1.1.1.1', '9.9.9.9\n'] }), /"dns"/);
    await assert.rejects(uciSet('network', 'lan\nx', { a: '1' }), /settings name/);
    await assert.rejects(uciAdd('network', 'interface', 'x\n', {}), /settings name/);
    const remote = createUbusClient({ targetIp: '192.168.1.2' });
    await assert.rejects(remote.uciSet('network', 'lan', { descr: 'a\nb' }), /"descr"/);
    assert.equal(
      router.calls.some((c) => c.object === 'uci' && ['set', 'add'].includes(c.method)),
      false,
      'nothing was sent'
    );
    await uciSet('network', 'lan', { descr: 'Küche' });
    assert.ok(
      router.calls.some((c) => c.object === 'uci' && c.method === 'set'),
      'normal text still goes through'
    );
  } finally {
    router.restore();
  }
});

/** Position of the first matching call. */
type Calls = ReturnType<typeof createMockRouter>['calls'];
const at = (calls: Calls, object: string, method: string, name?: string) =>
  calls.findIndex(
    (c) => c.object === object && c.method === method && (!name || JSON.stringify(c.params).includes(name))
  );

test('default page: nothing is reloaded after the change was confirmed', async () => {
  const router = createMockRouter({ uci: UCI });
  try {
    await setDefaultPage(true);
    const confirmed = at(router.calls, 'uci', 'confirm');
    assert.ok(confirmed > 0);
    assert.equal(
      router.calls.slice(confirmed).some((c) => c.object === 'file' && c.method === 'exec'),
      false
    );
  } finally {
    router.restore();
  }
});

test('Config Health: the firewall reloads before the fix is confirmed', async () => {
  const router = createMockRouter({
    uci: {
      ...UCI,
      firewall: {
        r1: { '.type': 'rule', name: 'Allow-Ping', enabled: '0', src: 'wan', proto: 'icmp', target: 'ACCEPT' }
      }
    }
  });
  try {
    const finding = {
      id: 'f1',
      ruleId: 'restore-stock-icmp-rule',
      routerIp: '192.168.1.1',
      routerName: 'R',
      routerRole: 'gateway',
      fixable: true,
      meta: { section: 'r1' }
    } as unknown as AuditFinding;
    const res = await applyAuditFixes([finding], { gatewayIp: '192.168.1.1' });
    assert.equal(res.applied, 1);
    assert.deepEqual(res.failed, []);
    const reload = at(router.calls, 'rc', 'init', 'firewall');
    const applied = at(router.calls, 'uci', 'apply');
    const confirmed = at(router.calls, 'uci', 'confirm');
    assert.ok(applied < reload && reload < confirmed, `apply ${applied}, reload ${reload}, confirm ${confirmed}`);
  } finally {
    router.restore();
  }
});

test('plugins: uciApply() arms the rollback timer like everything else', async () => {
  const router = createMockRouter({ uci: UCI });
  try {
    const api = makeApi();
    await api.ubus.uciSet('network', 'lan', { descr: 'x' });
    await api.ubus.uciApply();
    const apply = router.calls.find((c) => c.object === 'uci' && c.method === 'apply');
    assert.equal(apply?.params.rollback, true);
    assert.ok(at(router.calls, 'uci', 'confirm') > 0);
  } finally {
    router.restore();
  }
});

test('deleting a Wi-Fi network says who is on it and whether it is the last way in', async () => {
  const ap = (ifaceId: string, over: Partial<WifiSsid> = {}) =>
    ({ ifaceId, ifname: ifaceId, ssid: 'Home', network: 'lan', disabled: false, ...over }) as WifiSsid;
  const radio = (ssids: WifiSsid[], disabled = false) => ({ id: 'r', disabled, ssids }) as unknown as WifiRadio;
  const deps = {
    getAssociatedCountsByIfname: async () => ({ a: 2, b: 1 }),
    getExternalConflictWarning: async () => ''
  };
  const both = [radio([ap('a')]), radio([ap('b'), ap('g', { ssid: 'Guest', network: 'guest' })])];

  assert.deepEqual(
    await deleteSsidWarnings(both, (s) => s.ifaceId === 'a', deps),
    ['Connected to it now: 2.'],
    'the other band stays'
  );
  const all = await deleteSsidWarnings(both, (s) => s.ssid === 'Home', deps);
  assert.equal(all[0], 'Connected to it now: 3.');
  assert.match(all[1] ?? '', /last Wi-Fi network that reaches this router/, 'a guest network is no way in');
  assert.equal(
    (await deleteSsidWarnings([radio([ap('a')]), radio([ap('c')], true)], (s) => s.ifaceId === 'a', deps)).length,
    2,
    'a switched-off band is no way in'
  );
  assert.deepEqual(await deleteSsidWarnings(both, (s) => s.ifaceId === 'g', deps), []);
  const foreign = { ...deps, getExternalConflictWarning: async () => 'LuCI has unsaved Wi-Fi changes.' };
  assert.deepEqual(await deleteSsidWarnings(both, (s) => s.ifaceId === 'g', foreign), [
    'LuCI has unsaved Wi-Fi changes.'
  ]);
});

test('the ACL grants nothing Flux does not call', () => {
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')).flux;
  assert.equal(acl.write.ubus['network.wireless'], undefined);
  assert.equal(acl.read.ubus.umdns, undefined);
  assert.deepEqual(acl.read.ubus.usteer, ['remote_hosts']);
  assert.ok(!acl.read.ubus.luci.includes('getRealtimeStats'));
});

test('sign-in warns on plain HTTP, but not on this computer or over HTTPS', () => {
  const loc = (protocol: string, hostname: string) => ({ protocol, hostname, pathname: '/flux/' });
  assert.equal(isPlainHttp(loc('http:', '192.168.1.1')), true);
  assert.equal(isPlainHttp(loc('https:', '192.168.1.1')), false);
  for (const h of ['localhost', '127.0.0.1', '[::1]']) assert.equal(isPlainHttp(loc('http:', h)), false, h);
  assert.equal(httpsUrl(loc('http:', 'router.lan')), 'https://router.lan/flux/');
  assert.match(readFileSync('src/components/Login.svelte', 'utf8'), /\{#if plainHttp\}/);
});
