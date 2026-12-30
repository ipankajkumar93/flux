// HIL HW-13: a provider DNS preset left `noresolv '0'`, so dnsmasq kept the ISP resolvers and sent
// most queries there. HW-14: a new local domain suffix left `local '/lan/'`, so unknown names under
// the new suffix went to the internet DNS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { noresolvFor, localFollowingDomain, saveDnsCfg, type DnsCfg } from '../src/lib/lan';
import { PUBLIC_DNS } from '../src/lib/defaults';

test('HW-13 noresolvFor: provider preset -> 1, ISP -> 0, custom keeps the loaded value', () => {
  assert.equal(noresolvFor(false, [...PUBLIC_DNS.cloudflare], false), true);
  assert.equal(noresolvFor(false, [...PUBLIC_DNS.quad9], false), true);
  assert.equal(noresolvFor(true, [], true), false, 'ISP needs the provider resolvers');
  assert.equal(noresolvFor(false, [], true), false, 'no servers at all: never cut dnsmasq off');
  assert.equal(noresolvFor(false, ['192.168.0.53'], false), false, 'custom: loaded value (C-11)');
  assert.equal(noresolvFor(false, ['192.168.0.53'], true), true);
  assert.equal(noresolvFor(false, ['1.1.1.1'], false), false, 'only part of a preset is custom');
});

test('HW-14 localFollowingDomain: follows only the plain /<old>/ value', () => {
  assert.equal(localFollowingDomain('/lan/', 'lan', 'hil'), '/hil/');
  assert.equal(localFollowingDomain('/lan/', '', 'home'), '/home/', 'no domain option means lan');
  assert.equal(localFollowingDomain('/lan/', 'lan', 'lan'), null, 'unchanged suffix');
  assert.equal(localFollowingDomain('/corp/', 'lan', 'hil'), null, 'custom local stays');
  assert.equal(localFollowingDomain('', 'lan', 'hil'), null, 'no local: none added');
});

test('HW-13/14 saveDnsCfg writes the moved local and the given noresolv; Lan.svelte passes noresolvFor', async () => {
  const router = createMockRouter({ uci: { dhcp: { cfg01: { '.type': 'dnsmasq', domain: 'lan', local: '/lan/', noresolv: '0' } } } });
  const base: DnsCfg = {
    id: 'cfg01', domain: 'hil', rebindProtection: true, rebindDomains: [], boguspriv: true, authoritative: true, logqueries: false,
    servers: [...PUBLIC_DNS.cloudflare], noresolv: noresolvFor(false, [...PUBLIC_DNS.cloudflare], false)
  };
  try {
    await saveDnsCfg(base);
    assert.equal(router.uci.dhcp.cfg01.local, '/hil/');
    assert.equal(router.uci.dhcp.cfg01.domain, 'hil');
    assert.equal(router.uci.dhcp.cfg01.noresolv, '1');
    router.uci.dhcp.cfg01.local = '/corp/';
    await saveDnsCfg({ ...base, domain: 'home' });
    assert.equal(router.uci.dhcp.cfg01.local, '/corp/', 'custom local untouched');
  } finally {
    router.restore();
  }
  const lan = readFileSync('src/screens/Lan.svelte', 'utf8');
  assert.match(lan, /saveDnsCfg\(\{ \.\.\.dns, servers, noresolv: noresolvFor\(dnsUseIsp, servers, dns\.noresolv\) \}\)/);
});
