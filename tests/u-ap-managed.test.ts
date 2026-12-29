// U-AP-MANAGED (2026-12-23): on an Adopted AP, Parental Controls, VPN, IPv6 and LAN → DNS & Local
// Names are the Gateway's job, and static addresses are set on the Gateway.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import { GATEWAY_ONLY_PAGES, GATEWAY_ONLY_TABS, HUBS, gatewayOnlyTabReason, nav } from '../src/lib/nav';
import {
  gatewayFluxUrl,
  isAdopted,
  isAdoptedAp,
  meshMembership,
  refreshMeshMembership,
  staticLeasePlace,
  staticLeasesOnGateway
} from '../src/lib/meshMembership';

const ADOPT = { role: 'agent', mode: 'adopt', gateway_ip: '192.168.1.1' };
const SESSIONS = [
  [ADOPT, true],
  [{ role: 'agent', mode: 'monitor', gateway_ip: '192.168.1.1' }, false],
  [{ role: 'controller' }, false],
  [{ role: 'standalone' }, false]
] as const;

test('Parental Controls, VPN and IPv6 are Gateway-only pages with a plain-language reason', () => {
  const routes = new Set([
    ...Object.values(HUBS).flatMap((h) => h.tabs.map((t) => t.id)),
    ...nav.flatMap((g) => g.items.map((i) => i.id))
  ]);
  for (const id of ['parental-controls', 'wireguard-openvpn', 'ipv6']) {
    assert.ok(routes.has(id), `${id} is a route`);
    assert.match(GATEWAY_ONLY_PAGES[id] ?? '', /Gateway/, id);
  }
  // Tailscale is its own page and keeps working on an Adopted AP (remote access to the AP itself).
  assert.equal(GATEWAY_ONLY_PAGES.tailscale, undefined);
});

