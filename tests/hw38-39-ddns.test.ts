import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { DDNS_PROVIDERS, DDNS_UPDATER, addDdns, loadDdns } from '../src/lib/ddns';

const DEF = '/usr/share/ddns/default';
const installed = (extra: string[]) => ({
  [DDNS_UPDATER]: { type: 'file' },
  ...Object.fromEntries(extra.map((n) => [`${DEF}/${n}.json`, { type: 'file' }]))
});

// Regression (HW-38, HIL 2026-12-23, VERIFIED ddns-scripts 2.8.7): providers are the router's
// /usr/share/ddns/{default,custom}/*.json (67 on R1), not Flux's 7 built-ins, two of which (No-IP,
// Cloudflare) are not shipped by base ddns-scripts and could never update.
test('HW-38: providers come from the router; a provider it has no file for is refused on Add', async () => {
  const r = createMockRouter({ uci: { ddns: {} }, stats: { ...installed(['duckdns.org', 'desec.io']), '/usr/share/ddns/custom/my.example.json': { type: 'file' } } });
  try {
    const st = await loadDdns();
    assert.deepEqual(st.providers.map((p) => p.value).sort(), ['desec.io', 'duckdns.org', 'my.example']);
    assert.equal(st.providers.find((p) => p.value === 'duckdns.org')?.label, 'DuckDNS (duckdns.org)');
    await assert.rejects(addDdns({ name: '', provider: 'no-ip.com', hostname: 'a.no-ip.org', username: 'u', password: 'p' }), /no definition for no-ip\.com/);
    assert.equal(Object.keys(r.uci.ddns).length, 0, 'nothing written for a missing provider');
    await addDdns({ name: '', provider: 'desec.io', hostname: 'home.dedyn.io', username: '', password: 't' });
    assert.equal(r.uci.ddns.home_dedyn_io?.service_name, 'desec.io');
  } finally {
    r.restore();
  }
  assert.ok(!DDNS_PROVIDERS.some((p) => p.value === 'no-ip.com' || p.value === 'cloudflare.com-v4'), 'fallback lists only base providers');
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as { flux: { read: { ubus: Record<string, string[]>; file: Record<string, string[]> } } };
  assert.ok(acl.flux.read.ubus.file?.includes('list'));
  for (const d of ['/usr/share/ddns/default', '/usr/share/ddns/default/*', '/usr/share/ddns/custom', '/usr/share/ddns/custom/*']) assert.deepEqual(acl.flux.read.file[d], ['list'], d);
  assert.equal(acl.flux.read.file['/usr/share/ddns/list'], undefined, 'the dead list-file grant is gone');
});

// Regression (HW-39, HIL 2026-12-23): apk keeps a changed /etc/config/ddns after `apk del ddns-scripts`;
// Flux kept the DDNS page as installed.
test('HW-39: a leftover /etc/config/ddns without ddns-scripts reads as not installed', async () => {
  const r = createMockRouter({ uci: { ddns: { s1: { '.type': 'service', enabled: '1', service_name: 'duckdns.org' } } } });
  try {
    const st = await loadDdns();
    assert.equal(st.installed, false);
    assert.equal(st.services.length, 0);
  } finally {
    r.restore();
  }
});
