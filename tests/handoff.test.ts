import test from 'node:test';
import assert from 'node:assert/strict';
import { withHandoff, splitHandoff, isHandoffSid, HANDOFF_KEY } from '../src/lib/handoff';
import { buildHandoffUrl } from '../src/lib/confirm';

const SID = 'deadbeef000000000000000000000001';

// Regression (R1, 2026-12-14): the live rpcd session ID was sent as `?flux_sid=` in the query
// string, so it reached the HTTP request line, server/proxy logs and Referer headers.
test('hand-off URL carries the session in the fragment, never in the query string', () => {
  const url = buildHandoffUrl({ host: '10.0.0.1', protocol: 'https:', query: { confirm: '1' }, handoffSession: SID });
  const u = new URL(url);
  assert.equal(u.searchParams.get(HANDOFF_KEY), null, 'session must not be in the query string');
  assert.equal(u.search, '?confirm=1');
  assert.equal(splitHandoff(u.hash).sid, SID);
});

test('withHandoff keeps the route and skips invalid or null sessions', () => {
  assert.equal(withHandoff('', SID), `#flux_sid=${SID}`);
  assert.equal(withHandoff('#', SID), `#flux_sid=${SID}`);
  assert.equal(withHandoff('#lan/dhcp', SID), `#lan/dhcp;flux_sid=${SID}`);
  assert.equal(withHandoff('#lan', '0'.repeat(32)), '#lan');
  assert.equal(withHandoff('#lan', 'NOT-A-SID'), '#lan');
  assert.equal(withHandoff('', 'DEADBEEF000000000000000000000001'), '', 'uppercase is not an rpcd session ID');
});

test('splitHandoff restores the route and only accepts a real session ID', () => {
  assert.deepEqual(splitHandoff(`#lan/dhcp;flux_sid=${SID}`), { hash: '#lan/dhcp', sid: SID });
  assert.deepEqual(splitHandoff(`#flux_sid=${SID}`), { hash: '', sid: SID });
  assert.deepEqual(splitHandoff('#wireless'), { hash: '#wireless', sid: null });
  assert.deepEqual(splitHandoff(''), { hash: '', sid: null });
  // a malformed hand-off is still stripped so it never ends up in the route
  assert.deepEqual(splitHandoff('#map;flux_sid=<script>'), { hash: '#map', sid: null });
  assert.deepEqual(splitHandoff(`#map;flux_sid=${'0'.repeat(32)}`), { hash: '#map', sid: null });
  // round trip
  assert.deepEqual(splitHandoff(withHandoff('#segments/ports', SID)), { hash: '#segments/ports', sid: SID });
  assert.equal(isHandoffSid(SID), true);
});

test('consumeHandoffSession stores the session, strips it from the URL and keeps the route', async () => {
  const { consumeHandoffSession } = await import('../src/lib/ubus');
  const store = new Map<string, string>();
  const replaced: string[] = [];
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { location: g.location, history: g.history, sessionStorage: g.sessionStorage };
  g.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  g.history = { replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) };
  try {
    g.location = { pathname: '/flux/', search: '?confirm=1', hash: `#lan/dhcp;flux_sid=${SID}` };
    assert.equal(consumeHandoffSession(), SID);
    assert.deepEqual(replaced, ['/flux/?confirm=1#lan/dhcp']);
    assert.equal(store.get('flux-session'), SID);

    // invalid hand-off: stripped from the URL, nothing stored
    store.clear(); replaced.length = 0;
    g.location = { pathname: '/flux/', search: '', hash: '#map;flux_sid=zzz' };
    assert.equal(consumeHandoffSession(), null);
    assert.deepEqual(replaced, ['/flux/#map']);
    assert.equal(store.size, 0);

    // no hand-off: URL untouched
    replaced.length = 0;
    g.location = { pathname: '/flux/', search: '', hash: '#wireless' };
    assert.equal(consumeHandoffSession(), null);
    assert.deepEqual(replaced, []);

    // the old query-string form is no longer accepted
    g.location = { pathname: '/flux/', search: `?flux_sid=${SID}`, hash: '' };
    assert.equal(consumeHandoffSession(), null);
    assert.equal(store.size, 0);
  } finally {
    Object.assign(g, saved);
  }
});

// R1 follow-up (2026-12-14): the hand-off over plain http:// is kept (otherwise a LAN IP change
// over http could never be confirmed), but the dialog must say the session travels unencrypted.
test('confirm dialog warns when the session hand-off goes to a plain http:// address', async () => {
  const { startRollbackConfirm, revertChanges, confirmState } = await import('../src/lib/confirm');
  const { get } = await import('svelte/store');
  const { setSession, getSession } = await import('../src/lib/ubus');
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = g.location;
  const savedSid = getSession();
  setSession(SID); // signed in: the hand-off carries this session
  const warningFor = (protocol: string, newIp: string, newProtocol?: 'https:' | 'http:') => {
    g.location = { protocol, hostname: '192.168.1.1', pathname: '/flux/', search: '', hash: '#lan', port: '' };
    startRollbackConfirm('LAN IP', { timeout: 90, newIp, ...(newProtocol ? { newProtocol } : {}) });
    const st = get(confirmState);
    return { url: st.newUrl ?? '', warned: st.warnings.some((w) => /http:\/\//.test(w) && /unencrypted/i.test(w)) };
  };
  try {
    const http = warningFor('http:', '10.0.0.1');
    assert.match(http.url, /^http:\/\/10\.0\.0\.1\//);
    assert.equal(http.warned, true, 'LAN IP change over http must warn');
    await revertChanges();

    assert.equal(warningFor('https:', '10.0.0.1').warned, false, 'https hand-off must not warn');
    await revertChanges();
    assert.equal(warningFor('http:', '', 'https:').warned, false, 'moving up to https must not warn');
    await revertChanges();
    assert.equal(warningFor('http:', '192.168.1.1').warned, false, 'no origin change, no hand-off, no warning');
    await revertChanges();
  } finally {
    g.location = saved;
    setSession(savedSid);
  }
});