test('LAN → DNS & Local Names is a Gateway-only tab; the other LAN tabs stay', () => {
  assert.match(gatewayOnlyTabReason('local-network', 'dns-local-names'), /Gateway's DNS/);
  for (const tab of ['ip-dhcp', 'interfaces', 'active-leases', 'ports-routes']) assert.equal(gatewayOnlyTabReason('local-network', tab), '', tab);
  assert.equal(gatewayOnlyTabReason('nope', 'dns'), '');
  assert.deepEqual(Object.keys(GATEWAY_ONLY_TABS), ['local-network']);
});

test('the managed panel is chosen only for an adopted session (page and tab)', async () => {
  for (const [st, adopted] of SESSIONS) {
    const r = createMockRouter({ handlers: { 'flux.mesh.status': () => st } });
    try {
      await refreshMeshMembership(true);
      assert.equal(get(isAdoptedAp), adopted, JSON.stringify(st));
    } finally {
      r.restore();
    }
  }
  // The screens use exactly that store with the maps (no second decision of their own).
  const lazy = readFileSync('src/components/LazyScreen.svelte', 'utf8');
  assert.match(
    lazy,
    /\{#if \$isAdoptedAp && GATEWAY_ONLY_PAGES\[id\]\}\s*<ManagedByGateway reason=\{GATEWAY_ONLY_PAGES\[id\]/
  );
  const lan = readFileSync('src/screens/Lan.svelte', 'utf8');
  assert.match(
    lan,
    /\{:else if \$isAdoptedAp && gatewayOnlyTabReason\('local-network', tab\)\}\s*<ManagedByGateway head=\{false\} reason=\{gatewayOnlyTabReason\('local-network', tab\)\} \/>/
  );
  // ...and the tab check comes before any tab's own settings.
  assert.ok(lan.indexOf("gatewayOnlyTabReason('local-network', tab)}") < lan.indexOf("{:else if tab === 'ip-dhcp'}"));
});

test('static addresses: set on the Gateway for an Adopted AP only', async () => {
  for (const [st, adopted] of SESSIONS) {
    assert.equal(
      staticLeasesOnGateway({ role: st.role, mode: 'mode' in st ? st.mode : '' }),
      adopted,
      JSON.stringify(st)
    );
    const r = createMockRouter({ handlers: { 'flux.mesh.status': () => st } });
    try {
      await refreshMeshMembership(true);
      assert.equal(staticLeasesOnGateway(get(meshMembership)), adopted, JSON.stringify(st));
      assert.equal(isAdopted(get(meshMembership)), adopted);
    } finally {
      r.restore();
    }
  }
  // An agent whose mode is not reported yet counts as adopted (the safer reading, as isAdoptedAp).
  assert.equal(staticLeasesOnGateway({ role: 'agent', mode: '' }), true);
  const files = [
    'src/screens/Devices.svelte',
    'src/components/lan/LanLeasesTab.svelte',
    'src/components/devices/DeviceIpCell.svelte',
    'src/components/drawer/DrawerAddress.svelte'
  ];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.match(src, /staticLeasePlace\(\$meshMembership\)/, f);
    assert.match(src, /<StaticOnGateway( short)? \/>/, f);
  }
  // Every "Make static" button sits behind the one decision, and only once it is known.
  const leases = readFileSync('src/components/lan/LanLeasesTab.svelte', 'utf8');
  assert.equal(leases.match(/\{#if canMakeStatic\}/g)?.length, 2);
  assert.match(leases, /canMakeStatic = \$derived\(place === 'here' && !\$session\.readOnly\)/);
  const dev = readFileSync('src/screens/Devices.svelte', 'utf8');
  assert.match(
    dev,
    /\{#if staticLeasePlace\(\$meshMembership\) === 'gateway'\}\s*<StaticOnGateway \/>\s*\{:else if staticLeasePlace\(\$meshMembership\) === 'here' && !\$session\.readOnly\}\s*<button class="btn primary" onclick=\{\(\) => \(showAdd = true\)\}/
  );
  // Table "Reserve <ip>" / Save / Delete: the Gateway link on adopt, nothing while pending, then the old controls.
  const table = readFileSync('src/components/devices/DeviceIpCell.svelte', 'utf8');
  assert.match(
    table,
    /<\/script>\s*\{#if staticPlace === 'gateway'\}\s*<StaticOnGateway short \/>\s*\{:else if staticPlace === 'pending'\}\s*<!--[^>]*-->\s*\{:else if r\.reservedIp\}/
  );
  // Drawer Static IP: input + Save + Delete only when the place is 'here'.
  const drawer = readFileSync('src/components/drawer/DrawerAddress.svelte', 'utf8');
  const gw = drawer.indexOf("{#if staticPlace === 'gateway'}");
  const here = drawer.indexOf("{:else if staticPlace === 'here'}");
  assert.ok(
    gw > 0 && here > gw && drawer.indexOf('id="dr-ip"') > here && drawer.indexOf('onclick={onUnreserve}') > here
  );
});

test('static-address actions wait for the first membership read, and a failed read keeps them', async () => {
  assert.equal(staticLeasePlace({ role: '', mode: '', loaded: false }), 'pending');
  // Even an agent role does not decide before the read has finished (logout resets to EMPTY).
  assert.equal(staticLeasePlace({ role: 'agent', mode: 'adopt', loaded: false }), 'pending');
  assert.equal(staticLeasePlace({ role: 'agent', mode: 'adopt', loaded: true }), 'gateway');
  assert.equal(staticLeasePlace({ role: 'agent', mode: 'monitor', loaded: true }), 'here');
  assert.equal(staticLeasePlace({ role: 'controller', mode: 'adopt', loaded: true }), 'here');
  // Read finished with no role (flux.mesh missing or failing): not adopted, actions stay.
  assert.equal(staticLeasePlace({ role: '', mode: '', loaded: true }), 'here');

  meshMembership.set({ role: '', mode: '', gatewayIp: '', loaded: false });
  const missing = createMockRouter({
    handlers: {
      'flux.mesh.status': () => {
        throw new Error('Object not found');
      }
    }
  });
  try {
    await refreshMeshMembership(true);
    assert.equal(get(meshMembership).loaded, true);
    assert.equal(staticLeasePlace(get(meshMembership)), 'here');
  } finally {
    missing.restore();
  }
  meshMembership.set({ role: '', mode: '', gatewayIp: '', loaded: false });
  const absent = createMockRouter({});
  try {
    await refreshMeshMembership(true);
    assert.equal(staticLeasePlace(get(meshMembership)), 'here');
  } finally {
    absent.restore();
  }
});

test('the Gateway link is built only from an IPv4 address and keeps the page protocol', () => {
  assert.equal(gatewayFluxUrl('192.168.1.1', 'https:'), 'https://192.168.1.1/flux/');
  assert.equal(gatewayFluxUrl('192.168.1.1', 'http:'), 'http://192.168.1.1/flux/');
  assert.equal(gatewayFluxUrl('192.168.1.1', 'javascript:'), 'http://192.168.1.1/flux/');
  for (const bad of ['', 'evil.example', '1.2.3.4/x', '"><img>', '300.1.1.1'])
    assert.equal(gatewayFluxUrl(bad, 'https:'), '', bad);
});
