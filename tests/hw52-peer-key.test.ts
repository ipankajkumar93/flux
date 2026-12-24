// HW-52 (HIL, High): peer snapshot copies were keyed by hostname only, and every router is "OpenWrt"
// by default, so two APs overwrote each other's copy on the Gateway and a reset AP could be offered
// another AP's snapshot. Keys are now `<name>-<mac>`; old name-only copies stay listed with a caution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultUbusClient, type UbusClient } from '../src/lib/ubus';
import {
  exchangeWithAdoptedAps,
  listPeerCopies,
  macFromTag,
  macTag,
  parsePeerKey,
  peerChoices,
  peerKey,
  routerMacTag,
  type PeerCopy
} from '../src/lib/snapshotCopies';

const VALID_PEER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/; // flux.snapshot validPeer

/** A fake router: answers this router's LAN MAC and the flux.snapshot calls; records put_peer. */
function router(mac: string, opts: { peers?: unknown[]; puts?: string[] } = {}): UbusClient {
  return {
    ...defaultUbusClient,
    call: (async (object: string, method: string, params: Record<string, unknown> = {}) => {
      if (object === 'network.interface.lan' && method === 'status') return { l3_device: 'br-lan' };
      if (object === 'network.device' && method === 'status') {
        if (params.name !== 'br-lan') throw new Error('NOT_FOUND');
        if (!mac) throw new Error('NOT_FOUND');
        return { macaddr: mac };
      }
      if (object !== 'flux.snapshot') return {};
      if (method === 'list') return { ok: true, snapshots: [{ id: '1797900000-0', ts: 1797900000 }] };
      if (method === 'get')
        return { ok: true, snapshot: { schema: 1, id: '1797900000-0', ts: 1797900000, files: {}, manifest: {} } };
      if (method === 'put_peer') {
        opts.puts?.push(String(params.from));
        return { ok: true };
      }
      if (method === 'list_peer') return { ok: true, peers: opts.peers ?? [] };
      return { ok: false, error: 'unknown_method' };
    }) as UbusClient['call']
  } as UbusClient;
}

test('HW-52: two routers with the same default name get different keys', () => {
  const a = peerKey('OpenWrt', '48:8C:78:8A:E4:79');
  const b = peerKey('OpenWrt', '48:8C:78:8A:E4:7A');
  assert.equal(a, 'OpenWrt-488c788ae479');
  assert.notEqual(a, b);
  assert.deepEqual(parsePeerKey(a), { name: 'OpenWrt', mac: '488c788ae479' });
  assert.equal(macFromTag('488c788ae479'), '48:8C:78:8A:E4:79');
});

test('HW-52: keys stay inside validPeer; a long name is shortened, never the MAC', () => {
  for (const name of ['x'.repeat(200), '  Living room AP  ', '../../etc', '…', '-lead', 'a.b_c-d', 'ends---']) {
    const k = peerKey(name, '02-aa-bb-cc-dd-01');
    assert.match(k, VALID_PEER, name);
    assert.ok(k.endsWith('-02aabbccdd01'), `${name} → ${k}`);
    assert.equal(parsePeerKey(k).mac, '02aabbccdd01', k);
  }
  assert.equal(peerKey('x'.repeat(200), '02aabbccdd01').length, 63);
  assert.equal(peerKey('…', '02aabbccdd01'), 'router-02aabbccdd01');
  // Not a router's own address: no MAC part (and so no new key from it, see the exchange test).
  for (const bad of ['', 'zz', '00:00:00:00:00:00', 'ff:ff:ff:ff:ff:ff', '01:00:5e:00:00:01', '48:8c:78:8a:e4'])
    assert.equal(macTag(bad), '', bad);
  // Without a MAC the old name-only form (used only to read copies stored before HW-52).
  assert.equal(peerKey('Living room AP'), 'Living-room-AP');
});

