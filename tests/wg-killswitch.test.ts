// U-TD12: WireGuard kill switch. The tunnel moves to its own zone so the LAN→WAN REJECT only hits
// traffic that would leave outside the tunnel (the earlier design also blocked the tunnel itself).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  killSwitchAffectsEveryone,
  killSwitchInputErrors,
  planKillSwitchRules,
  saveKillSwitch,
  splitList,
  WG_KS_FWD_SID,
  WG_KS_PBR_SID,
  WG_KS_ZONE,
  WG_KS_ZONE_SID,
  type WgKillSwitchConfig
} from '../src/lib/wgKillSwitch';
import { deleteWgClient } from '../src/lib/vpn';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const base: WgKillSwitchConfig = { enabled: true, iface: 'vpnc_home', scope: 'all', devices: [], bypass: [] };

function fwBase() {
  return {
    lanz: { '.type': 'zone', name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
    wanz: { '.type': 'zone', name: 'wan', network: ['wan', 'wan6', 'vpnc_home'], masq: '1' },
    fwd1: { '.type': 'forwarding', src: 'lan', dest: 'wan' }
  };
}
function netBase() {
  return {
    lan: { '.type': 'interface', proto: 'static' },
    wan: { '.type': 'interface', proto: 'dhcp' },
    vpnc_home: { '.type': 'interface', proto: 'wireguard', addresses: ['10.9.0.2/32'] },
    peer1: { '.type': 'wireguard_vpnc_home', public_key: 'x' }
  };
}
const rulesOf = (fw: Record<string, Record<string, unknown>>) =>
  Object.values(fw).filter((v) => v['.type'] === 'rule' && String(v.name).startsWith('Flux-WG-KS'));

test('plan: bypass ACCEPT first, then IPv4 and IPv6 REJECT for the same devices', () => {
  const all = planKillSwitchRules({ ...base, bypass: ['203.0.113.10', '198.51.100.0/24'] }, 'lan', 'wan');
  assert.deepEqual(
    all.map((r) => [r.target, r.family]),
    [
      ['ACCEPT', 'ipv4'],
      ['REJECT', 'ipv4'],
      ['REJECT', 'ipv6']
    ]
  );
  assert.deepEqual(all[0]?.dest_ip, ['203.0.113.10', '198.51.100.0/24']);
  assert.equal(all[1]?.src_mac, undefined, 'scope all matches every LAN device');

  const sel = planKillSwitchRules({ ...base, scope: 'selected', devices: ['AA:BB:CC:DD:EE:01'] }, 'lan', 'wan');
  assert.ok(sel.every((r) => r.src_mac?.[0] === 'aa:bb:cc:dd:ee:01'), 'IPv4 and IPv6 rules both match the MAC');
  assert.deepEqual(planKillSwitchRules({ ...base, scope: 'selected', devices: [] }, 'lan', 'wan'), []);
  assert.deepEqual(planKillSwitchRules({ ...base, enabled: false }, 'lan', 'wan'), []);
});

test('input errors are reported, never dropped silently; /0 bypass is refused', () => {
  assert.deepEqual(killSwitchInputErrors({ ...base, enabled: false, iface: '' }), []);
  assert.equal(killSwitchInputErrors(base).length, 0);
  assert.equal(killSwitchInputErrors({ ...base, iface: '' }).length, 1);
  assert.equal(killSwitchInputErrors({ ...base, scope: 'selected', devices: [] }).length, 1);
  assert.match(killSwitchInputErrors({ ...base, scope: 'selected', devices: ['192.168.1.5'] })[0]!, /192\.168\.1\.5/);
  assert.match(killSwitchInputErrors({ ...base, bypass: ['nope'] })[0]!, /nope/);
  assert.match(killSwitchInputErrors({ ...base, bypass: ['0.0.0.0/0'] })[0]!, /around the tunnel/);
  assert.deepEqual(splitList(' a, b  a\nc '), ['a', 'b', 'c']);
  assert.equal(killSwitchAffectsEveryone(base), true);
  assert.equal(killSwitchAffectsEveryone({ ...base, scope: 'selected', devices: ['aa:bb:cc:dd:ee:01'] }), false);
});

test('save moves the tunnel out of the WAN zone into its own zone, adds rules, applies with rollback', async () => {
  const router = createMockRouter({ uci: { firewall: fwBase(), network: netBase(), flux: {} } });
  try {
    await saveKillSwitch(base);
    const fw = router.uci.firewall as Record<string, Record<string, unknown>>;
    assert.deepEqual(fw.wanz?.network, ['wan', 'wan6'], 'tunnel left the WAN zone, so the REJECT cannot hit it');
    assert.equal(fw[WG_KS_ZONE_SID]?.name, WG_KS_ZONE);
    assert.deepEqual(fw[WG_KS_ZONE_SID]?.network, ['vpnc_home']);
    assert.equal(fw[WG_KS_ZONE_SID]?.masq, '1');
    assert.deepEqual([fw[WG_KS_FWD_SID]?.src, fw[WG_KS_FWD_SID]?.dest], ['lan', WG_KS_ZONE]);
    assert.equal(rulesOf(fw).length, 2);
    assert.equal(router.uci.flux.wg_ks?.enabled, '1');
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'apply' && c.params.rollback === true));

    // Re-saving never duplicates; turning off restores the WAN zone membership and removes everything.
    await saveKillSwitch(base);
    assert.equal(rulesOf(router.uci.firewall as never).length, 2);
    await saveKillSwitch({ ...base, enabled: false });
    const fw2 = router.uci.firewall as Record<string, Record<string, unknown>>;
    assert.deepEqual(fw2.wanz?.network, ['wan', 'wan6', 'vpnc_home']);
    assert.equal(fw2[WG_KS_ZONE_SID], undefined);
    assert.equal(fw2[WG_KS_FWD_SID], undefined);
    assert.equal(rulesOf(fw2).length, 0);
  } finally {
    router.restore();
  }
});

