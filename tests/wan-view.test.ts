// Internet (WAN) page split out in U-R5v: review diff, live texts, and apply-with-rollback order.
import test from 'node:test';
import { readUi } from './helpers/source';
import assert from 'node:assert/strict';
import type { WanCfg } from '../src/lib/wan';
import type { WanStatus } from '../src/lib/net';
import {
  isOtherProto,
  liveIpText,
  pingText,
  showPublicIpRow,
  wanDiff,
  wanLuciRows,
  wanProtoChoices
} from '../src/lib/wanView';
import { applyWanRun, type WanDeps } from '../src/lib/wanRun';

const base: WanCfg = {
  iface: 'wan',
  proto: 'dhcp',
  username: '',
  password: '',
  ipaddr: '',
  netmask: '',
  gateway: '',
  peerdns: true,
  dns: '',
  device: 'eth1',
  vlanId: '',
  macaddr: '',
  mtu: ''
};

test('review diff lists only changed fields and never shows the PPPoE password', () => {
  assert.deepEqual(wanDiff(base, base), []);
  const pppoe = { ...base, proto: 'pppoe', username: 'me', password: 'secret' };
  assert.deepEqual(wanDiff(base, pppoe), [
    { label: 'Connection type', before: 'Automatic (DHCP)', after: 'PPPoE' },
    { label: 'PPPoE username', before: '—', after: 'me' },
    { label: 'PPPoE password', before: '—', after: 'changed' }
  ]);
  const st = { ...base, proto: 'static', ipaddr: '203.0.113.5', netmask: '255.255.255.0', gateway: '203.0.113.1' };
  assert.deepEqual(
    wanDiff(base, st).map((r) => r.label),
    ['Connection type', 'IP address', 'Subnet mask', 'Gateway']
  );
  assert.deepEqual(wanDiff(base, { ...base, peerdns: false, dns: '1.1.1.1', mtu: '1492' }), [
    { label: 'DNS', before: "ISP's DNS", after: '1.1.1.1' },
    { label: 'MTU', before: '—', after: '1492' }
  ]);
});

test('protocol choices: no PPPoE on a Wi-Fi uplink; unknown protocols stay selectable', () => {
  assert.equal(wanProtoChoices({}).length, 3);
  assert.deepEqual(
    wanProtoChoices({ wifiUplink: 'Home' }).map((p) => p.v),
    ['dhcp', 'static']
  );
  assert.equal(isOtherProto('3g'), true);
  assert.equal(isOtherProto('dhcp'), false);
  assert.equal(isOtherProto(''), false);
});

test('live texts', () => {
  const live = { up: true, ipv4: '192.168.0.210', ipv4Mask: 24 } as WanStatus;
  assert.equal(liveIpText(live), '192.168.0.210/24');
  assert.equal(liveIpText({ ipv4: null }), '—');
  assert.equal(liveIpText({ ipv4: null, up: true }), 'No IPv4 address', 'WAN-12: up with IPv6 only');
  assert.equal(liveIpText({ ipv4: null, up: false }), '—');
  assert.equal(showPublicIpRow(live, null), true);
  assert.equal(showPublicIpRow(live, '192.168.0.210'), false);
  assert.equal(showPublicIpRow({ ...live, ipv4: '203.0.113.5' }, null), false);
  assert.equal(pingText({ ok: true }), 'Internet reachable (1.1.1.1)');
  assert.equal(pingText({ ok: false, output: '' }), 'No response');
  assert.match(wanLuciRows(undefined)[0]!.luci, /→ wan →/);
});

function fake(fail = false) {
  const log: string[] = [];
  const deps = {
    saveWan: async () => {
      log.push('save');
      if (fail) throw new Error('uci busy');
    },
    startRollbackConfirm: (label: string, o: { onKeep: () => void; onRevert: () => void }) => {
      log.push(`confirm:${label}`);
      o.onKeep();
    },
    toast: (m: string) => void log.push(`toast:${m}`)
  };
  return { deps: deps as unknown as WanDeps, log };
}
const hooks = (log: string[]) => ({
  onStaged: () => void log.push('staged'),
  onKeep: () => void log.push('keep'),
  onRevert: () => void log.push('revert')
});

