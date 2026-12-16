// U-X5: a router read that fails must show an error with Retry, never "not installed",
// "no data" or invented defaults. Only a real "not found" reply means the package/config is absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readUi } from './helpers/source';
import { createMockRouter } from './helpers/mockRouter';
import { isDenied, isNotPresent } from '../src/lib/errors';
import { UbusError } from '../src/lib/ubus';
import { activeMockFault, MockFaultError } from '../src/lib/mockUbus';
import { loadQos } from '../src/lib/qos';
import { loadUpnp } from '../src/lib/upnp';
import { loadProtection } from '../src/lib/protection';
import { loadUsb } from '../src/lib/usb';
import { listServices } from '../src/lib/services';
import { loadApState } from '../src/lib/apMode';

const NO_DATA = 5; // ubus "no answer"-style failure: not an absence
const failing = (cfg: string) => ({
  'uci.get': (p: Record<string, unknown>, ctx: { uci: Record<string, unknown> }) => {
    if (p.config === cfg) throw Object.assign(new Error('Injected'), { code: NO_DATA });
    const v = ctx.uci[String(p.config)];
    if (v === undefined) throw Object.assign(new Error('NOT_FOUND'), { code: 4 });
    return { values: v };
  }
});

test('isNotPresent: only "object/method/config not found" codes mean absent', () => {
  for (const c of [-32000, -32601, 3, 4]) assert.equal(isNotPresent(new UbusError(c, 'x')), true, String(c));
  for (const c of [5, 6, 7, -1, -32002, -32603]) assert.equal(isNotPresent(new UbusError(c, 'x')), false, String(c));
  assert.equal(isNotPresent(new Error('timeout')), false);
  assert.equal(isDenied(new UbusError(6, 'x')), true);
  assert.equal(isDenied(new UbusError(-32002, 'x')), true);
  assert.equal(isDenied(new UbusError(4, 'x')), false);
});

test('mock fault injection: matches object.method, never the session, and carries the code', () => {
  const g = globalThis as { __fluxMockFault?: unknown };
  try {
    g.__fluxMockFault = { match: 'uci\\.get', code: 4, delayMs: 10 };
    assert.deepEqual(activeMockFault('uci', 'get'), { match: 'uci\\.get', code: 4, delayMs: 10 });
    assert.equal(activeMockFault('uci', 'set'), null);
    g.__fluxMockFault = { code: 5 };
    assert.ok(activeMockFault('rc', 'list'));
    assert.equal(activeMockFault('session', 'login'), null);
    const err = new MockFaultError(5, 'Injected');
    assert.equal(err.code, 5);
  } finally {
    delete g.__fluxMockFault;
  }
});

test('QoS: missing sqm config = not installed; a failed read = error', async () => {
  let router = createMockRouter({ uci: { network: {} } });
  try {
    assert.equal((await loadQos()).installed, false);
  } finally {
    router.restore();
  }
  router = createMockRouter({ uci: { network: {}, sqm: {} }, handlers: failing('sqm') });
  try {
    await assert.rejects(loadQos());
  } finally {
    router.restore();
  }
});

test('UPnP: missing upnpd config = not installed; a failed read = error', async () => {
  let router = createMockRouter({ uci: {} });
  try {
    assert.equal((await loadUpnp()).installed, false);
  } finally {
    router.restore();
  }
  router = createMockRouter({ uci: { upnpd: {} }, handlers: failing('upnpd') });
  try {
    await assert.rejects(loadUpnp());
  } finally {
    router.restore();
  }
});

test('Protection: missing configs = not installed; a failed read = error', async () => {
  let router = createMockRouter({ uci: {} });
  try {
    assert.ok((await loadProtection()).every((f) => !f.installed));
  } finally {
    router.restore();
  }
  router = createMockRouter({ uci: { adblock: {} }, handlers: failing('adblock') });
  try {
    await assert.rejects(loadProtection());
  } finally {
    router.restore();
  }
});

test('USB: an unreadable /proc/mounts or share config is an error, not "no storage"/"install"', async () => {
  const router = createMockRouter({ uci: { ksmbd: {} }, handlers: failing('ksmbd'), files: { '/proc/mounts': '' } });
  try {
    await assert.rejects(loadUsb());
  } finally {
    router.restore();
  }
});

test('Services: ACL-refused rc = not available; any other failure = error', async () => {
  let router = createMockRouter({
    handlers: {
      'rc.list': () => {
        throw Object.assign(new Error('denied'), { code: 6 });
      }
    }
  });
  try {
    assert.equal((await listServices()).available, false);
  } finally {
    router.restore();
  }
  router = createMockRouter({
    handlers: {
      'rc.list': () => {
        throw Object.assign(new Error('Injected'), { code: NO_DATA });
      }
    }
  });
  try {
    await assert.rejects(listServices());
  } finally {
    router.restore();
  }
});

test('Operation mode: an unreadable network config fails instead of guessing "Gateway"', async () => {
  const router = createMockRouter({ uci: { network: {}, dhcp: {}, wireless: {} }, handlers: failing('network') });
  try {
    await assert.rejects(loadApState());
  } finally {
    router.restore();
  }
});

test('Setup Wizard: settings it cannot read are an error with Retry, not editable defaults', () => {
  const src = readUi('src/screens/SetupWizard.svelte');
  assert.doesNotMatch(src, /loadSystem\(\)\.catch/);
  assert.doesNotMatch(src, /loadWan\(\)\.catch/);
  assert.doesNotMatch(src, /loadWireless\(\)\.catch/);
  assert.match(src, /\{:else if loadError\}[\s\S]*Retry/);
});

test('Services screen shows an error with Retry when the list cannot be read', () => {
  const src = readUi('src/screens/Services.svelte');
  assert.match(src, /\{:else if loadError\}[\s\S]*on:click=\{load\}>Retry/);
});
