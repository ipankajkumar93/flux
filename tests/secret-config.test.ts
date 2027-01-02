// Regression (HW-187 ddns token, HW-194 WireGuard private key): network & ddns are read through
// flux.config so secrets never cross /ubus, and direct read.uci omits both configs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getUciConfig, getUciOption, getUciSection } from '../src/lib/schemas';
import { callBatch, uciChanges, uciGet, uciSet } from '../src/lib/ubus';
import { loadVpn } from '../src/lib/vpn';
import { createMockRouter } from './helpers/mockRouter';

test('HW-187/HW-194: ACL grants flux.config and removes network/ddns from read.uci', () => {
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as {
    flux: { read: { ubus: Record<string, string[]>; uci: string[] }; write: { uci: string[] } };
    'flux-readonly': { read: { ubus: Record<string, string[]>; uci: string[] } };
  };
  assert.deepEqual(acl.flux.read.ubus['flux.config'], ['get', 'changes']);
  assert.equal(acl.flux.read.uci.includes('network'), false);
  assert.equal(acl.flux.read.uci.includes('ddns'), false);
  assert.equal(acl.flux.write.uci.includes('network'), true);
  assert.equal(acl.flux.write.uci.includes('ddns'), true);
  assert.equal(acl['flux-readonly'].read.ubus['flux.config'], undefined);
  assert.equal(acl['flux-readonly'].read.uci.includes('network'), false);
  assert.equal(acl['flux-readonly'].read.uci.includes('ddns'), false);
  const mk = readFileSync('openwrt/Makefile', 'utf8');
  const dep = readFileSync('scripts/hil/deploy.sh', 'utf8');
  const cfgHelper = readFileSync('openwrt/files/usr/libexec/rpcd/flux.config', 'utf8');
  assert.match(mk, /flux\.config/);
  assert.match(dep, /flux\.config/);
  // SEG-12: 3-element ucode uci.changes ["set", sec, type] is normalized to ["add", sec, type] like rpcd.
  assert.match(cfgHelper, /row\[0\] == 'set' && length\(row\) == 3\) row\[0\] = 'add'/);
  // rpcd only auto-injects ubus_rpc_session when omitted from METHODS (declaring it fails with -32602 and hides staged edits).
  const methodsBlock = /const METHODS = \{([\s\S]*?)\};/.exec(cfgHelper)?.[1] ?? '';
  assert.equal(methodsBlock.includes('ubus_rpc_session'), false);
  // VPN-05: wg show all dump sends raw private keys over /ubus and must not be granted.
  const writeFileAcl = (
    JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as {
      flux: { write: { file: Record<string, string[]> } };
    }
  ).flux.write.file;
  assert.equal('/usr/bin/wg show all dump' in writeFileAcl, false);
  assert.deepEqual(writeFileAcl['/usr/bin/wg show all public-key'], ['exec']);
  assert.deepEqual(writeFileAcl['/usr/bin/wg show all latest-handshakes'], ['exec']);
  assert.deepEqual(writeFileAcl['/usr/bin/wg show all transfer'], ['exec']);
});

test('HW-187/HW-194: getUciConfig, uciGet and uciChanges strip secrets for network and ddns', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        wg0: { '.type': 'interface', proto: 'wireguard', private_key: 'SECRET-WG-PRIV', listen_port: '51820' },
        wan: { '.type': 'interface', proto: 'pppoe', username: 'isp', password: 'SECRET-PPPOE-PASS' }
      },
      ddns: {
        myddns: { '.type': 'service', service_name: 'duckdns.org', username: 'me', password: 'SECRET-DDNS-TOKEN' }
      },
      system: {
        cfg01: { '.type': 'system', hostname: 'gw' }
      }
    }
  });
  try {
    const net = await getUciConfig('network');
    assert.equal(net.wg0?.listen_port, '51820');
    assert.equal('private_key' in (net.wg0 ?? {}), false);
    assert.equal('password' in (net.wan ?? {}), false);
    assert.equal(net.wan?.username, 'isp');

    const ddns = await getUciConfig('ddns');
    assert.equal(ddns.myddns?.username, 'me');
    assert.equal('password' in (ddns.myddns ?? {}), false);

    const wgSec = await getUciSection('network', 'wg0');
    assert.equal('private_key' in wgSec, false);
    await assert.rejects(() => getUciOption('network', 'wg0', 'private_key'), /Permission denied/);
    await assert.rejects(() => uciGet('ddns', 'myddns', 'password'), /Permission denied/);
    assert.equal(await getUciOption('network', 'wg0', 'listen_port'), '51820');

    await uciSet('network', 'wg0', { private_key: 'NEW-PRIV', listen_port: '51821' });
    await uciSet('ddns', 'myddns', { password: 'NEW-TOKEN' });
    const ch = await uciChanges();
    const text = JSON.stringify(ch);
    assert.equal(text.includes('NEW-PRIV'), false);
    assert.equal(text.includes('NEW-TOKEN'), false);
    assert.match(text, /51821/);
    assert.match(text, /••••••/);
  } finally {
    router.restore();
  }
});

