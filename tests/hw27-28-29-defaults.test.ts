// HIL HW-27/28/29 (approved 2026-12-23): settings returned to their default remove the option, as LuCI
// does, and Flux no longer writes `wmm` (OpenWrt 25.12's wifi/ap.uc always runs WMM, ignores the option).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { loadWireless, saveWireless } from '../src/lib/wireless';
import { applyAuditFixes, runFleetConfigAudit } from '../src/lib/audit';

const wl = (radio1: Record<string, string> = {}) => ({
  radio0: { '.type': 'wifi-device', band: '2g', channel: '1', htmode: 'HE20', country: 'IN' },
  radio1: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'IN', ...radio1 },
  home: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'psk2', key: 'Secret123!abc' }
});

test('HW-28: radio off writes disabled 1; on again removes the option (back to the original section)', async () => {
  const r = createMockRouter({ uci: { wireless: wl() } });
  try {
    const before = JSON.stringify(r.uci.wireless.radio1);
    let radio = (await loadWireless()).find((x) => x.id === 'radio1')!;
    await saveWireless({ ...radio, disabled: true }, radio);
    assert.equal(r.uci.wireless.radio1.disabled, '1');
    radio = (await loadWireless()).find((x) => x.id === 'radio1')!;
    await saveWireless({ ...radio, disabled: false }, radio);
    assert.equal(r.uci.wireless.radio1.disabled, undefined, 'no disabled 0 left behind');
    assert.equal(JSON.stringify(r.uci.wireless.radio1), before);
  } finally {
    r.restore();
  }
});

test('HW-28: a radio already on with no disabled option is not touched by another change', async () => {
  const r = createMockRouter({ uci: { wireless: wl() } });
  try {
    const radio = (await loadWireless()).find((x) => x.id === 'radio1')!;
    await saveWireless({ ...radio, channel: '40' }, radio);
    const dels = r.calls.filter((c) => `${c.object}.${c.method}` === 'uci.delete' && (c.params as { option?: string }).option === 'disabled');
    assert.equal(dels.length, 0);
    assert.equal(r.uci.wireless.radio1.disabled, undefined);
  } finally {
    r.restore();
  }
});

test('HW-27: saving an SSID does not write wmm, and an existing wmm option is left alone', async () => {
  const r = createMockRouter({ uci: { wireless: { ...wl(), home: { ...wl().home, wmm: '0' } } } });
  try {
    const radio = (await loadWireless()).find((x) => x.id === 'radio1')!;
    await saveWireless({ ...radio, ssids: radio.ssids.map((s) => ({ ...s, ssid: 'Home2' })) }, radio);
    assert.equal(r.uci.wireless.home.ssid, 'Home2');
    assert.equal(r.uci.wireless.home.wmm, '0', 'Flux does not rewrite a user/LuCI value it does not control');
    const wmmWrites = r.calls.filter((c) => `${c.object}.${c.method}` === 'uci.set' && 'wmm' in ((c.params as { values?: object }).values ?? {}));
    assert.equal(wmmWrites.length, 0);
  } finally {
    r.restore();
  }
  for (const f of ['src/lib/wireless.ts', 'src/lib/guest.ts', 'src/lib/iot.ts']) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /\bwmm: '/, `${f} writes no wmm`);
  }
  assert.doesNotMatch(readFileSync('src/components/wireless/WifiSsidAccess.svelte', 'utf8'), /bind:checked=\{s\.wmm\}/, 'WMM is shown read-only');
});

test('HW-29: re-enabling a disabled stock WAN rule removes `enabled` instead of writing 1', async () => {
  const r = createMockRouter({
    uci: {
      wireless: wl(),
      firewall: { ping: { '.type': 'rule', name: 'Allow-Ping', src: 'wan', proto: 'icmp', target: 'ACCEPT', enabled: '0' } }
    },
    handlers: {
      'flux.mesh.status': () => ({ role: 'standalone' }),
      'flux.mesh.nodes': () => ({ nodes: [] }),
      'flux.mesh.info': () => ({ usteer: true, dawn: false }),
      'uci.apply': () => ({}),
      'uci.confirm': () => ({}),
      'luci.getUnixtime': () => ({ result: Math.floor(Date.now() / 1000) }),
      'system.info': () => ({ localtime: Math.floor(Date.now() / 1000) }),
      'system.board': () => ({ hostname: 'Gateway', release: { builddate: '1792273538' } })
    }
  });
  try {
    const report = await runFleetConfigAudit();
    const f = report.findings.find((x) => x.ruleId === 'restore-stock-icmp-rule');
    assert.ok(f);
    const res = await applyAuditFixes([f!], { gatewayIp: report.gatewayIp });
    assert.equal(res.applied, 1);
    assert.equal(r.uci.firewall.ping.enabled, undefined);
    assert.equal(r.uci.firewall.ping.name, 'Allow-Ping');
  } finally {
    r.restore();
  }
});
