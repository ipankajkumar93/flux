// U-ROAM-HEALTH (approved plan AUDIT/PLAN-MESH-ROAMING.md): Roaming health checks on the Gateway, shared by Config
// Health (audit.ts) and the Mesh Wi-Fi page (plugin API → readGatewayRoamingHealth / fixGatewayRoamingHealth).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { ROAM_RULES, roamingHealthIssues, type RoamHealthInput } from '../src/lib/roamingHealth';
import { applyAuditFixes, auditRouterSnapshot, readGatewayRoamingHealth, fixGatewayRoamingHealth, runFleetConfigAudit } from '../src/lib/audit';

const ap = (o: Record<string, string> = {}) => ({
  '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'sae-mixed', key: 'Secret123!abc',
  ieee80211r: '1', ft_over_ds: '0', ieee80211k: '1', ieee80211v: '1', bss_transition: '1', ...o
});
const healthy = (): RoamHealthInput => ({
  wireless: { radio1: { '.type': 'wifi-device', band: '5g' }, home: ap() },
  usteer: { '@usteer[0]': { '.type': 'usteer', network: 'lan' } },
  usteerPresent: true, usteerActive: true, dawnActive: false,
  usteerPeers: ['192.168.1.2'],
  adoptedPeers: [{ ip: '192.168.1.2', name: 'OpenWrt' }]
});
const ids = (i: RoamHealthInput) => roamingHealthIssues(i).map((x) => `${x.ruleId}:${x.subject}`);

test('a healthy mesh has no roaming findings', () => {
  assert.deepEqual(ids(healthy()), []);
});

test('each roaming requirement is checked on the main LAN APs with 802.11r on', () => {
  const h = healthy();
  h.wireless = {
    home: ap({ ieee80211k: '0' }),
    home2: ap({ ssid: 'Home2', bss_transition: '0', ieee80211k: '1' }),
    md: ap({ ssid: 'Md', mobility_domain: 'abcd' }),
    md5: ap({ ssid: 'Md' }),
    rnd: ap({ ssid: 'Rnd', macaddr: 'random' }),
    // Not roaming between routers: 802.11r off, guest network, turned off, client mode.
    off: ap({ ssid: 'Off', ieee80211r: '0', ieee80211k: '0' }),
    guest: ap({ ssid: 'Guest', network: 'guest', ieee80211k: '0' }),
    dis: ap({ ssid: 'Dis', disabled: '1', macaddr: 'random' }),
    sta: ap({ mode: 'sta', ieee80211k: '0' })
  };
  assert.deepEqual(ids(h), ['roam-kv-off:home', 'roam-kv-off:home2', 'roam-random-bssid:rnd', 'roam-mobility-domain:md']);
  const md = roamingHealthIssues(h).find((x) => x.ruleId === 'roam-mobility-domain')!;
  assert.match(md.description, /differs between bands/);
  const basic = roamingHealthIssues({ ...h, wnm: false, wireless: { x: ap({ bss_transition: '0', ieee80211v: '0' }) } });
  assert.deepEqual(basic, [], 'wpad without 802.11v: 802.11k alone is complete (as flux.mesh set_roaming writes)');
  const basicK = roamingHealthIssues({ ...h, wnm: false, wireless: { x: ap({ ieee80211k: '0', bss_transition: '0' }) } });
  assert.equal(basicK[0].meta?.wnm, '0', 'its fix writes 802.11k only');
  assert.equal(md.meta?.section, 'md');
});

test('U-FT-KEYHOLDER: a written ft_psk_generate_local 1 is flagged on WPA3 / mixed / Enterprise, not on WPA2-PSK', () => {
  const h = healthy();
  h.wireless = {
    mixed: ap({ ft_psk_generate_local: '1' }),
    wpa3: ap({ ssid: 'W3', encryption: 'sae', ft_psk_generate_local: '1' }),
    ent: ap({ ssid: 'Ent', encryption: 'wpa2+ccmp', ft_psk_generate_local: '1' }),
    psk2: ap({ ssid: 'P2', encryption: 'psk2+ccmp', ft_psk_generate_local: '1' }),
    pskm: ap({ ssid: 'Pm', encryption: 'psk-mixed', ft_psk_generate_local: '1' }),
    zero: ap({ ssid: 'Z', ft_psk_generate_local: '0' }),
    unset: ap({ ssid: 'U' })
  };
  assert.deepEqual(ids(h), ['roam-ft-key-local:mixed', 'roam-ft-key-local:wpa3', 'roam-ft-key-local:ent']);
  assert.match(roamingHealthIssues(h)[0].description, /about 5 seconds/);
});

