import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { loadPlugins, buildNav, plugins, type FluxPlugin } from '../src/lib/plugins';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nav } from '../src/lib/nav';
import { mockCall } from '../src/lib/mockUbus';
import meshPlugin from '../public/plugins/mesh/mesh.js';
import { ensureBrowserShims } from './helpers/mockRouter';
import { readSource, readUi } from './helpers/source';

// Fakes for the mesh.js plugin: only the DOM and host API parts it reads and writes.
type Handler = (...args: unknown[]) => unknown;
interface FakeEl {
  style?: Record<string, string>;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  attrs?: Record<string, string>;
  classList?: { toggle: (c: string, force?: boolean) => unknown; contains: (c: string) => boolean };
  getAttribute?: (k: string) => string | null;
  setAttribute?: (k: string, v: string) => void;
  addEventListener?: (ev: string, fn: Handler) => void;
}
interface FakeContainer {
  innerHTML: string;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll?: (sel: string) => FakeEl[];
}
interface UciOp {
  op: string;
  config?: string;
  section?: string;
  option?: string | undefined;
  type?: string;
  name?: unknown;
  values?: Record<string, string>;
}
interface AskOpts {
  title?: string;
  danger?: boolean;
  confirmLabel?: string;
  paragraphs?: string[];
  checkbox?: string;
  checkboxHint?: string;
}
interface MeshNode {
  [field: string]: unknown;
}

