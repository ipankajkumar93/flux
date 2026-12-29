import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import { GATEWAY_ONLY_PAGES, HUBS, nav } from '../src/lib/nav';
import { isAdoptedAp, refreshMeshMembership } from '../src/lib/meshMembership';

test('gateway-only pages are real routes, and only an Adopted AP gets the Managed by Gateway panel', async () => {
  const routes = new Set([...Object.values(HUBS).flatMap((h) => h.tabs.map((t) => t.id)), ...nav.flatMap((g) => g.items.map((i) => i.id))]);
  for (const id of Object.keys(GATEWAY_ONLY_PAGES)) assert.ok(routes.has(id), `${id} is a route`);
  // Pages an Adopted AP must keep: its own Wi-Fi radio tuning, LAN view, mesh, Beacons, system.
  // (Parental Controls became Gateway-only in U-AP-MANAGED, 2026-12-23.)
  for (const keep of ['main-wi-fi', 'local-network', 'mesh-wi-fi', 'beacons', 'devices', 'administration', 'software']) assert.equal(GATEWAY_ONLY_PAGES[keep], undefined, keep);

  for (const [st, adopted] of [[{ role: 'agent', mode: 'adopt', gateway_ip: '192.168.1.1' }, true], [{ role: 'agent', mode: 'monitor' }, false], [{ role: 'controller' }, false], [{ role: 'standalone' }, false]] as const) {
    const r = createMockRouter({ handlers: { 'flux.mesh.status': () => st } });
    try {
      await refreshMeshMembership(true);
      assert.equal(get(isAdoptedAp), adopted, JSON.stringify(st));
    } finally { r.restore(); }
  }
});

test('saveLan refuses to turn DHCP on for an Adopted AP (it would be a second DHCP server on the Gateway network)', async () => {
  const { saveLan } = await import('../src/lib/lan');
  const r = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.2', netmask: '255.255.255.0' } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ignore: '1' } }
    },
    handlers: { 'flux.mesh.status': () => ({ role: 'agent', mode: 'adopt' }) }
  });
  try {
    await assert.rejects(
      saveLan({ ipaddr: '192.168.1.2', netmask: '255.255.255.0', dhcp: true, start: '100', limit: '150', leasetime: '12h', dhcpDnsOption: '' }),
      /Adopted AP/
    );
  } finally { r.restore(); }
});

test('an Adopted AP is not offered apps for Gateway-only pages', async () => {
  const { featureAppsFor, FEATURE_APPS } = await import('../src/lib/software');
  const ids = featureAppsFor(true).map((a) => a.id);
  for (const gone of ['sqm', 'ddns', 'upnp', 'dualwan', 'adblock', 'banip']) assert.ok(!ids.includes(gone), gone);
  for (const kept of ['tailscale', 'vnstat', 'ksmbd']) assert.ok(ids.includes(kept), kept);
  assert.equal(featureAppsFor(false).length, FEATURE_APPS.length);
});
