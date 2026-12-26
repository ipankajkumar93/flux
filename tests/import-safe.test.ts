// S-31: .ovpn files that run commands or write files are refused before anything reaches the router.
// S-05: one CSV cell helper for every export. S-04: only Tailscale's own sign-in link is ever shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { refusedOvpnOptions } from '../src/lib/ovpnImport';
import { addOvpnClient } from '../src/lib/vpn';
import { csvCell } from '../src/lib/csv';
import { exportFleetDevicesCsv } from '../src/lib/fleet';
import { loadTailscale } from '../src/lib/tailscale';

const CLEAN = [
  'client',
  'dev tun',
  'proto udp',
  'remote vpn.example.com 1194',
  'cipher AES-256-GCM',
  'script-security 2',
  'setenv opt block-outside-dns',
  '# up /etc/openvpn/update-resolv-conf',
  '; down "/bin/x y"',
  'verb 3',
  '<ca>',
  '-----BEGIN CERTIFICATE-----',
  'MIIBszCCAVmgAwIBAgIUQ',
  '-----END CERTIFICATE-----',
  '</ca>'
].join('\r\n');

test('an ordinary client profile is accepted, comments and certificates included', () => {
  assert.deepEqual(refusedOvpnOptions(CLEAN), []);
});

test('every way of writing a command option is recognised', () => {
  for (const line of [
    'up /tmp/x.sh',
    '   up\t/tmp/x.sh',
    '--up /tmp/x.sh',
    '"up" /tmp/x.sh',
    "'up' /tmp/x.sh",
    '"up"/tmp/x.sh',
    '\\ up /tmp/x.sh',
    'setenv opt up /tmp/x.sh',
    'setenv opt setenv opt "up" /tmp/x.sh',
    '\uFEFFup /tmp/x.sh',
    'up "/bin/sh -c \'reboot\'" # note'
  ]) {
    assert.deepEqual(refusedOvpnOptions(line), ['up'], JSON.stringify(line));
  }
  assert.deepEqual(
    refusedOvpnOptions('client\nplugin /tmp/a.so\ndown /x\nplugin /tmp/b.so\nlog-append /etc/crontabs/root'),
    ['plugin', 'down', 'log-append']
  );
  assert.deepEqual(refusedOvpnOptions('<ca>\nup /tmp/x.sh\n</ca>'), ['up'], 'a fake inline block hides nothing');
});

test('words that only look like options are not refused', () => {
  for (const line of [
    'up',
    'remote up 1194',
    'upx 1',
    'setenv up 1',
    'route 10.0.0.0 255.0.0.0',
    '"up x" y',
    'keepalive 10 60'
  ]) {
    assert.deepEqual(refusedOvpnOptions(line), [], line);
  }
});

test('addOvpnClient refuses such a file, names the options and writes nothing', async () => {
  const router = createMockRouter({ uci: { openvpn: {} } });
  try {
    await assert.rejects(addOvpnClient('Evil', `${CLEAN}\nup /tmp/x.sh\nplugin /tmp/a.so`), /\(up, plugin\)/);
    assert.equal(
      router.calls.some(
        (c) => (c.object === 'file' && c.method === 'write') || (c.object === 'uci' && c.method !== 'get')
      ),
      false
    );
  } finally {
    router.restore();
  }
});

test('csvCell neutralises formulas, keeps numbers and quotes only when needed', () => {
  assert.equal(csvCell('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`);
  assert.equal(csvCell('+cmd|calc'), "'+cmd|calc");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('-2+3'), "'-2+3");
  assert.equal(csvCell('-55 dBm'), '-55 dBm');
  assert.equal(csvCell(-3.5), '-3.5');
  assert.equal(csvCell('a, b'), '"a, b"');
  assert.equal(csvCell(null), '');
});

test('the Devices export neutralises a hostile device name', () => {
  const row = { name: '=1+1', mac: 'AA:BB:CC:DD:EE:FF', ip: '', apName: 'Gateway', vlanId: 1, band: 'wired' };
  const csv = exportFleetDevicesCsv([row] as unknown as Parameters<typeof exportFleetDevicesCsv>[0]);
  assert.match(csv.split('\n')[1] ?? '', /^'=1\+1,/);
});

test('a sign-in link that is not on login.tailscale.com is never shown', async () => {
  let url: unknown;
  const router = createMockRouter({
    handlers: {
      'file.stat': () => ({ type: 'file', size: 1 }),
      'file.exec': () => ({ code: 0, stdout: JSON.stringify({ BackendState: 'NeedsLogin', AuthURL: url }), stderr: '' })
    }
  });
  try {
    for (url of [
      'javascript:alert(1)',
      'https://login.tailscale.com.evil.test/a/1',
      'http://login.tailscale.com/a/1',
      5,
      null
    ]) {
      assert.equal((await loadTailscale()).authUrl, null, String(url));
    }
    url = 'https://login.tailscale.com/a/abc';
    assert.equal((await loadTailscale()).authUrl, url);
  } finally {
    router.restore();
  }
});