test('HW-52: the exchange keys both copies by name + MAC and never stores a name-only key', async () => {
  const gwPuts: string[] = [];
  const apPuts: string[] = [];
  const gw = router('02:AA:BB:CC:DD:01', { puts: gwPuts });
  const ap = router('48:8C:78:8A:E4:79', { puts: apPuts });
  const rows = await exchangeWithAdoptedAps(
    [
      { ip: '10.0.0.2', name: 'OpenWrt', kind: 'adopt', signedIn: true, mac: '48:8C:78:8A:E4:79' },
      { ip: '10.0.0.3', name: 'OpenWrt', kind: 'adopt', signedIn: true, mac: '48:8C:78:8A:E4:7A' },
      { ip: '10.0.0.4', name: 'OpenWrt', kind: 'adopt', signedIn: true, mac: '' }
    ],
    'OpenWrt',
    { client: gw, clientFor: () => ap }
  );
  assert.deepEqual(gwPuts, ['OpenWrt-488c788ae479', 'OpenWrt-488c788ae47a'], 'one copy per AP, no overwrite');
  assert.ok(apPuts.every((k) => k === 'OpenWrt-02aabbccdd01'));
  for (const k of [...gwPuts, ...apPuts]) assert.ok(parsePeerKey(k).mac, `no name-only key: ${k}`);
  const unknown = rows.find((r) => r.ip === '10.0.0.4');
  assert.equal(unknown?.ok, false);
  assert.equal(unknown?.received, false);
  assert.match(unknown?.error ?? '', /MAC address is not known yet/);

  // This router's own MAC unreadable: nothing is stored at all.
  const puts: string[] = [];
  await assert.rejects(
    exchangeWithAdoptedAps(
      [{ ip: '10.0.0.2', name: 'AP', kind: 'adopt', signedIn: true, mac: '48:8C:78:8A:E4:79' }],
      'GW',
      {
        client: router('', { puts }),
        clientFor: () => router('48:8C:78:8A:E4:79', { puts })
      }
    ),
    /MAC address/
  );
  assert.deepEqual(puts, []);
});

test('HW-52: copies stored under a plain name are still listed (and restorable by their key)', async () => {
  const peers = [
    { from: 'garage-ap', id: '1797800000-0', ts: 1797800000 },
    { from: 'OpenWrt-488c788ae479', id: '1797900000-0', ts: 1797900000 },
    { from: 'Main-Router-02aabbccdd01', id: '1797950000-0', ts: 1797950000 }
  ];
  const list = await listPeerCopies(router('', { peers }));
  assert.deepEqual(
    list.map((c) => [c.key, c.from, c.mac]),
    [
      ['Main-Router-02aabbccdd01', 'Main-Router', '02aabbccdd01'],
      ['OpenWrt-488c788ae479', 'OpenWrt', '488c788ae479'],
      ['garage-ap', 'garage-ap', '']
    ]
  );
  // Re-keying a stored key is a no-op, so get_peer/delete_peer reach the same file.
  for (const c of list) assert.equal(peerKey(c.key), c.key);
  // The display name stays the hostname; restore passes the stored key.
  const ui = readFileSync('src/components/firmware/SnapshotPeers.svelte', 'utf8');
  assert.match(ui, /getPeerCopy\(p\.key,/);
  assert.match(ui, /<b>\{p\.from\}<\/b>/);
});

test("HW-52: restore offers this router's own copy first and flags the rest", () => {
  const c = (key: string, ts: number): PeerCopy => {
    const { name, mac } = parsePeerKey(key);
    return { key, from: name, mac, id: `${ts}-0`, ts, label: '', model: '', release: '', received: 0, bytes: 0 };
  };
  const copies = [
    c('OpenWrt-488c788ae47a', 300),
    c('OpenWrt', 400),
    c('OpenWrt-488c788ae479', 100),
    c('OpenWrt-488c788ae479', 200)
  ];
  const own = peerChoices(copies, '488c788ae479');
  assert.deepEqual(
    own.map((x) => [x.key, x.ts, x.match]),
    [
      ['OpenWrt-488c788ae479', 200, 'own'],
      ['OpenWrt-488c788ae479', 100, 'own'],
      ['OpenWrt', 400, 'nameOnly'],
      ['OpenWrt-488c788ae47a', 300, 'other']
    ]
  );
  // Only name-only copies: all shown, each with the caution.
  assert.ok(peerChoices([c('OpenWrt', 1), c('garage-ap', 2)], '488c788ae479').every((x) => x.match === 'nameOnly'));
  // This router's MAC unknown: nothing is claimed as its own; every copy needs checking.
  assert.ok(peerChoices(copies, '').every((x) => x.match === 'nameOnly'));
  const ui = readFileSync('src/components/firmware/SnapshotPeers.svelte', 'utf8');
  assert.match(ui, /\{:else if p\.match === 'nameOnly'\}[\s\S]*firmware\.peerNameOnly/);
  assert.match(ui, /peerChoices\(copies, ownTag\)/);
});

test("HW-52: this router's MAC is read from its LAN device", async () => {
  assert.equal(await routerMacTag(router('48:8C:78:8A:E4:79')), '488c788ae479');
  assert.equal(await routerMacTag(router('')), '');
});