test('bypass needs pbr: refused without it, a pbr policy via WAN with it', async () => {
  const noPbr = createMockRouter({ uci: { firewall: fwBase(), network: netBase(), flux: {} } });
  try {
    await assert.rejects(saveKillSwitch({ ...base, bypass: ['203.0.113.10'] }), /pbr/);
    assert.ok(!noPbr.calls.some((c) => c.object === 'uci' && c.method === 'add'), 'nothing staged');
  } finally {
    noPbr.restore();
  }
  const withPbr = createMockRouter({ uci: { firewall: fwBase(), network: netBase(), flux: {}, pbr: {} } });
  try {
    await saveKillSwitch({ ...base, bypass: ['203.0.113.10'] });
    assert.equal(withPbr.uci.pbr?.[WG_KS_PBR_SID]?.dest_addr, '203.0.113.10');
    assert.equal(withPbr.uci.pbr?.[WG_KS_PBR_SID]?.interface, 'wan');
  } finally {
    withPbr.restore();
  }
});

test('a failed firewall read or a non-WireGuard interface aborts before staging anything', async () => {
  const r1 = createMockRouter({
    uci: { firewall: fwBase(), network: netBase(), flux: {} },
    handlers: { 'uci.get': (p) => (p.config === 'firewall' ? ubusError(7) : { values: {} }) }
  });
  try {
    await assert.rejects(saveKillSwitch(base));
    assert.ok(!r1.calls.some((c) => c.object === 'uci' && ['add', 'set', 'delete'].includes(c.method)));
  } finally {
    r1.restore();
  }
  const r2 = createMockRouter({ uci: { firewall: fwBase(), network: netBase(), flux: {} } });
  try {
    await assert.rejects(saveKillSwitch({ ...base, iface: 'wan' }));
    assert.ok(!r2.calls.some((c) => c.object === 'uci' && ['add', 'set', 'delete'].includes(c.method)));
  } finally {
    r2.restore();
  }
});

test('deleting the protected WireGuard client also removes its kill switch', async () => {
  const router = createMockRouter({ uci: { firewall: fwBase(), network: netBase(), flux: {} } });
  try {
    await saveKillSwitch(base);
    await deleteWgClient('vpnc_home');
    const fw = router.uci.firewall as Record<string, Record<string, unknown>>;
    assert.equal(rulesOf(fw).length, 0, 'no REJECT left to cut the LAN off');
    assert.equal(fw[WG_KS_ZONE_SID], undefined);
    assert.equal(router.uci.flux.wg_ks?.enabled, '0');
    assert.equal(router.uci.network.vpnc_home, undefined);
  } finally {
    router.restore();
  }
});

test('card: load/error states, inline errors, Apply disabled when invalid or unchanged, read-only respected', () => {
  const card = readFileSync('src/components/vpn/WgKillSwitchCard.svelte', 'utf8');
  assert.match(card, /loadError/);
  assert.match(card, /disabled=\{busy \|\| !dirty \|\| errors\.length > 0\}/);
  assert.match(card, /\{#if !readOnly\}/);
  assert.doesNotMatch(card, /location\.hostname/);
  assert.doesNotMatch(card, /style="/);
  assert.match(readFileSync('src/components/vpn/VpnClients.svelte', 'utf8'), /<WgKillSwitchCard clients=/);
});