test('plugins.ts skips hub-embedded plugins in buildNav, merges external plugins, and ignores 404 manifest', async () => {
  ensureBrowserShims();
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response('missing', { status: 404 })) as typeof fetch;
    plugins.set([]);
    await loadPlugins();
    assert.equal(get(plugins).length, 0);

    const mockMesh: FluxPlugin = { id: 'mesh-wi-fi', title: 'Mesh Wi-Fi', group: 'Network', mount: () => {} };
    const standalone: FluxPlugin = { id: 'custom-tool', title: 'Custom Tool', group: 'Tools', icon: 'i-diag', mount: () => {} };
    const built = buildNav(nav, [mockMesh, standalone]);

    // `mesh` lives inside the Wi-Fi & Mesh tabs so it must not duplicate in sidebar
    const flatIds = built.flatMap((g) => g.items.map((i) => i.id));
    assert.equal(flatIds.includes('mesh-wi-fi'), false);
    assert.equal(flatIds.includes('custom-tool'), true);
    assert.equal(built.find((g) => g.label === 'Tools')?.items[0].icon, 'i-diag');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('mesh.js plugin renders controller/standalone views, handles join validation + wired AP confirm, and degrades when uninstalled', async () => {
  ensureBrowserShims();

  const handlers = new Map<string, Handler>();
  const elements: Record<string, FakeEl> = {};
  const mkEl = (sel: string, initial: FakeEl = {}) => {
    const el: FakeEl = {
      style: {},
      value: '',
      checked: false,
      disabled: false,
      ...initial,
      addEventListener: (_ev: string, fn: Handler) => { handlers.set(sel, fn); }
    };
    elements[sel] = el;
    return el;
  };

  let html = '';
  const container: FakeContainer = {
    get innerHTML() { return html; },
    set innerHTML(v: string) { html = v; },
    querySelector: (sel: string) => elements[sel] ?? null
  };

  const toasts: string[] = [];

  // 1. Uninstalled fallback when flux.mesh.status throws
  let cleanup = meshPlugin.mount(container, {
    ubus: { call: async () => { throw new Error('NOT_FOUND'); } },
    toast: (m: string) => toasts.push(m)
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(html, /Mesh isn't set up on this router yet/);
  if (typeof cleanup === 'function') cleanup();

  // 2. Standalone node omits Role, Join, Add, and Leave Mesh
  mkEl('.mx-roam');
  mkEl('.mx-refresh');

  cleanup = meshPlugin.mount(container, {
    ubus: {
      call: async (obj: string, method: string) => {
        if (obj === 'flux.mesh' && method === 'status') return { role: 'standalone', backhaul: 'wired', roaming: true };
        if (obj === 'flux.mesh' && method === 'info') return { dawn: true };
        if (obj === 'flux.mesh' && method === 'nodes') return { nodes: [{ name: 'this', ip: '192.168.1.2', role: 'standalone', self: true }] };
        if (obj === 'flux.mesh' && method === 'set_roaming') throw new Error('denied');
        return {};
      }
    },
    toast: (m: string) => toasts.push(m)
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.doesNotMatch(html, /<h2>Role<\/h2>/);
  assert.doesNotMatch(html, /Join an existing mesh/);
  assert.doesNotMatch(html, /mx-join/);
  assert.doesNotMatch(html, /mx-makemain/);
  assert.doesNotMatch(html, /mx-leave/);

  // Roaming failure reverts checkbox
  elements['.mx-roam'].checked = false;
  await handlers.get('.mx-roam')?.();
  assert.equal(elements['.mx-roam'].checked, true);

  if (typeof cleanup === 'function') cleanup();

  // 3. Controller node in mesh.js omits Role & "Add another router", and places red Leave Mesh in "Routers in this mesh"
  const ctrlHandlers = new Map<string, Handler>();
  const ctrlEls: Record<string, FakeEl> = {};
  for (const sel of ['.mx-roam', '.mx-refresh', '.mx-leave']) {
    ctrlEls[sel] = {
      style: {}, value: '', checked: false, disabled: false,
      addEventListener: (_ev: string, fn: Handler) => { ctrlHandlers.set(sel, fn); }
    };
  }
  const ctrlContainer: FakeContainer = {
    get innerHTML() { return html; },
    set innerHTML(v: string) { html = v; },
    querySelector: (sel: string) => ctrlEls[sel] ?? null,
  };
  // Leave asks through the host popup (api.ask); record what it was asked and answer "confirm".
  const asked: AskOpts[] = [];
  let answerConfirm = false;
  const ask = async (o: AskOpts) => { asked.push(o); return { confirmed: answerConfirm, checked: false }; };
  Object.assign(globalThis, { document: { hidden: false } });
  let leftMeshCalls = 0;
  cleanup = meshPlugin.mount(ctrlContainer, {
    ubus: {
      call: async (obj: string, method: string) => {
        if (obj === 'flux.mesh' && method === 'status') {
          return { role: 'controller', backhaul: 'wired', roaming: true, join_code: 'CTRL-JOIN-123' };
        }
        if (obj === 'flux.mesh' && method === 'info') return { dawn: true };
        if (obj === 'flux.mesh' && method === 'nodes') {
          return {
            nodes: [
              { name: 'main', ip: '192.168.1.1', role: 'controller', self: true },
              { name: 'loft-ap', ip: '192.168.1.5', role: 'agent', backhaul: 'wireless', online: true, self: false }
            ]
          };
        }
        if (obj === 'flux.mesh' && method === 'leave') {
          leftMeshCalls++;
          return { ok: true };
        }
        return {};
      }
    },
    toast: (m: string) => toasts.push(m),
    ask
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.doesNotMatch(html, /<h2>Role<\/h2>/);
  assert.doesNotMatch(html, /Add another router/);
  assert.doesNotMatch(html, /Make this the (main router|Gateway)/);
  assert.doesNotMatch(html, /Join an existing mesh/);
  assert.doesNotMatch(html, /mx-copy/);
  assert.doesNotMatch(html, /mx-code/);
  assert.match(html, /class="btn sm danger mx-leave"[^>]*><svg[^>]*>.*?<\/svg> Leave Mesh<\/button>/);
  await ctrlHandlers.get('.mx-leave')?.();
  assert.equal(leftMeshCalls, 0, 'Cancel in the popup leaves nothing');
  assert.equal(asked[0]?.title, 'Leave the mesh?');
  assert.equal(asked[0]?.danger, true);
  assert.match(asked[0]?.paragraphs?.join(' ') ?? '', /loft-ap.*Wi-Fi only.*cut off/i);
  answerConfirm = true;
  await ctrlHandlers.get('.mx-leave')?.();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(leftMeshCalls, 1);
  if (typeof cleanup === 'function') cleanup();

  // 4. Agent (mesh point) node omits Role card, "Make this the Gateway", and "Join an existing mesh", keeping red Leave Mesh
  cleanup = meshPlugin.mount(ctrlContainer, {
    ubus: {
      call: async (obj: string, method: string) => {
        if (obj === 'flux.mesh' && method === 'status') {
          return { role: 'agent', backhaul: 'wired', roaming: true };
        }
        if (obj === 'flux.mesh' && method === 'info') return { dawn: true };
        if (obj === 'flux.mesh' && method === 'nodes') {
          return {
            nodes: [
              { name: 'main', ip: '192.168.1.1', role: 'controller', self: false },
              { name: 'sat', ip: '192.168.1.2', role: 'agent', self: true },
              { name: 'loft-ap', ip: '192.168.1.5', role: 'agent', backhaul: 'wireless', signal: -60, self: false },
              { name: 'mon-ap', ip: '192.168.1.3', role: 'agent', mode: 'monitor', self: false }
            ]
          };
        }
        return {};
      }
    },
    toast: (m: string) => toasts.push(m)
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(html, /Adopted AP/);
  assert.match(html, /Wireless \(-60dBm\)/);
  assert.doesNotMatch(html, /mon-ap/);
  assert.doesNotMatch(html, /Monitored AP/);
  assert.doesNotMatch(html, /<h2>Role<\/h2>/);
  assert.match(html, /class="btn sm danger mx-leave"[^>]*><svg[^>]*>.*?<\/svg> Leave Mesh<\/button>/);
  assert.doesNotMatch(html, /Make this the (main router|Gateway)/);
  assert.doesNotMatch(html, /mx-makemain/);
  assert.doesNotMatch(html, /Join an existing mesh/);
  assert.doesNotMatch(html, /mx-join/);
  assert.doesNotMatch(html, /Add another router/);
  if (typeof cleanup === 'function') cleanup();
});

test('Beacons.svelte hosts two-step Adopt/Monitor modal, Beacons in network list, and mockUbus monitor mode', async () => {
  const beaconsSrc = readSource('src/screens/Beacons.svelte');
  assert.match(beaconsSrc, /Add another router/);
  assert.doesNotMatch(beaconsSrc, /Add or join a router/);
  assert.doesNotMatch(beaconsSrc, /Switch to Wired Access Point mode/);
  assert.match(beaconsSrc, /Make this the Gateway/);
  assert.match(beaconsSrc, /makeMainRouter/);
  assert.match(beaconsSrc, /'flux\.mesh', 'set_role'/);
  assert.match(beaconsSrc, /Beacons → Join an existing mesh/);
  assert.match(beaconsSrc, /Join an existing mesh/);
  assert.match(beaconsSrc, /call<MeshStatus>\('flux\.mesh', 'status'/);
  assert.match(beaconsSrc, /meshStatus\?\.role === 'controller'/);
  assert.match(beaconsSrc, /meshStatus\?\.role === 'agent'/);
  assert.match(beaconsSrc, /beacon-join-code/);
  assert.match(beaconsSrc, /beacon-join-input/);
  assert.match(beaconsSrc, /beacon-join-key-input/);
  assert.match(beaconsSrc, /copyText/);
  assert.match(beaconsSrc, /openJoinModal/);
  assert.match(beaconsSrc, /cancelJoinModal/);
  assert.match(beaconsSrc, /runMonitorJoin/);
  assert.match(beaconsSrc, /runAdoptJoin/);
  assert.match(beaconsSrc, /joinStep = 'choose'/);
  assert.match(beaconsSrc, /joinStep = 'adopt'/);
  // Button order: Adopt | Monitor | Cancel
  const adoptIdx = beaconsSrc.search(/>\s*Adopt\s*<\/button>/);
  const monIdx = beaconsSrc.indexOf("joining ? 'Adding…' : 'Monitor'");
  const cancelIdx = beaconsSrc.search(/>\s*Cancel\s*<\/button>/);
  assert.ok(adoptIdx > 0 && monIdx > adoptIdx && cancelIdx > monIdx, 'Modal button order should be Adopt | Monitor | Cancel');
  assert.match(beaconsSrc, /Add to Mesh/);
  assert.match(beaconsSrc, /Beacons in network/);
  assert.match(beaconsSrc, /Monitored AP/);
  assert.match(beaconsSrc, />\s*Manage\s*</);
  assert.match(beaconsSrc, /\{isAgent \? 'Leave' : 'Remove'\}/, 'Gateway rows say Remove; on a joined router the same button leaves');
  assert.match(beaconsSrc, /monitor_join/);
  assert.match(beaconsSrc, /applyWiredAp/);
  assert.match(beaconsSrc, /startRollbackConfirm/);
  assert.match(beaconsSrc, /isIpv4/);
  assert.match(beaconsSrc, /\$session\.readOnly/);
  assert.match(beaconsSrc, /<LuciMap/);
  assert.doesNotMatch(beaconsSrc, /Access Point Fleet Control/);
  assert.ok(
    beaconsSrc.indexOf('<h2>Add another router</h2>') < beaconsSrc.indexOf('Beacons in network'),
    'Add another router card should appear at top before Beacons in network'
  );
  assert.match(beaconsSrc, /beacon-join-key/);

  const mapSrc = readSource('src/screens/NetworkMap.svelte');
  assert.match(mapSrc, /label: 'Beacons'/);
  assert.match(mapSrc, /<th>AP \/ Node<\/th>/);
  assert.match(mapSrc, /expandedBand === 'beacons'/);

  const status0 = mockCall('flux.mesh', 'status', {}) as Record<string, unknown>;
  assert.equal(status0.role, 'controller');
  assert.ok(!('pin' in status0) && !('join_code' in status0), 'status is readable by read-only users: no secrets');
  const nodesCtrl = (mockCall('flux.mesh', 'nodes', {}) as Record<string, unknown>).nodes as MeshNode[];
  assert.ok(nodesCtrl.some((n) => !n.self && n.mode === 'adopt'));
  assert.ok(nodesCtrl.some((n) => !n.self && n.mode === 'monitor'));

  const made = mockCall('flux.mesh', 'new_join_code', {}) as Record<string, unknown>;
  assert.equal(made.ok, true);
  assert.notEqual((mockCall('flux.mesh', 'new_join_code', {}) as Record<string, unknown>).key, made.key, 'a new key for every code');

  mockCall('flux.mesh', 'leave', {});
  assert.equal((mockCall('flux.mesh', 'status', {}) as Record<string, unknown>).role, 'standalone');
  const badJoin = mockCall('flux.mesh', 'join', { code: '', key: made.key }) as Record<string, unknown>;
  assert.equal(badJoin.ok, false);
  const wrongKeyJoin = mockCall('flux.mesh', 'join', { code: made.code, key: '00000000' }) as Record<string, unknown>;
  assert.equal(wrongKeyJoin.ok, false);
  const monJoin = mockCall('flux.mesh', 'join', { code: made.code, key: made.key, monitor: true }) as Record<string, unknown>;
  assert.equal(monJoin.ok, true);
  assert.equal(monJoin.mode, 'monitor');
  assert.equal((mockCall('flux.mesh', 'status', {}) as Record<string, unknown>).mode, 'monitor');
  const adoptJoin = mockCall('flux.mesh', 'join', { code: made.code, key: made.key, monitor: false }) as Record<string, unknown>;
  assert.equal(adoptJoin.ok, true);
  assert.equal(adoptJoin.mode, 'adopt');
  assert.equal((mockCall('flux.mesh', 'status', {}) as Record<string, unknown>).role, 'agent');
  mockCall('flux.mesh', 'set_role', { role: 'controller', backhaul: 'wired' });
  assert.equal((mockCall('flux.mesh', 'status', {}) as Record<string, unknown>).role, 'controller');

  const mockInfo = mockCall('flux.mesh', 'info', {}) as Record<string, unknown>;
  assert.equal(mockInfo.usteer, true);
  assert.equal(mockInfo.engine, 'usteer');
  assert.equal(mockInfo.monitor_join, true);
  mockCall('flux.mesh', 'set_roaming', { enable: false });
  assert.equal((mockCall('flux.mesh', 'status', {}) as Record<string, unknown>).roaming, false);
  mockCall('flux.mesh', 'set_roaming', { enable: true });
  assert.equal((mockCall('flux.mesh', 'status', {}) as Record<string, unknown>).roaming, true);

  // Gateway hostname updates reflect dynamically across system.board & flux.mesh.nodes
  mockCall('uci', 'set', { config: 'system', section: '@system[0]', values: { hostname: 'Home-Gateway' } });
  mockCall('uci', 'apply', {});
  assert.equal((mockCall('system', 'board', {}) as Record<string, unknown>).hostname, 'Home-Gateway');
  const postNodes = (mockCall('flux.mesh', 'nodes', {}) as Record<string, unknown>).nodes as MeshNode[];
  assert.equal(postNodes.find((n) => n.self)?.name, 'Home-Gateway');

  const meshPluginSrc = readFileSync(join(process.cwd(), 'public/plugins/mesh/mesh.js'), 'utf8');
  assert.match(meshPluginSrc, /Offline/);
  assert.match(meshPluginSrc, /60000/);
});

test('mesh.js Smart Wi-Fi & Roaming configures usteer (primary), falls back to dawn, enforces bss_transition, and reverts on errors', async () => {
  ensureBrowserShims();

  const flush = () => new Promise((r) => setTimeout(r, 15));
  const makeHarness = () => {
    const handlers = new Map<string, Handler>();
    const elements: Record<string, FakeEl> = {};
    for (const sel of ['.mx-roam', '.mx-bandsteer', '.mx-roamassist-toggle', '.mx-refresh', '.mx-leave']) {
      elements[sel] = {
        style: {}, value: '', checked: false, disabled: false,
        addEventListener: (_ev: string, fn: Handler) => { handlers.set(sel, fn); }
      };
    }
    const assistCls = new Set<string>(['mx-assist-row', 'off']);
    elements['.mx-assist-row'] = {
      style: { opacity: '.55' },
      classList: {
        toggle: (c: string, force?: boolean) => (force ? assistCls.add(c) : assistCls.delete(c)),
        contains: (c: string) => assistCls.has(c)
      }
    };
    const assistVals = ['-80', '-75', '-70'];
    const assistBtns: Record<string, FakeEl> = {};
    for (const val of assistVals) {
      const cls = new Set<string>(['mx-roamassist-opt', ...(val === '-75' ? ['active'] : [])]);
      const attrs: Record<string, string> = { 'data-val': val, 'aria-pressed': val === '-75' ? 'true' : 'false' };
      assistBtns[val] = {
        disabled: true,
        attrs,
        classList: {
          toggle: (c: string, force?: boolean) => (force ? cls.add(c) : cls.delete(c)),
          contains: (c: string) => cls.has(c)
        },
        getAttribute: (k: string) => attrs[k] ?? null,
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        addEventListener: (_ev: string, fn: Handler) => { handlers.set(`assist:${val}`, fn); }
      };
    }
    let html = '';
    const container: FakeContainer = {
      get innerHTML() { return html; },
      set innerHTML(v: string) { html = v; },
      querySelector: (sel: string) => elements[sel] ?? null,
      querySelectorAll: (sel: string) => (sel === '.mx-roamassist-opt' ? assistVals.flatMap((v) => assistBtns[v] ?? []) : [])
    };
    return { handlers, elements, assistBtns, container, getHtml: () => html };
  };

  // 1. Primary path: usteer wins even if dawn is also reported
  const h1 = makeHarness();
  const uciOps: UciOp[] = [];
  const rcCalls: Record<string, unknown>[] = [];
  const toasts1: string[] = [];
  let pendingChanges: Record<string, unknown> = {};

  let cleanup = meshPlugin.mount(h1.container, {
    ubus: {
      call: async (obj: string, method: string, params: Record<string, unknown> = {}) => {
        if (obj === 'flux.mesh' && method === 'status') return { role: 'controller', backhaul: 'wired', roaming: true };
        if (obj === 'flux.mesh' && method === 'info') return { usteer: true, dawn: true, engine: 'usteer', wnm: true };
        if (obj === 'flux.mesh' && method === 'nodes') return { nodes: [] };
        if (obj === 'rc' && method === 'list') return { usteer: { enabled: true, running: true }, dawn: { enabled: false, running: false } };
        if (obj === 'rc' && method === 'init') { rcCalls.push(params); return {}; }
        if (obj === 'uci' && method === 'changes') return { changes: pendingChanges };
        return {};
      },
      uciGet: async (cfg: string) => {
        if (cfg === 'usteer') {
          return {
            values: {
              cfg01: { '.type': 'usteer', network: 'lan', load_balancing_threshold: '0', band_steering_threshold: '0', min_snr: '0' }
            }
          };
        }
        if (cfg === 'wireless') {
          return {
            values: {
              default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ieee80211r: '1' },
              guest_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'guest' }
            }
          };
        }
        return { values: {} };
      },
      uciSet: async (config: string, section: string, values: Record<string, string>) => { uciOps.push({ op: 'set', config, section, values }); return {}; },
      uciAdd: async (config: string, type: string, name: unknown, values: Record<string, string>) => { uciOps.push({ op: 'add', config, type, name, values }); return { section: '@usteer[0]' }; },
      uciDelete: async (config: string, section: string, option?: string) => { uciOps.push({ op: 'del', config, section, option }); return {}; },
      uciApply: async () => { uciOps.push({ op: 'apply' }); return {}; }
    },
    toast: (m: string) => toasts1.push(m)
  });
  await new Promise((r) => setTimeout(r, 25));

  const html1 = h1.getHtml();
  assert.match(html1, /Smart Wi-Fi &amp; Roaming/);
  assert.match(html1, /· usteer/);
  assert.match(html1, /Seamless roaming/);
  assert.match(html1, /Hand devices between routers automatically/);
  assert.match(html1, /Band Steering/);
  assert.match(html1, /Roaming assistant/);
  assert.match(html1, /mx-roamassist-toggle/);
  assert.match(html1, /class="seg seg-inline mx-roamassist mx-assist-row off"/);
  assert.doesNotMatch(html1, /data-val="off"/);
  assert.match(html1, /data-val="-80"/);
  assert.match(html1, /data-val="-75"/);
  assert.match(html1, /data-val="-70"/);
  const assistGroup = /mx-assist-row[^>]*>([\s\S]*?)<\/div>/.exec(html1)?.[1] ?? '';
  assert.doesNotMatch(assistGroup, /-60 dBm/, 'Roaming assistant presets stay -80/-75/-70 (+ Custom)');
  assert.match(assistGroup, /mx-knob-custom/);

  // While toggle is off, slider pills are ignored and remain disabled
  h1.handlers.get('assist:-80')?.();
  await flush();
  assert.equal(uciOps.length, 0);

  // Enable Roaming assistant toggle (defaults to -75 dBm) without disabling Band Steering
  h1.elements['.mx-roamassist-toggle'].checked = true;
  h1.handlers.get('.mx-roamassist-toggle')?.();
  assert.equal(h1.elements['.mx-bandsteer'].disabled, false);
  await flush();
  assert.equal(h1.assistBtns['-75'].disabled, false);
  assert.equal(h1.elements['.mx-assist-row'].classList!.contains('off'), false);
  const setUsteer75 = uciOps.find((x) => x.op === 'set' && x.config === 'usteer');
  assert.deepEqual([setUsteer75!.values!.min_snr, setUsteer75!.values!.roam_trigger_snr], ['0', '-70']);

  // Click Roaming assistant pill -80 dBm and verify scaled usteer thresholds + wireless bss_transition
  uciOps.length = 0;
  h1.handlers.get('assist:-80')?.();
  await flush();
  assert.equal(h1.assistBtns['-80'].classList!.contains('active'), true);
  assert.equal(h1.assistBtns['-80'].attrs!['aria-pressed'], 'true');
  assert.equal(h1.assistBtns['-75'].classList!.contains('active'), false);
  const setUsteer80 = uciOps.find((x) => x.op === 'set' && x.config === 'usteer');
  assert.equal(setUsteer80!.section, 'cfg01');
  assert.equal(setUsteer80!.values!.roam_scan_snr, '-70');
  assert.equal(setUsteer80!.values!.roam_trigger_snr, '-75');
  assert.deepEqual([setUsteer80!.values!.min_snr, setUsteer80!.values!.roam_trigger_snr], ['0', '-75']);
  assert.equal(setUsteer80!.values!.min_snr_kick_delay, '0', 'never disconnected for a weak signal');

  const setWifiLan = uciOps.find((x) => x.op === 'set' && x.config === 'wireless' && x.section === 'default_radio0');
  assert.ok(setWifiLan);
  assert.equal(setWifiLan.values!.bss_transition, '1');
  assert.equal(setWifiLan.values!.ieee80211k, '1');
  assert.equal(uciOps.some((x) => x.config === 'wireless' && x.section === 'guest_radio0'), false);
  assert.ok(uciOps.some((x) => x.op === 'apply'));
  assert.equal(rcCalls[0]?.name, 'usteer');

  // Toggling Band Steering never disables Roaming assistant toggle or pills
  uciOps.length = 0;
  h1.elements['.mx-bandsteer'].checked = true;
  h1.handlers.get('.mx-bandsteer')?.();
  assert.equal(h1.elements['.mx-roamassist-toggle'].disabled, false);
  assert.equal(h1.assistBtns['-80'].disabled, false);
  await flush();
  const setUsteerBs = uciOps.find((x) => x.op === 'set' && x.config === 'usteer');
  assert.equal(setUsteerBs!.values!.assoc_steering, '0');
  assert.equal(setUsteerBs!.values!.load_balancing_threshold, '1');
  assert.equal(setUsteerBs!.values!.band_steering_threshold, '5');
  assert.equal(setUsteerBs!.values!.band_steering_min_snr, '-65');

  // External uncommitted LuCI changes abort save and revert both Band Steering & Roaming assistant cleanly
  uciOps.length = 0;
  pendingChanges = { usteer: [['set', 'cfg01', 'min_snr', '-72']] };
  h1.elements['.mx-bandsteer'].checked = false;
  h1.handlers.get('.mx-bandsteer')?.();
  await flush();
  assert.equal(h1.elements['.mx-bandsteer'].checked, true);
  assert.equal(uciOps.length, 0);
  assert.ok(toasts1.some((t) => /Uncommitted changes/.test(t)));

  h1.handlers.get('assist:-70')?.();
  await flush();
  assert.equal(h1.assistBtns['-80'].classList!.contains('active'), true);
  assert.equal(h1.assistBtns['-70'].classList!.contains('active'), false);

  // Turning off Roaming assistant clears usteer thresholds and disables/dims slider while preserving -80 selection
  pendingChanges = {};
  uciOps.length = 0;
  h1.elements['.mx-roamassist-toggle'].checked = false;
  h1.handlers.get('.mx-roamassist-toggle')?.();
  await flush();
  const setUsteerOff = uciOps.find((x) => x.op === 'set' && x.config === 'usteer');
  assert.deepEqual([setUsteerOff!.values!.min_snr, setUsteerOff!.values!.roam_trigger_snr], ['0', '0']);
  assert.equal(h1.assistBtns['-80'].disabled, true);
  assert.equal(h1.assistBtns['-80'].classList!.contains('active'), true);
  assert.equal(h1.elements['.mx-assist-row'].classList!.contains('off'), true);
  if (typeof cleanup === 'function') cleanup();

  // 2. Last-option fallback: dawn when usteer is absent
  const h2 = makeHarness();
  const dawnOps: UciOp[] = [];
  const dawnRc: Record<string, unknown>[] = [];
  cleanup = meshPlugin.mount(h2.container, {
    ubus: {
      call: async (obj: string, method: string, params: Record<string, unknown> = {}) => {
        if (obj === 'flux.mesh' && method === 'status') return { role: 'standalone', backhaul: 'wired', roaming: false };
        if (obj === 'flux.mesh' && method === 'info') return { usteer: false, dawn: true, engine: 'dawn' };
        if (obj === 'flux.mesh' && method === 'nodes') return { nodes: [] };
        if (obj === 'rc' && method === 'list') return { dawn: { enabled: true, running: true } };
        if (obj === 'rc' && method === 'init') { dawnRc.push(params); return {}; }
        if (obj === 'uci' && method === 'changes') return { changes: {} };
        return {};
      },
      uciGet: async (cfg: string) => {
        if (cfg === 'dawn') {
          return {
            values: {
              global: { '.type': 'metric', kicking: '0' },
              '802_11a': { '.type': 'metric', initial_score: '100', low_rssi_val: '-80' },
              '802_11g': { '.type': 'metric', initial_score: '100', low_rssi_val: '-80' }
            }
          };
        }
        return { values: {} };
      },
      uciSet: async (config: string, section: string, values: Record<string, string>) => { dawnOps.push({ op: 'set', config, section, values }); return {}; },
      uciAdd: async () => ({ section: 'metric0' }),
      uciDelete: async () => ({}),
      uciApply: async () => { dawnOps.push({ op: 'apply' }); return {}; }
    },
    toast: () => {}
  });
  await new Promise((r) => setTimeout(r, 25));

  assert.match(h2.getHtml(), /dawn \(fallback\)/);
  h2.elements['.mx-roamassist-toggle'].checked = true;
  h2.handlers.get('.mx-roamassist-toggle')?.();
  await flush();
  assert.equal(h2.assistBtns['-75'].classList!.contains('active'), true);
  assert.equal(dawnOps.find((x) => x.section === 'global')?.values?.kicking, '3');
  assert.equal(dawnOps.find((x) => x.section === '802_11a')?.values?.low_rssi_val, '-75');
  assert.equal(dawnRc[0]?.name, 'dawn');
  if (typeof cleanup === 'function') cleanup();

  // 3. OpenWrt packaging & rpcd helper migration assertions
  const makefile = readFileSync(join(process.cwd(), 'openwrt/Makefile'), 'utf8');
  assert.match(makefile, /DEPENDS:=\+flux \+usteer \+umdns/);
  assert.doesNotMatch(makefile, /DEPENDS:=\+flux \+dawn/);

  const defaults = readFileSync(join(process.cwd(), 'openwrt/files-mesh/etc/uci-defaults/92-flux-mesh'), 'utf8');
  assert.match(defaults, /\/etc\/init\.d\/usteer enable/);
  assert.match(defaults, /\/etc\/init\.d\/dawn disable/);

  const rpcdMesh = readFileSync(join(process.cwd(), 'openwrt/files-mesh/usr/libexec/rpcd/flux.mesh'), 'utf8');
  assert.match(rpcdMesh, /bss_transition='1'/);
  assert.match(rpcdMesh, /_steering_engine/);
  assert.match(rpcdMesh, /monitor_join 1/);
  assert.match(rpcdMesh, /_set_state "agent" "wired" "\$mesh_id" "monitor"/);
});

test('Mesh Wi-Fi page shows one "Where to verify in LuCI" section', () => {
  // The plugin renders its own section; the host page's only appears when the plugin is not loaded.
  const src = readUi('src/screens/Mesh.svelte');
  const elseAt = src.indexOf('{:else}');
  const endAt = src.indexOf('{/if}');
  const mapAt = src.indexOf('<LuciMap ');
  assert.ok(elseAt > 0 && mapAt > elseAt && mapAt < endAt, 'LuciMap must sit in the no-plugin branch');
  assert.match(readFileSync(join(process.cwd(), 'public/plugins/mesh/mesh.js'), 'utf8'), /luciMap\(\)/);
});

test('Mesh Wi-Fi Leave on an Adopted AP uses the Beacons popup: same wording, same pre-Adopt restore', async () => {
  const src = readFileSync(join(process.cwd(), 'public/plugins/mesh/mesh.js'), 'utf8');
  assert.doesNotMatch(src, /mx-leave-warn|createElement/, 'no inline confirmation card');
  const { LEAVE_NETWORK } = await import('../src/lib/leaveNetwork');
  const handlers = new Map<string, Handler>();
  const els: Record<string, FakeEl> = {};
  for (const sel of ['.mx-roam', '.mx-refresh', '.mx-leave']) els[sel] = { style: {}, disabled: false, addEventListener: (_e: string, fn: Handler) => handlers.set(sel, fn) };
  let html = '';
  const container: FakeContainer = { get innerHTML() { return html; }, set innerHTML(v: string) { html = v; }, querySelector: (sel: string) => els[sel] ?? null };
  Object.assign(globalThis, { document: { hidden: false } });
  const asked: AskOpts[] = [];
  const leaves: Record<string, unknown>[] = [];
  const toasts: string[] = [];
  const cleanup = meshPlugin.mount(container, {
    ubus: { call: async (obj: string, method: string, args: unknown) => {
      if (obj === 'flux.mesh' && method === 'status') return { role: 'agent', mode: 'adopt', gateway_ip: '192.168.1.1' };
      if (obj === 'flux.mesh' && method === 'info') return { snapshot_available: true };
      if (obj === 'flux.mesh' && method === 'nodes') return { nodes: [] };
      if (obj === 'flux.mesh' && method === 'leave') { leaves.push(args as Record<string, unknown>); return { ok: true }; }
      return {};
    } },
    toast: (m: string) => toasts.push(m),
    ask: async (o: AskOpts) => { asked.push(o); return { confirmed: true, checked: true }; },
    copy: { leaveNetwork: LEAVE_NETWORK }
  });
  await new Promise((r) => setTimeout(r, 20));
  await handlers.get('.mx-leave')?.();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(asked[0].title, LEAVE_NETWORK.title);
  assert.equal(asked[0].confirmLabel, LEAVE_NETWORK.confirmLabel);
  assert.deepEqual(asked[0].paragraphs, [LEAVE_NETWORK.adopted('192.168.1.1'), LEAVE_NETWORK.limitsNote, LEAVE_NETWORK.eraseInBeacons()]);
  assert.equal(asked[0].checkboxHint, LEAVE_NETWORK.restoreHint, 'hint under the checkbox, as on Beacons');
  assert.equal(asked[0].checkbox, LEAVE_NETWORK.restoreLabel);
  assert.deepEqual(leaves, [{ restore_snapshot: true }]);
  assert.equal(toasts.at(-1), LEAVE_NETWORK.left(true));
  if (typeof cleanup === 'function') cleanup();
});

test('U-TD0: Seamless roaming toggle shows configured state and hint when all LAN Wi-Fi APs are disabled', async () => {
  type Handler = () => unknown;
  type MeshMod = { mount: (el: unknown, api: unknown) => (() => void) | void };
  const mod = (await import('../public/plugins/mesh/mesh.js')) as { default: MeshMod };
  const meshPlugin = mod.default;
  const runCase = async (statusReply: Record<string, unknown>) => {
    const handlers = new Map<string, Handler>();
    const els: Record<string, { style: Record<string, string>; disabled: boolean; addEventListener: () => void }> = {};
    let navTarget = '';
    let statusCalls = 0;
    const hintWrap = { innerHTML: '' };
    const roamEl = {
      checked: false,
      disabled: false,
      addEventListener: (_e: string, fn: Handler) => handlers.set('roam', fn)
    };
    const owEl = { addEventListener: (_e: string, fn: Handler) => handlers.set('wireless', fn) };
    for (const sel of ['.mx-refresh', '.mx-leave']) els[sel] = { style: {}, disabled: false, addEventListener: () => {} };
    let html = '';
    const container = {
      get innerHTML() { return html; },
      set innerHTML(v: string) { html = v; },
      querySelector: (sel: string) => {
        if (sel === '.mx-roam') return roamEl;
        if (sel === '.mx-roam-hint-wrap') return hintWrap;
        if (sel === '.mx-open-wireless') return owEl;
        return els[sel] ?? null;
      }
    };
    (globalThis as Record<string, unknown>).document = { hidden: false };
    const cleanup = meshPlugin.mount(container, {
      ubus: {
        call: async (obj: string, method: string) => {
          if (obj === 'flux.mesh' && method === 'status') { statusCalls++; return statusReply; }
          if (obj === 'flux.mesh' && method === 'info') return { engine: 'usteer', wnm: true };
          if (obj === 'flux.mesh' && method === 'nodes') return { nodes: [] };
          if (obj === 'flux.mesh' && method === 'set_roaming') return { ok: true };
          return {};
        }
      },
      toast: () => {},
      navigate: (id: string) => { navTarget = id; }
    });
    await new Promise((r) => setTimeout(r, 20));
    roamEl.checked = true;
    await handlers.get('roam')?.();
    handlers.get('wireless')?.();
    if (typeof cleanup === 'function') cleanup();
    return { html, statusCalls, hintAfterToggle: hintWrap.innerHTML, navTarget };
  };

  // All LAN APs disabled, ieee80211r=1 configured -> checked + disabled hint + Wireless link
  const disabled = await runCase({ role: 'controller', roaming: true, roaming_active: false, lan_ap_total: 2, lan_ap_enabled: 0 });
  assert.match(disabled.html, /class="mx-roam" checked/);
  assert.match(disabled.html, /No Wi-Fi network is turned on\. Roaming starts when one is\./);
  assert.match(disabled.html, /mx-open-wireless/);
  assert.equal(disabled.navTarget, 'main-wi-fi');
  assert.equal(disabled.statusCalls, 2, 're-reads status after set_roaming');
  assert.match(disabled.hintAfterToggle, /No Wi-Fi network is turned on\./);

  // Zero LAN APs configured -> neutral hint
  const none = await runCase({ role: 'controller', roaming: false, roaming_active: false, lan_ap_total: 0, lan_ap_enabled: 0 });
  assert.match(none.html, /No LAN Wi-Fi networks are configured yet\./);

  // Mixed: r=1 only on a disabled AP while another AP is enabled without r=1
  const mixed = await runCase({ role: 'controller', roaming: true, roaming_active: false, lan_ap_total: 2, lan_ap_enabled: 1 });
  assert.match(mixed.html, /Seamless roaming is set only on Wi-Fi networks that are turned off\. Turn it off and on again to apply it to the networks in use\./);

  // Normal active state -> no hint
  const active = await runCase({ role: 'controller', roaming: true, roaming_active: true, lan_ap_total: 2, lan_ap_enabled: 2 });
  assert.doesNotMatch(active.html, /mx-roam-hint"/);

  // Older flux.mesh without new fields -> no false warning
  const legacy = await runCase({ role: 'controller', roaming: true });
  assert.doesNotMatch(legacy.html, /mx-roam-hint"/);
});

test('HW-170: leftover /etc/config/usteer after uninstall never enables steering when flux.mesh info reports usteer: false', async () => {
  ensureBrowserShims();
  let html = '';
  const container: FakeContainer = {
    get innerHTML() { return html; },
    set innerHTML(v: string) { html = v; },
    querySelector: () => null
  };
  (globalThis as Record<string, unknown>).document = { hidden: false };
  const cleanup = meshPlugin.mount(container, {
    ubus: {
      uciGet: async (cfg: string) =>
        cfg === 'usteer'
          ? { values: { '@usteer[0]': { '.type': 'usteer', network: 'lan', band_steering_interval: '30' } } }
          : { values: {} },
      call: async (obj: string, method: string) => {
        if (obj === 'flux.mesh' && method === 'status') return { role: 'controller', roaming: true, roaming_active: true, lan_ap_total: 2, lan_ap_enabled: 2 };
        if (obj === 'flux.mesh' && method === 'info') return { usteer: false, dawn: false, usteer_active: false, dawn_active: false, engine: 'none', wnm: true };
        if (obj === 'flux.mesh' && method === 'nodes') return { nodes: [] };
        return {};
      }
    },
    toast: () => {}
  });
  await new Promise((r) => setTimeout(r, 20));
  if (typeof cleanup === 'function') cleanup();
  assert.match(html, /class="mx-bandsteer"[^>]*disabled/);
  assert.match(html, /class="mx-roamassist-toggle"[^>]*disabled/);
  assert.match(html, /install <span class="mono">usteer<\/span>/i);
});

test('HW-170 (Adopted AP): missing usteer still shows the install usteer tip next to the Gateway-managed hint', async () => {
  ensureBrowserShims();
  let html = '';
  const container: FakeContainer = {
    get innerHTML() { return html; },
    set innerHTML(v: string) { html = v; },
    querySelector: () => null
  };
  (globalThis as Record<string, unknown>).document = { hidden: false };
  const cleanup = meshPlugin.mount(container, {
    ubus: {
      uciGet: async (cfg: string) =>
        cfg === 'usteer'
          ? { values: { '@usteer[0]': { '.type': 'usteer', network: 'lan', band_steering_interval: '30' } } }
          : { values: {} },
      call: async (obj: string, method: string) => {
        if (obj === 'flux.mesh' && method === 'status') return { role: 'agent', mode: 'adopt', gateway_ip: '192.168.1.1', roaming: true, roaming_active: false };
        if (obj === 'flux.mesh' && method === 'info') return { usteer: false, dawn: false, usteer_active: false, dawn_active: false, engine: 'none', wnm: true };
        if (obj === 'flux.mesh' && method === 'nodes') return { nodes: [] };
        return {};
      }
    },
    toast: () => {}
  });
  await new Promise((r) => setTimeout(r, 20));
  if (typeof cleanup === 'function') cleanup();
  assert.match(html, /mx-managed-hint/);
  assert.match(html, /class="mx-bandsteer"[^>]*disabled/);
  assert.match(html, /class="mx-roamassist-toggle"[^>]*disabled/);
  assert.match(html, /install <span class="mono">usteer<\/span>/i);
});