test('usteer: stopped, wrong network, an Adopted AP it does not hear; dawn or no usteer skips them', () => {
  assert.deepEqual(ids({ ...healthy(), usteerActive: false }), ['roam-usteer-stopped:usteer'], 'stopped: peer check skipped');
  assert.deepEqual(ids({ ...healthy(), usteer: { u: { '.type': 'usteer', network: 'wan' } } }), ['roam-usteer-network:usteer']);
  const miss = roamingHealthIssues({ ...healthy(), usteerPeers: [] });
  assert.deepEqual(miss.map((x) => x.ruleId), ['roam-peer-missing']);
  assert.equal(miss[0].fixable, false, 'a LAN/VLAN problem: explained, not auto-fixed');
  assert.match(miss[0].title, /OpenWrt/);
  assert.deepEqual(ids({ ...healthy(), usteerPeers: null }), [], 'remote_hosts unreadable: not guessed');
  assert.deepEqual(ids({ ...healthy(), usteerActive: false, dawnActive: true }), [], 'dawn is the engine');
  assert.deepEqual(ids({ ...healthy(), usteerPresent: false, usteerActive: false }), []);
});

test('Config Health shows them on the Gateway of a mesh only', () => {
  const snap = {
    ip: '192.168.1.1', name: 'GW', role: 'gateway' as const,
    wireless: { home: ap({ ieee80211k: '0' }) }, usteer: { u: { '.type': 'usteer', network: 'lan' } },
    usteerPresent: true, usteerActive: true, dawnActive: false, usteerPeers: [] as string[]
  };
  const ctx = { gatewayIp: '192.168.1.1', hasAdoptedBeacons: true, adoptedPeers: [{ ip: '192.168.1.2', name: 'AP' }] };
  const got = auditRouterSnapshot(snap, ctx).findings.filter((f) => (ROAM_RULES as readonly string[]).includes(f.ruleId));
  assert.deepEqual(got.map((f) => f.id), ['192.168.1.1:roam-kv-off:home', '192.168.1.1:roam-peer-missing:192.168.1.2']);
  assert.ok(got.every((f) => f.category === 'misconfig'));
  assert.equal(auditRouterSnapshot(snap, { ...ctx, hasAdoptedBeacons: false }).findings.filter((f) => f.ruleId.startsWith('roam-')).length, 0, 'no mesh: nothing to roam between');
  assert.equal(auditRouterSnapshot({ ...snap, role: 'adopt' }, ctx).findings.filter((f) => f.ruleId.startsWith('roam-')).length, 0, 'set on the Gateway');
});

const handlers = (over: Record<string, () => unknown> = {}) => ({
  'flux.mesh.status': () => ({ role: 'controller' }),
  'flux.mesh.nodes': () => ({ nodes: [
    { ip: '192.168.1.1', name: 'GW', role: 'controller', self: true },
    { ip: '192.168.1.2', name: 'AP', role: 'agent', mode: 'adopt' },
    { ip: '192.168.1.3', name: 'Mon', role: 'agent', mode: 'monitor' }
  ] }),
  'flux.mesh.info': () => ({ usteer: true, dawn: false, usteer_active: true, dawn_active: false }),
  'usteer.remote_hosts': () => ({ '192.168.1.2': { id: 1 } }),
  'uci.apply': () => ({}),
  'uci.confirm': () => ({}),
  'luci.getUnixtime': () => ({ result: Math.floor(Date.now() / 1000) }),
  'system.info': () => ({ localtime: Math.floor(Date.now() / 1000) }),
  'system.board': () => ({ hostname: 'GW', release: { builddate: '1792273538' } }),
  ...over
});

