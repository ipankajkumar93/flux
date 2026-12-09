import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import {
  BANDWIDTH_NFT_PATH,
  bandwidthSectionId,
  validateBandwidthRate,
  mbpsToNftLimit,
  renderBandwidthNft,
  loadBandwidthState,
  saveBandwidthLimit,
  removeBandwidthLimit
} from '../src/lib/bandwidth';
import { getDeviceStatusBadges } from '../src/lib/devices';

test('bandwidth.ts validates rates, converts Mbps to nftables limits, and renders inet fw4 chain', () => {
  assert.equal(bandwidthSectionId('DE:AD:BE:00:01:25'), 'bw_deadbe000125');

  assert.deepEqual(validateBandwidthRate('', 'Download'), { ok: true, value: null });
  assert.deepEqual(validateBandwidthRate(' 25.5 ', 'Download'), { ok: true, value: 25.5 });
  assert.equal(validateBandwidthRate('0', 'Download').ok, false);
  assert.equal(validateBandwidthRate('-5', 'Upload').ok, false);
  assert.equal(validateBandwidthRate('20000', 'Upload').ok, false);

  assert.deepEqual(mbpsToNftLimit(10), { kbytesPerSec: 1250, burstKbytes: 125 });
  assert.deepEqual(mbpsToNftLimit(0.5), { kbytesPerSec: 63, burstKbytes: 16 });

  const emptyNft = renderBandwidthNft([]);
  assert.match(emptyNft, /no active per-device bandwidth limits/);
  assert.equal(emptyNft.includes('chain flux_bw_forward'), false);

  const nft = renderBandwidthNft([
    { id: 'bw_1', mac: 'DE:AD:BE:00:01:25', ip: '192.168.1.101', name: 'Apple TV', enabled: true, downMbps: 20, upMbps: 5 },
    { id: 'bw_2', mac: 'AA:BB:CC:DD:EE:FF', ip: '192.168.1.102', name: 'Disabled', enabled: false, downMbps: 10, upMbps: 10 }
  ]);
  assert.match(nft, /chain flux_bw_forward \{/);
  assert.match(nft, /type filter hook forward priority 1; policy accept;/);
  assert.match(nft, /ip daddr 192\.168\.1\.101 limit rate over 2500 kbytes\/second burst 250 kbytes drop/);
  assert.match(nft, /ether saddr de:ad:be:00:01:25 limit rate over 625 kbytes\/second burst 63 kbytes drop/);
  assert.equal(nft.includes('192.168.1.102'), false);
});

test('bandwidth.ts loads flow_offloading flag and persists/removes per-device limits via UCI + fw4', async () => {
  const writtenFiles: Record<string, string> = {};
  const router = createMockRouter({
    uci: {
      flux: {},
      firewall: {
        '@defaults[0]': { '.type': 'defaults', flow_offloading: '1' }
      }
    },
    handlers: {
      'file.write': (p) => {
        writtenFiles[String(p.path)] = String(p.data ?? '');
        return {};
      }
    }
  });

  try {
    const st0 = await loadBandwidthState();
    assert.equal(st0.flowOffloading, true);
    assert.deepEqual(st0.limits, {});

    await assert.rejects(
      () => saveBandwidthLimit({ mac: 'DE:AD:BE:00:01:25', ip: '', name: 'Phone', enabled: true, downMbps: 10, upMbps: null }),
      /IPv4/
    );

    await saveBandwidthLimit({
      mac: 'DE:AD:BE:00:01:25',
      ip: '192.168.1.101',
      name: 'Living Room Apple TV',
      enabled: true,
      downMbps: 25,
      upMbps: 5
    });

    assert.equal(router.uci.flux.bw_deadbe000125.down_mbps, '25');
    assert.equal(router.uci.flux.bw_deadbe000125.up_mbps, '5');
    assert.match(writtenFiles[BANDWIDTH_NFT_PATH], /ip daddr 192\.168\.1\.101 limit rate over 3125 kbytes\/second/);
    assert.ok(router.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === '/etc/init.d/firewall'));

    const st1 = await loadBandwidthState();
    assert.equal(st1.limits['DE:AD:BE:00:01:25']?.downMbps, 25);

    await removeBandwidthLimit('DE:AD:BE:00:01:25');
    assert.equal(router.uci.flux.bw_deadbe000125, undefined);
    assert.match(writtenFiles[BANDWIDTH_NFT_PATH], /no active per-device bandwidth limits/);
  } finally {
    router.restore();
  }
});