test('apply: lib check, save, then the rollback confirm', async () => {
  const f = fake();
  assert.equal(await applyWanRun(base, hooks(f.log), f.deps), true);
  assert.deepEqual(f.log, ['save', 'staged', 'confirm:Internet settings', 'keep']);
});

test('apply: an invalid config is refused before anything is staged; save errors are shown', async () => {
  const bad = fake();
  assert.equal(await applyWanRun({ ...base, proto: 'static', ipaddr: 'x' }, hooks(bad.log), bad.deps), false);
  assert.ok(!bad.log.includes('save'));
  assert.match(bad.log[0]!, /^toast:/);
  const err = fake(true);
  assert.equal(await applyWanRun(base, hooks(err.log), err.deps), false);
  assert.deepEqual(err.log, ['save', 'toast:uci busy']);
});

test('WAN form: Wi-Fi uplink note uses the shared notice', () => {
  const form = readUi('src/components/wan/WanForm.svelte');
  assert.match(form, /\{#if cfg\.wifiUplink\}\s*<Notice role="note"/);
});

test('HW-176 / F-10: pppoeFailureReason reports refused credentials from pppd logs and clears after success', async () => {
  const view = (await import('../src/lib/wanView')) as typeof import('../src/lib/wanView') & {
    pppoeFailureReason?: (entries: { msg: string }[]) => string;
  };
  assert.equal(typeof view.pppoeFailureReason, 'function');
  const fn = view.pppoeFailureReason!;
  assert.equal(fn([]), '');
  assert.equal(fn([{ msg: 'daemon.err dnsmasq: unrelated error' }]), '');
  assert.match(
    fn([
      { msg: 'daemon.notice pppd[123]: CHAP authentication failed: bad credentials' },
      { msg: 'daemon.info hostapd: unrelated' }
    ]),
    /refused.*username or password/i
  );
  assert.equal(
    fn([
      { msg: 'daemon.err pppd[123]: PAP authentication failed' },
      { msg: 'daemon.notice pppd[123]: remote IP address 203.0.113.1' }
    ]),
    '',
    'later successful PPP connection clears older auth failure'
  );
});

test('HW-179 WAN-08: mtuWarning warns below 1280 bytes that IPv6 stops (and WanForm/Modal surface it)', async () => {
  const view = (await import('../src/lib/wanView')) as typeof import('../src/lib/wanView') & {
    mtuWarning?: (mtu: string) => string;
  };
  assert.equal(typeof view.mtuWarning, 'function');
  const fn = view.mtuWarning!;
  assert.equal(fn(''), '');
  assert.equal(fn('1500'), '');
  assert.equal(fn('1280'), '');
  assert.equal(fn('575'), '', 'out-of-range handled by wanProblem');
  assert.match(fn('1200'), /1200[\s\S]*IPv6/i);
  assert.match(fn('576'), /576[\s\S]*1280[\s\S]*IPv6/i);
  const form = readUi('src/components/wan/WanForm.svelte');
  assert.match(form, /mtuWarning\(/);
  const screen = readUi('src/screens/Wan.svelte');
  assert.match(screen, /mtuWarning\(/);
});

test('HW-182 WAN-10: Wan.svelte polls getWanLive using POLL_MS.wanStatus while open without overwriting unsaved edits', () => {
  const screen = readUi('src/screens/Wan.svelte');
  assert.match(screen, /setInterval\(/);
  assert.match(screen, /POLL_MS\.wanStatus/);
  assert.match(screen, /document\.hidden/);
  assert.match(screen, /clearInterval\(/);
});