test('Mesh page reader: Gateway with an Adopted AP; the Monitored AP is not a roaming peer', async () => {
  const r = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', ipaddr: '192.168.1.1' } },
      wireless: { radio1: { '.type': 'wifi-device', band: '5g' }, home: ap({ macaddr: 'random' }) },
      usteer: { u: { '.type': 'usteer', network: 'lan' } }
    },
    handlers: handlers()
  });
  try {
    const h = await readGatewayRoamingHealth();
    assert.ok(h);
    assert.equal(h.peers, 1);
    assert.deepEqual(h.findings.map((f) => f.ruleId), ['roam-random-bssid'], 'Mon (monitored) not expected in usteer');
    const res = await fixGatewayRoamingHealth(h);
    assert.equal(res.applied, 1);
    assert.equal((r.uci.wireless.home as Record<string, unknown>).macaddr, undefined, 'fixed address again (option removed)');
    assert.equal((r.uci.wireless.home as Record<string, unknown>).ssid, 'Home');
  } finally {
    r.restore();
  }
});

test('Mesh page reader: nothing on an Adopted AP, nothing to check without Adopted APs', async () => {
  let r = createMockRouter({ handlers: handlers({ 'flux.mesh.status': () => ({ role: 'agent', mode: 'adopt' }) }) });
  try { assert.equal(await readGatewayRoamingHealth(), null); } finally { r.restore(); }
  r = createMockRouter({ handlers: handlers({ 'flux.mesh.nodes': () => ({ nodes: [] }) }) });
  try {
    const h = await readGatewayRoamingHealth();
    assert.deepEqual(h && { peers: h.peers, n: h.findings.length }, { peers: 0, n: 0 });
  } finally { r.restore(); }
});

test('fixes: 802.11k/v on, a roaming code per name, usteer on the LAN, usteer started; peer-missing is never "fixed"', async () => {
  const r = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', ipaddr: '192.168.1.1' } },
      wireless: {
        radio1: { '.type': 'wifi-device', band: '5g' },
        home: ap({ mobility_domain: '4f57', ieee80211k: '0', ieee80211v: '0', bss_transition: '0' }),
        md: ap({ ssid: 'Md', mobility_domain: '1234' }),
        md5: ap({ ssid: 'Md' }),
        keys: ap({ ssid: 'Keys', ft_psk_generate_local: '1' })
      },
      usteer: { u: { '.type': 'usteer', network: 'wan' } }
    },
    handlers: handlers({
      'flux.mesh.info': () => ({ usteer: true, dawn: false, usteer_active: false, dawn_active: false }),
      'usteer.remote_hosts': () => ({}),
      'rc.init': () => ({})
    })
  });
  try {
    const report = await runFleetConfigAudit();
    const roam = report.findings.filter((f) => f.ruleId.startsWith('roam-'));
    assert.deepEqual(roam.map((f) => f.ruleId).sort(), ['roam-ft-key-local', 'roam-kv-off', 'roam-mobility-domain', 'roam-usteer-network', 'roam-usteer-stopped']);
    const res = await applyAuditFixes(roam, { gatewayIp: report.gatewayIp });
    assert.deepEqual(res.failed, []);
    assert.equal(res.applied, 5);
    const w = r.uci.wireless as Record<string, Record<string, unknown>>;
    assert.deepEqual([w.home.ieee80211k, w.home.ieee80211v, w.home.bss_transition], ['1', '1', '1']);
    assert.equal(w.md.mobility_domain, undefined, 'OpenWrt makes it from the name');
    assert.equal(w.home.mobility_domain, '4f57', 'the only network with it: left alone');
    assert.equal(w.keys.ft_psk_generate_local, undefined, 'removed: OpenWrt shares the keys (WPA3)');
    assert.equal(w.keys.ieee80211r, '1');
    assert.equal((r.uci.usteer.u as Record<string, unknown>).network, 'lan');
    const rc = r.calls.filter((c) => `${c.object}.${c.method}` === 'rc.init').map((c) => `${(c.params as { name: string }).name}:${(c.params as { action: string }).action}`);
    assert.deepEqual(rc, ['usteer:enable', 'usteer:restart']);
  } finally {
    r.restore();
  }
});

