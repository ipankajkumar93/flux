// Overview "Security + Health" pair: shared Network Doctor cache and the Health card wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readSource, untr } from './helpers/source';
import { get } from 'svelte/store';
import { runDoctor, doctorState, issueCounts, DOCTOR_CACHE_MS, type Finding } from '../src/lib/doctor';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const read = (p: string) => untr(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

const handlers = {
  'network.interface.dump': () => ({
    interface: [{ interface: 'wan', up: true, proto: 'dhcp', 'ipv4-address': [{ address: '198.51.100.7' }], 'dns-server': [] }]
  }),
  'system.info': () => ({ uptime: 100, memory: { total: 1000, available: 500 } }),
  'network.wireless.status': () => ({}),
  'log.read': () => ({ log: [] })
};

test('issueCounts splits warn and crit, ignoring ok', () => {
  const F = (severity: Finding['severity']): Finding => ({ id: 'x', title: '', severity });
  assert.deepEqual(issueCounts([]), { warn: 0, crit: 0 });
  assert.deepEqual(issueCounts([F('ok'), F('warn'), F('warn'), F('crit')]), { warn: 2, crit: 1 });
});

test('runDoctor publishes to doctorState, serves a fresh cache without router calls, shares in-flight runs', async () => {
  doctorState.set({ loading: false, lastRunAt: 0, findings: [] });
  const router = createMockRouter({ handlers });
  try {
    const [a, b] = await Promise.all([runDoctor(DOCTOR_CACHE_MS), runDoctor(DOCTOR_CACHE_MS)]);
    assert.equal(a, b, 'concurrent callers share one run');
    const st = get(doctorState);
    assert.equal(st.loading, false);
    assert.ok(st.lastRunAt > 0);
    assert.ok(st.findings.some((f) => f.id === 'dns' && f.severity === 'warn'), 'no WAN DNS -> warning');
    assert.deepEqual(issueCounts(st.findings), { warn: 1, crit: 0 });

    const callsBefore = router.calls.length;
    const cached = await runDoctor(DOCTOR_CACHE_MS);
    assert.equal(router.calls.length, callsBefore, 'fresh result: no router calls');
    assert.equal(cached, st.findings);

    await runDoctor(0); // Doctor page "Re-run" always re-checks
    assert.ok(router.calls.length > callsBefore);
  } finally {
    router.restore();
  }
});

test('background Doctor run never contacts api.ipify.org (private WAN IP, no cached lookup)', async () => {
  doctorState.set({ loading: false, lastRunAt: 0, findings: [] });
  let ipifyHits = 0;
  const router = createMockRouter({
    handlers: {
      ...handlers,
      'network.interface.dump': () => ({
        interface: [{ interface: 'wan', up: true, proto: 'dhcp', 'ipv4-address': [{ address: '100.64.9.9' }], 'dns-server': ['1.1.1.1'] }]
      })
    },
    fetchRoutes: [{ match: (url) => url.includes('api.ipify.org'), respond: () => { ipifyHits++; return new Response(JSON.stringify({ ip: '203.0.113.10' })); } }]
  });
  try {
    const f = await runDoctor(0, { allowPublicIpLookup: false });
    assert.equal(ipifyHits, 0, 'no third-party request');
    assert.equal(f.some((x) => x.id === 'wan' && x.severity === 'ok'), true);
  } finally {
    router.restore();
  }
});

test('runDoctor reports a crit WAN and clears loading when the router errors', async () => {
  doctorState.set({ loading: false, lastRunAt: 0, findings: [] });
  const router = createMockRouter({
    handlers: { ...handlers, 'network.interface.dump': () => ({ interface: [{ interface: 'wan', up: false }] }), 'log.read': () => ubusError(7) }
  });
  try {
    const f = await runDoctor();
    assert.equal(issueCounts(f).crit, 1);
    assert.equal(get(doctorState).loading, false);
  } finally {
    router.restore();
  }
});

test('Overview: Security and Health share one grid cell; Health shows audit counts + Doctor status', () => {
  const nm = readSource('src/screens/NetworkMap.svelte');
  assert.match(nm, /<div class="hcard-pair">[\s\S]*class="hcard hcard-half"[\s\S]*class="hcard hcard-half hcard-static"/);
  assert.match(nm, /<span class="hcard-ic tone-lime"><Icon name="i-diag" size=\{18\} \/><\/span>\s*<span class="hcard-title">Health<\/span>/, 'same icon as Diagnostics & Logs');
  for (const label of ['Scanned', 'Findings', 'Critical', 'Out-of-sync APs']) assert.ok(nm.includes(`<span>${label}</span>`), label);
  assert.match(nm, /on:?click=\{\(\) => go\('config-health'\)\}/);
  assert.match(nm, /on:?click=\{\(\) => go\('network-doctor'\)\}/);
  assert.match(nm, /runDoctor\(DOCTOR_CACHE_MS, \{ allowPublicIpLookup: false \}\)/, 'Overview uses the cached Doctor result, no ipify call');
  assert.doesNotMatch(nm, /runFleetConfigAudit|startFleetAudit/, 'Overview never starts its own fleet scan (Shell does)');
  assert.match(read('src/lib/nav.ts'), /id: 'diagnostics-logs', label: 'Diagnostics & Logs', icon: 'i-diag', tone: 'lime'/);
  assert.match(read('src/screens/Doctor.svelte'), /findings = await runDoctor\(0, \{ allowPublicIpLookup \}\);/, 'Doctor page feeds the shared result');
  const css = read('src/app.css');
  assert.match(css, /\.hcard-pair\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/);
  assert.match(css, /\.hl-link:focus-visible\{outline:2px solid var\(--accent\)/);
});

test('logout clears Doctor and Config Health results; a run finishing after logout is not stored', async () => {
  const { logout } = await import('../src/lib/ubus');
  const { fleetAuditState } = await import('../src/lib/audit');
  doctorState.set({ loading: false, lastRunAt: 0, findings: [] });
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const router = createMockRouter({
    handlers: {
      ...handlers,
      'network.interface.dump': async () => { await gate; return handlers['network.interface.dump'](); },
      'session.destroy': () => ({})
    }
  });
  try {
    fleetAuditState.set({ loading: false, lastRunAt: 1, report: { generatedAt: 1, gatewayIp: '', gatewayName: '', gatewayProfileRev: '', routers: [], findings: [] }, lastError: '' });
    const pending = runDoctor(0);
    await logout();
    assert.equal(get(fleetAuditState).report, null, 'audit report cleared');
    assert.equal(get(doctorState).lastRunAt, 0, 'doctor result cleared');
    release();
    await pending;
    assert.equal(get(doctorState).lastRunAt, 0, 'late result from the old session is dropped');
    assert.deepEqual(get(doctorState).findings, []);
  } finally {
    release();
    router.restore();
  }
});

test('the health check is loaded when it runs, and nothing runs after a logout in between', async () => {
  const { logout } = await import('../src/lib/ubus');
  const { fleetAuditState, startFleetAudit } = await import('../src/lib/auditStore');
  const asked: string[] = [];
  const router = createMockRouter({ handlers: { 'system.board': () => { asked.push('board'); return {}; }, 'session.destroy': () => ({}) } });
  try {
    const pending = startFleetAudit();
    await logout();
    await pending;
    assert.deepEqual(asked, [], 'no question to the router for a session that is over');
    assert.deepEqual(get(fleetAuditState), { loading: false, lastRunAt: 0, report: null, lastError: '' });
  } finally {
    router.restore();
  }
  for (const f of ['components/Shell', 'components/Topbar', 'components/topbar/NotificationsPanel', 'components/overview/OverviewSecurityHealth'])
    assert.doesNotMatch(read(`src/${f}.svelte`), /lib\/audit'/, `${f} does not pull the whole check into the first page`);
});

test('Doctor page: opening runs without the public-IP lookup; Re-run allows it', () => {
  const d = read('src/screens/Doctor.svelte');
  assert.match(d, /onMount\(\(\) => run\(false\)\)/);
  assert.match(d, /onclick=\{\(\) => run\(true\)\}/);
  assert.match(d, /runDoctor\(0, \{ allowPublicIpLookup \}\)/);
  const a = read('src/lib/audit.ts');
  assert.match(a, /if \(gen === auditGeneration\) fleetAuditState\.set/, 'stale fleet scans are dropped');
});

test('Security card footer and Health card copy', () => {
  const nm = readSource('src/screens/NetworkMap.svelte');
  assert.match(nm, /<span class="hl-doc-k">Network Doctor<\/span>/);
  for (const l of ['Blocked', 'Paused', 'Parental', 'Limited']) assert.match(nm, new RegExp(`<b class="mono">\\{flagSummary\\.\\w+\\}</b>${l}\\s*</span>`), l);
  const css = read('src/app.css');
  assert.doesNotMatch(nm, /\{#if !?flagSummary\.restrictedDevices\}/, 'the four counters show at 0 too');
  assert.match(css, /\.flag\.zero b\{color:var\(--good-text\)/, '0 is green');
  assert.match(css, /\.sec-body\{[^}]*margin:auto 0\}/, 'session figures sit in the middle of the free space');
  assert.match(css, /\.hl-row\{[^}]*font-weight:700/, 'Health labels bold');
});

test('Security card: small help "?" next to its 12 px label, fw4 chip row centred', () => {
  const css = read('src/app.css');
  const help = css.match(/\.half-k \.help\{([^}]*)\}/)?.[1] ?? '';
  assert.match(help, /width:14px;height:14px/, 'help circle scaled to the label');
  assert.match(help, /font-size:10px/);
  assert.match(css, /\.help::after[^{]*\{[^}]*var\(--hit,24px\)/, 'hit area still ≥24 px');
  assert.match(css, /\.half-flags-h\{[^}]*justify-content:center/, 'fw4 active chip centred');
  assert.match(css, /\.sec-body \.hcard-hero\{font-size:17px\}/, 'session count a step smaller than the 20 px half-card hero');
});
