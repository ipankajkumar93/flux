import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { framedByOtherSite } from '../src/lib/framing';
import { VNSTAT_BIN, loadVnstat } from '../src/lib/history';
import { loadMonitorSnapshot } from '../src/lib/monitor';
import { saveUpnp } from '../src/lib/upnp';
import meshPlugin from '../public/plugins/mesh/mesh.js';

// S-24: another website could show Flux in a frame and lay its own buttons over ours.
test('Flux refuses to run in a frame of another website, but runs on its own', () => {
  const own = { location: { origin: 'https://192.168.1.1' } };
  const alone: Record<string, unknown> = { ...own };
  alone.self = alone.top = alone;
  assert.equal(framedByOtherSite(alone as never), false);
  assert.equal(framedByOtherSite({ ...own, self: {}, top: { ...own } } as never), false, 'a page of the same router');
  assert.equal(
    framedByOtherSite({ ...own, self: {}, top: { location: { origin: 'https://example.org' } } } as never),
    true
  );
  const hidden = {
    get location(): never {
      throw new Error('SecurityError');
    }
  };
  assert.equal(framedByOtherSite({ ...own, self: {}, top: hidden } as never), true, 'browsers hide a foreign page');
});

// S-06/S-07: names come from other routers on the network.
test('the mesh page shows a hostile router name and address as text', async () => {
  const evil = `<img src=x onerror=alert(1)>"'`;
  let html = '';
  const page = {
    get innerHTML() {
      return html;
    },
    set innerHTML(v: string) {
      html = v;
    },
    querySelector: () => null
  };
  const cleanup = meshPlugin.mount(
    page as never,
    {
      ubus: {
        call: async (_obj: string, method: string) => {
          if (method === 'status') return { role: 'controller', backhaul: 'wired', roaming: true };
          if (method === 'nodes')
            return {
              nodes: [
                { name: 'main', ip: '192.168.1.1', role: 'controller', self: true },
                { name: evil, ip: evil, role: 'agent', mode: 'adopt', self: false }
              ]
            };
          return {};
        }
      },
      toast: () => {}
    } as never
  );
  try {
    await new Promise((r) => setTimeout(r, 20));
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;&quot;&#39;/);
    assert.doesNotMatch(html, /<img/);
  } finally {
    if (typeof cleanup === 'function') cleanup();
  }
});

test('UPnP: a failed read of the settings stops the save instead of adding a second section', async () => {
  const router = createMockRouter({
    uci: { upnpd: { config: { '.type': 'upnpd', enabled: '1' } } },
    handlers: {
      'uci.get': () => {
        throw Object.assign(new Error('Request timed out'), { code: 7 });
      }
    }
  });
  try {
    await assert.rejects(saveUpnp({ installed: true, id: 'config', enabled: false, secure: true, leases: [] }));
    assert.equal(router.calls.filter((c) => c.object === 'uci' && c.method !== 'get').length, 0, 'nothing written');
  } finally {
    router.restore();
  }
});

test('Usage History skips an empty vnStat entry', async () => {
  const entry = (day: number) => ({ date: { year: 2026, month: 12, day }, rx: 1000, tx: 500 });
  const router = createMockRouter({
    uci: { vnstat: { v: { '.type': 'vnstat', interface: ['eth1'] } } },
    stats: { [VNSTAT_BIN]: { type: 'file' } },
    execHandlers: [
      {
        match: (c) => c.endsWith('vnstat'),
        reply: () => ({
          code: 0,
          stdout: JSON.stringify({
            interfaces: [{ name: 'eth1', traffic: { day: [null, entry(5), entry(6), null], month: [null, entry(1)] } }]
          })
        })
      }
    ]
  });
  try {
    const vn = await loadVnstat();
    assert.equal(vn.days.length, 2);
    assert.equal(vn.months.length, 1);
    assert.equal(vn.today.rx, 1000);
  } finally {
    router.restore();
  }
});

test('Speed & Uptime names the real internet connection', async () => {
  const router = createMockRouter({
    handlers: {
      'flux.monitor.capabilities': () => ({ available: true, tools: {}, config: {} }),
      'flux.monitor.status': () => ({ events: [], results: [], job: { running: false } }),
      'network.interface.dump': () => ({
        interface: [
          {
            interface: 'wwan',
            up: true,
            proto: 'dhcp',
            l3_device: 'phy1-sta0',
            uptime: 60,
            route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.0.1' }]
          }
        ]
      })
    }
  });
  try {
    assert.equal((await loadMonitorSnapshot()).wanIface, 'wwan');
  } finally {
    router.restore();
  }
});