test('getDeviceStatusBadges reports Blocked, Parental, and Bandwidth limit consistently', () => {
  assert.deepEqual(
    getDeviceStatusBadges({
      blocked: true,
      parental: { mode: 'scheduled', from: '21:00', to: '07:00' },
      bandwidth: { enabled: true, downMbps: 20, upMbps: null }
    }).map((b) => b.text),
    ['Blocked', 'Parental · 21:00–07:00', 'Limit · ↓20/↑∞ Mbps']
  );

  assert.deepEqual(
    getDeviceStatusBadges({
      blocked: false,
      parental: { mode: 'paused', from: '21:00', to: '07:00' },
      bandwidth: { enabled: false, downMbps: 10, upMbps: 5 }
    }).map((b) => b.text),
    ['Internet paused']
  );

  assert.deepEqual(
    getDeviceStatusBadges({
      blocked: false,
      parental: { mode: 'paused', paused: true, scheduled: true, from: '21:00', to: '07:00' },
      bandwidth: { enabled: true, downMbps: 25, upMbps: 5 }
    }).map((b) => b.text),
    ['Internet paused', 'Parental · 21:00–07:00', 'Limit · ↓25/↑5 Mbps']
  );
});

test('bandwidth.ts detects flow_offloading_hw, enforces IPv4 for download-only limits, allows upload-only by MAC, and ignores invalid MAC removal', async () => {
  const writtenFiles: Record<string, string> = {};
  const router = createMockRouter({
    uci: {
      flux: {},
      firewall: {
        '@defaults[0]': { '.type': 'defaults', flow_offloading: '0', flow_offloading_hw: '1' }
      }
    },
    handlers: {
      'file.write': (p) => { writtenFiles[String(p.path)] = String(p.data ?? ''); return {}; }
    },
    execHandlers: [
      { match: (c) => c === '/etc/init.d/firewall', reply: () => ({ code: 0 }) }
    ]
  });

  try {
    const st0 = await loadBandwidthState();
    assert.equal(st0.flowOffloading, true);

    await assert.rejects(() => saveBandwidthLimit({
      mac: 'not-a-mac', ip: '192.168.1.50', name: 'Bad', enabled: true, downMbps: 10, upMbps: null
    }), /Invalid device MAC/);

    await assert.rejects(() => saveBandwidthLimit({
      mac: 'AA:BB:CC:DD:EE:10', ip: '', name: 'NoIP', enabled: true, downMbps: 10, upMbps: null
    }), /Download limit requires a known or Static IPv4/);

    // Upload-only works by MAC without IPv4
    await saveBandwidthLimit({
      mac: 'aa:bb:cc:dd:ee:10', ip: '', name: 'Phone', enabled: true, downMbps: null, upMbps: 4
    });
    assert.match(writtenFiles[BANDWIDTH_NFT_PATH], /ether saddr aa:bb:cc:dd:ee:10 limit rate over 500 kbytes\/second/);

    // Removing a non-existent MAC skips uci.apply and only reloads firewall nftables
    const appliesBefore = router.calls.filter((c) => c.object === 'uci' && c.method === 'apply').length;
    await removeBandwidthLimit('AA:BB:CC:DD:EE:99');
    const appliesAfter = router.calls.filter((c) => c.object === 'uci' && c.method === 'apply').length;
    assert.equal(appliesAfter, appliesBefore);

    await assert.rejects(() => removeBandwidthLimit('bad'), /Invalid device MAC/);
  } finally {
    router.restore();
  }
});