test('U-FT-KEYHOLDER: Flux never writes ft_psk_generate_local; turning roaming on removes an old 1', async () => {
  const { fastRoamingOptions } = await import('../src/lib/wireless');
  assert.deepEqual(fastRoamingOptions('sae-mixed'), { ieee80211r: '1', ft_over_ds: '0' });
  assert.deepEqual(fastRoamingOptions('psk2'), { ieee80211r: '1', ft_over_ds: '0' });
  const mesh = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
  assert.doesNotMatch(mesh, /set wireless\.\$s\.ft_psk_generate_local|c\.set\("wireless", targetSec, "ft_psk_generate_local"/, 'set_roaming and the AP apply never write it');
  assert.match(mesh, /uci -q delete wireless\.\$s\.ft_psk_generate_local/, 'Seamless roaming on removes it');
  assert.match(mesh, /c\.delete\("wireless", targetSec, "ft_psk_generate_local"\)/, 'the Adopted AP sync removes it');
  for (const f of ['src/lib/wireless.ts', 'src/lib/apMode.ts', 'src/lib/audit.ts']) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /ft_psk_generate_local: '1'|ft_psk_generate_local = '1'/, `${f} never writes 1`);
  }
});

test('Mesh page card: shown on the Gateway, Refresh / Fix wired, the same words as Config Health', () => {
  const src = readFileSync('public/plugins/mesh/mesh.js', 'utf8');
  assert.match(src, /<h2>Roaming health<\/h2>/);
  assert.ok(src.indexOf('<div class="mx-health-slot">') < src.indexOf('<h2>Smart Wi-Fi &amp; Roaming</h2>'), 'Roaming health sits above Smart Wi-Fi & Roaming (user 2026-12-24)');
  assert.match(src, /status\.role === 'agent' \? '' : `<div class="mx-health-slot">/, 'not on an AP');
  assert.match(src, /api\.mesh\.roamingHealth\(\)/);
  // Auto-check every 60 s with the page's refresh, quietly (user 2026-12-24); badge like Routers in this mesh.
  assert.match(src, /void checkHealth\(background && healthState !== 'idle'\)/);
  assert.match(src, /<h2>Roaming health<\/h2>\$\{chip\}\s*\$\{autoBadge\(\)\}/);
  assert.match(src, /querySelectorAll\('\.mx-ar-t'\)/, 'every countdown badge ticks');
  assert.match(src, /api\.mesh\.fixRoaming\(health, pick\.map/);
  assert.match(src, /removeEventListener\('click', onHealthClick\)/, 'listener removed on unmount');
  const pluginApi = readFileSync('src/lib/pluginApi.ts', 'utf8');
  assert.match(pluginApi, /roamingHealth: async \(\) => \(await import\('\.\/audit'\)\)\.readGatewayRoamingHealth\(\)/);
});

test('HW-169: enabled-but-stopped usteer is reported as roam-usteer-stopped even if flux.mesh info says active', async () => {
  const r = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', ipaddr: '192.168.1.1' } },
      wireless: {
        radio1: { '.type': 'wifi-device', band: '5g' },
        home: ap({ ssid: 'Home' })
      },
      usteer: { u: { '.type': 'usteer', network: 'lan' } }
    },
    handlers: handlers({
      'flux.mesh.info': () => ({ usteer: true, dawn: false, usteer_active: true, dawn_active: false }),
      'rc.list': () => ({ usteer: { start: 50, enabled: true, running: false } }),
      'usteer.remote_hosts': () => ({})
    })
  });
  try {
    const report = await runFleetConfigAudit();
    const roam = report.findings.filter((f) => f.ruleId === 'roam-usteer-stopped');
    assert.equal(roam.length, 1, 'enabled-but-stopped usteer must be flagged');
  } finally {
    r.restore();
  }
  const meshSh = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
  assert.match(meshSh, /json_add_boolean usteer_active "\$\(_daemon_running usteer usteerd/);
});

test('HW-173: usteer.remote_hosts replying [0] (no data) means zero peers heard and flags roam-peer-missing', async () => {
  const r = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', ipaddr: '192.168.1.1' } },
      wireless: {
        radio1: { '.type': 'wifi-device', band: '5g' },
        home: ap({ ssid: 'Home' })
      },
      usteer: { u: { '.type': 'usteer', network: 'lan' } }
    },
    handlers: handlers({
      'usteer.remote_hosts': () => undefined
    })
  });
  try {
    const h = await readGatewayRoamingHealth();
    assert.ok(h);
    assert.deepEqual(
      h.findings.map((f) => f.ruleId),
      ['roam-peer-missing'],
      'empty [0] reply must report the Adopted AP as not heard instead of skipping the check'
    );
  } finally {
    r.restore();
  }
});