test('VPN-05: callBatch redirects uci.get for network and ddns through flux.config', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        wg0: { '.type': 'interface', proto: 'wireguard', private_key: 'BATCH-SECRET', listen_port: '51820' }
      },
      ddns: {
        myddns: { '.type': 'service', password: 'BATCH-TOKEN', username: 'alice' }
      },
      system: {
        cfg: { '.type': 'system', hostname: 'OpenWrt' }
      }
    }
  });
  try {
    const res = await callBatch([
      { object: 'uci', method: 'get', params: { config: 'network' } },
      { object: 'uci', method: 'get', params: { config: 'ddns', section: 'myddns', option: 'password' } },
      { object: 'uci', method: 'get', params: { config: 'system' } }
    ]);
    assert.equal(
      router.calls.some((c) => c.object === 'uci' && c.method === 'get' && (c.params.config === 'network' || c.params.config === 'ddns')),
      false
    );
    assert.equal(res[0]?.ok, true);
    assert.equal(JSON.stringify(res[0]).includes('BATCH-SECRET'), false);
    assert.equal(res[1]?.ok, false);
    if (res[1] && !res[1].ok) assert.equal(res[1].error.code, 6);
    assert.equal(res[2]?.ok, true);
  } finally {
    router.restore();
  }
});

test('VPN-05: loadVpn reads WireGuard public-key/handshakes/transfer without wg show all dump', async () => {
  const wgExecs: string[] = [];
  const router = createMockRouter({
    uci: {
      network: {
        wg0: {
          '.type': 'interface',
          proto: 'wireguard',
          private_key: 'NEVER-RETURNED',
          listen_port: '51820',
          addresses: ['10.66.66.1/24']
        },
        peer1: {
          '.type': 'wireguard_wg0',
          description: 'Phone',
          public_key: 'PEERPUB1=',
          allowed_ips: ['10.66.66.2/32']
        }
      }
    },
    execHandlers: [
      {
        match: (c) => c.includes('/usr/bin/wg'),
        reply: (_cmd, params) => {
          wgExecs.push(params.join(' '));
          if (params.includes('dump')) throw new Error('must never call wg show all dump');
          if (params.includes('public-key')) return { code: 0, stdout: 'wg0\tSRVPUB1=\n', stderr: '' };
          if (params.includes('latest-handshakes'))
            return { code: 0, stdout: 'wg0\tPEERPUB1=\t1798800000\n', stderr: '' };
          if (params.includes('transfer')) return { code: 0, stdout: 'wg0\tPEERPUB1=\t1234\t5678\n', stderr: '' };
          return { code: 1, stdout: '', stderr: '' };
        }
      }
    ]
  });
  try {
    const st = await loadVpn();
    assert.deepEqual(wgExecs.sort(), ['show all latest-handshakes', 'show all public-key', 'show all transfer']);
    assert.equal(st.wg[0]?.publicKey, 'SRVPUB1=');
    assert.equal(st.wg[0]?.peers[0]?.lastHandshake, 1798800000);
    assert.equal(st.wg[0]?.peers[0]?.rxBytes, 1234);
    assert.equal(st.wg[0]?.peers[0]?.txBytes, 5678);
  } finally {
    router.restore();
  }
});
