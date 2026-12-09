import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { loadPlugins, buildNav, plugins, type FluxPlugin } from '../src/lib/plugins';
import { nav } from '../src/lib/nav';
import meshPlugin from '../public/plugins/mesh/mesh.js';
import { ensureBrowserShims } from './helpers/mockRouter';

test('plugins.ts skips hub-embedded plugins in buildNav, merges external plugins, and ignores 404 manifest', async () => {
  ensureBrowserShims();
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response('missing', { status: 404 })) as typeof fetch;
    plugins.set([]);
    await loadPlugins();
    assert.equal(get(plugins).length, 0);

    const mockMesh: FluxPlugin = { id: 'mesh', title: 'Mesh Wi-Fi', group: 'Network', mount: () => {} };
    const standalone: FluxPlugin = { id: 'custom-tool', title: 'Custom Tool', group: 'Tools', icon: 'i-diag', mount: () => {} };
    const built = buildNav(nav, [mockMesh, standalone]);

    // `mesh` lives inside hub-wifi tabs so it must not duplicate in sidebar
    const flatIds = built.flatMap((g) => g.items.map((i) => i.id));
    assert.equal(flatIds.includes('mesh'), false);
    assert.equal(flatIds.includes('custom-tool'), true);
    assert.equal(built.find((g) => g.label === 'Tools')?.items[0].icon, 'i-diag');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('mesh.js plugin renders controller/standalone views, handles join validation + wired AP confirm, and degrades when uninstalled', async () => {
  ensureBrowserShims();

  const handlers = new Map<string, (...args: any[]) => any>();
  const elements: Record<string, any> = {};
  const mkEl = (sel: string, initial: Record<string, any> = {}) => {
    const el: Record<string, any> = {
      style: {},
      value: '',
      checked: false,
      disabled: false,
      ...initial,
      addEventListener: (_ev: string, fn: (...args: any[]) => any) => { handlers.set(sel, fn); }
    };
    elements[sel] = el;
    return el;
  };

  let html = '';
  const container: any = {
    get innerHTML() { return html; },
    set innerHTML(v: string) { html = v; },
    querySelector: (sel: string) => elements[sel] ?? null
  };

  const toasts: string[] = [];
  let appliedWiredArgs: any = null;
  let confirmCalls: any[] = [];

  // 1. Uninstalled fallback when flux.mesh.status throws
  let cleanup = meshPlugin.mount(container, {
    ubus: { call: async () => { throw new Error('NOT_FOUND'); } },
    toast: (m: string) => toasts.push(m)
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(html, /Mesh isn't set up on this router yet/);
  if (typeof cleanup === 'function') cleanup();

  // 2. Standalone node joining mesh + Wired AP transition validation & confirm flow
  mkEl('.mx-ap', { checked: true });
  mkEl('.mx-ap-opts');
  mkEl('.mx-ap-proto', { value: 'static' });
  mkEl('.mx-ap-static');
  mkEl('.mx-ap-ip', { value: 'bad-ip' });
  mkEl('.mx-ap-gw', { value: '192.168.1.1' });
  mkEl('.mx-joincode', { value: 'JOIN-XYZ' });
  mkEl('.mx-join');
  mkEl('.mx-makemain');
  mkEl('.mx-roam');
  mkEl('.mx-refresh');

  cleanup = meshPlugin.mount(container, {
    ubus: {
      call: async (obj: string, method: string, params: Record<string, unknown>) => {
        if (obj === 'flux.mesh' && method === 'status') return { role: 'standalone', backhaul: 'wired', roaming: true };
        if (obj === 'flux.mesh' && method === 'info') return { dawn: true };
        if (obj === 'flux.mesh' && method === 'nodes') return { nodes: [{ name: 'this', ip: '192.168.1.2', role: 'standalone', self: true }] };
        if (obj === 'flux.mesh' && method === 'join') return { ok: true, ssid: 'MeshNet', message: 'Joined MeshNet' };
        if (obj === 'flux.mesh' && method === 'set_roaming') throw new Error('denied');
        return {};
      }
    },
    ap: {
      loadState: async () => ({
        currentMode: 'router', lanIp: '192.168.1.2', lanNetmask: '255.255.255.0',
        lanGateway: '192.168.1.1', lanDns: '192.168.1.1', canBridgeWanPort: true
      }),
      applyWired: async (args: any) => { appliedWiredArgs = args; }
    },
    confirm: (label: string, opts: any) => { confirmCalls.push({ label, opts }); },
    toast: (m: string) => toasts.push(m)
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.match(html, /Join an existing mesh/);

  // Invalid static AP IP rejected before calling flux.mesh.join
  await handlers.get('.mx-join')?.();
  assert.ok(toasts.some((t) => /valid AP IP/.test(t)));
  assert.equal(appliedWiredArgs, null);

  // Valid static AP IP joins mesh, applies Wired AP, and triggers rollback confirm
  elements['.mx-ap-ip'].value = '192.168.1.5';
  await handlers.get('.mx-join')?.();
  assert.equal(appliedWiredArgs?.lanIp, '192.168.1.5');
  assert.equal(confirmCalls.length, 1);
  assert.equal(confirmCalls[0].opts.newIp, '192.168.1.5');

  // Roaming failure reverts checkbox
  elements['.mx-roam'].checked = false;
  await handlers.get('.mx-roam')?.();
  assert.equal(elements['.mx-roam'].checked, true);

  if (typeof cleanup === 'function') cleanup();
});
