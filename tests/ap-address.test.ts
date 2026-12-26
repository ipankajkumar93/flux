// S-41: a Monitored AP's own address changed from the Gateway. Flux checked the AP at its old address after
// the move, so Keep never worked and every such change rolled back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { apAddressProblem } from '../src/lib/apAddress';
import {
  getBeaconAuthState,
  getBeaconClient,
  isBeaconHttpAllowed,
  isBeaconTrusted,
  renameBeaconSession,
  resetAllBeaconSessions,
  setBeaconHttpAllowed,
  signInBeacon
} from '../src/lib/beaconSession';
import { defaultUbusClient } from '../src/lib/ubus';
import { keepChanges, revertChanges, setVerifiedConfirmTiming, startRollbackConfirm } from '../src/lib/confirm';

const OLD = '192.168.1.3';
const NEW = '192.168.1.30';
const TOKEN = 'b'.repeat(32);
type Rpc = { id: number; params: [string, string, string, Record<string, unknown>?] };

/** A Gateway whose relay reaches one AP, which answers only at the address it has right now. */
function gatewayWithAp() {
  const ap = { at: OLD, log: [] as string[] };
  const answer = (ip: string, rpc: Rpc) => {
    const [sid, object, method] = rpc.params;
    ap.log.push(`${object}.${method}@${ip}`);
    let data: unknown = {};
    if (method === 'login') data = { ubus_rpc_session: TOKEN, acls: { 'access-group': { unauthenticated: ['read'] } } };
    else if (sid !== TOKEN) return { jsonrpc: '2.0', id: rpc.id, error: { code: -32002, message: 'Access denied' } };
    if (method === 'apply') ap.at = NEW;
    if (method === 'rollback') ap.at = OLD;
    return { jsonrpc: '2.0', id: rpc.id, result: [0, data] };
  };
  const router = createMockRouter({
    handlers: {
      'flux.ap.call': (p) => {
        const ip = String(p.ip);
        if (ip !== ap.at) return { ok: false, error: 'Beacon unreachable' };
        const body = p.body as Rpc | Rpc[];
        return {
          ok: true,
          scheme: 'https',
          response: Array.isArray(body) ? body.map((b) => answer(ip, b)) : answer(ip, body)
        };
      }
    }
  });
  return { ap, router };
}

async function moved(end: 'keep' | 'revert') {
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 1, requiredOk: 2 });
  const { ap, router } = gatewayWithAp();
  resetAllBeaconSessions();
  try {
    await signInBeacon(OLD, 'root', 'pw');
    setBeaconHttpAllowed(OLD, true);
    const c = getBeaconClient(OLD);
    await c.uciSet('network', 'lan', { ipaddr: NEW });
    await c.uciApplyRollback(90, true);
    c.followTo!(NEW);
    let kept = false;
    startRollbackConfirm('LAN IP update', {
      client: c,
      onKeep: () => {
        kept = true;
        renameBeaconSession(OLD, NEW);
      }
    });
    await (end === 'keep' ? keepChanges() : revertChanges());
    return {
      kept,
      log: ap.log,
      target: c.targetIp,
      old: {
        auth: getBeaconAuthState(OLD).authenticated,
        trusted: isBeaconTrusted(OLD),
        http: isBeaconHttpAllowed(OLD)
      },
      now: {
        auth: getBeaconAuthState(NEW).authenticated,
        trusted: isBeaconTrusted(NEW),
        http: isBeaconHttpAllowed(NEW)
      },
      nextToken: getBeaconClient(end === 'keep' ? NEW : OLD).getSession()
    };
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
}

test('Keep checks and confirms at the new address with the same session; the old address keeps nothing', async () => {
  const r = await moved('keep');
  assert.equal(r.kept, true);
  assert.ok(r.log.includes(`uci.confirm@${NEW}`), r.log.join(' '));
  assert.deepEqual(r.now, { auth: true, trusted: true, http: true });
  assert.deepEqual(r.old, { auth: false, trusted: false, http: false }, 'another device may get that address');
  assert.equal(r.nextToken, TOKEN);
});

test('Revert is sent to the new address, then Flux talks to the old one again', async () => {
  const r = await moved('revert');
  assert.equal(r.kept, false);
  assert.ok(r.log.includes(`uci.rollback@${NEW}`));
  assert.ok(r.log.includes(`uci.revert@${OLD}`), 'restored staging is cleared where the AP is now');
  assert.equal(r.target, OLD);
  assert.deepEqual(r.old, { auth: true, trusted: true, http: true });
  assert.deepEqual(r.now, { auth: false, trusted: false, http: false });
});

test('an address that could never be kept is refused before anything is written', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'lan', up: true, 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] },
          { interface: 'guest', up: true, 'ipv4-address': [{ address: '192.168.3.1', mask: 24 }] }
        ]
      }),
      // The AP client below is the same mock router: this is what the AP says about itself.
      'network.device.status': () => ({ 'br-lan': { macaddr: 'aa:bb:cc:00:00:02', up: true }, lo: { up: true } })
    }
  });
  const ap = defaultUbusClient;
  const deps = {
    getClients: async () =>
      [
        { ip: '192.168.1.40', mac: 'AA:BB:CC:00:00:01', name: 'Printer' },
        // HIL M2-IP: right after a move the Gateway still knows the AP itself at its old address.
        { ip: '192.168.1.41', mac: 'AA:BB:CC:00:00:02', name: 'Adopted-AP' }
      ] as never
  };
  const why = (ip: string) => apAddressProblem(OLD, ip, ap, undefined, deps);
  try {
    assert.equal(await why(NEW), '');
    assert.match(await why('192.168.1.300'), /valid IPv4/);
    assert.match(await why('192.168.1.1'), /address of the Gateway/);
    assert.match(await why('192.168.1.40'), /already used by Printer/);
    assert.equal(await why('192.168.1.41'), '', 'its own old address: it can move back');
    assert.match(await why('10.0.0.3'), /192\.168\.1\.1\/24/);
    assert.match(await why('192.168.3.3'), /network of the Gateway/, 'another network of the Gateway');
  } finally {
    router.restore();
  }
});

test('the AP page checks first, follows only a router it manages at that address, and moves on after Keep', () => {
  const tab = readFileSync('src/components/apDetail/ApNetworkTab.svelte', 'utf8');
  assert.match(tab, /const moves = next !== savedIp && savedIp === from;/);
  assert.ok(tab.indexOf('apAddressProblem(from, next, c)') < tab.indexOf('await saveLan('));
  assert.match(tab, /if \(moves\) c\.followTo\?\.\(next\);/);
  assert.match(tab, /renameBeaconSession\(from, next\);\s*onMoved\(next\);/);
});

test('the Gateway keeps every address umdns lists for a router and shows the one that answers', () => {
  // Behaviour is checked with real ucode in scripts/test/adopt-checks.sh (both orders of the two addresses).
  const mesh = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
  assert.equal(mesh.match(/umdns browse/g)?.length, 1, 'one reader');
  assert.doesNotMatch(mesh.slice(mesh.indexOf('_ready_candidates()')), /info\.ipv4 \|\| ""\);\s*if \(!ip \|\|/, 'no reader takes only the last address');
  const pick = mesh.indexOf('let currentIp = ');
  assert.ok(mesh.lastIndexOf('let peersCache = {};', pick) > mesh.lastIndexOf('IDENT_RAW="$IDENT_JSON"', pick), 'after the cache it cleans');
  assert.match(mesh.slice(pick), /let ip = currentIp\(info\);/);
});
