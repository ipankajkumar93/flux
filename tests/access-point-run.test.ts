// Access Point mode switches split out in U-R5o. Lockout path: checks before any write, rollback confirm
// with the new address, DHCP/firewall turned off only after keep, failures shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ApState } from '../src/lib/apMode';
import type { ScanResult } from '../src/lib/repeater';
import {
  apFormFromState,
  apLuciRows,
  apNewIp,
  cardForMode,
  signalBars,
  suggestApIp,
  validateStaticLan,
  wiredSnapshot,
  type ApLanForm
} from '../src/lib/accessPointView';
import {
  AP_ROLLBACK_SEC,
  REPEATER_ROLLBACK_SEC,
  submitRouter,
  submitWired,
  submitWireless,
  type AccessPointDeps
} from '../src/lib/accessPointRun';

const st = (over: Partial<ApState> = {}): ApState =>
  ({
    currentMode: 'router',
    lanProto: 'static',
    lanIp: '192.168.1.1',
    lanNetmask: '255.255.255.0',
    lanGateway: '',
    lanDns: '',
    wanDevice: 'wan',
    wanDisabled: false,
    canBridgeWanPort: true,
    wanInLanBridge: false,
    bridgeSection: 'br_lan',
    bridgePorts: [],
    lanDhcpOff: false,
    firewallEnabled: true,
    odhcpdEnabled: true,
    staUplink: null,
    radios: [],
    ...over
  }) as ApState;
const form = (over: Partial<ApLanForm> = {}): ApLanForm => ({ ...apFormFromState(st()), ...over });
const net = { ssid: 'Home', bssid: 'aa', locked: true } as unknown as ScanResult;

function fake(over: Partial<Record<keyof AccessPointDeps, unknown>> = {}) {
  const calls: string[] = [];
  const toasts: string[] = [];
  let confirm: { label: string; opts: Record<string, unknown> } | null = null;
  const deps = {
    applyWiredAp: async () => void calls.push('wired'),
    applyWirelessWds: async () => void calls.push('wds'),
    applyWirelessRepeater: async () => {
      calls.push('repeater');
      return [];
    },
    gatewayAnswers: async () => true,
    applyRouterMode: async () => {
      calls.push('router');
      return {
        warnings: ['odhcpd did not start'],
        prior: [
          { name: 'firewall', enabled: false, active: false },
          { name: 'odhcpd', enabled: false, active: false },
          { name: 'dnsmasq', enabled: true, active: true }
        ]
      };
    },
    finalizeRouterServices: async (names: string[]) => {
      calls.push(`enable:${names.join(',')}`);
      return [];
    },
    revertRouterServices: async () => {
      calls.push('revert-svc');
      return [];
    },
    finalizeApServices: async (off: boolean) => {
      calls.push(`finalize:${off}`);
      return off ? ['firewall still running'] : [];
    },
    startRollbackConfirm: (label: string, opts: Record<string, unknown>) => {
      calls.push('confirm');
      confirm = { label, opts };
    },
    toast: (m: string, k?: string) => void toasts.push(`${k}:${m}`),
    ...over
  };
  return { deps: deps as unknown as AccessPointDeps, calls, toasts, confirm: () => confirm! };
}

test('wired AP: DHCP address refused and bad input refused before any router write', async () => {
  const f = fake();
  let reloads = 0;
  const reload = async () => void reloads++;
  await submitWired(st(), form({ lanProto: 'dhcp' }), reload, f.deps);
  await submitWired(st(), form({ lanIp: '300.1.1.1' }), reload, f.deps);
  await submitWired(st(), form({ lanDns: '1.1.1.1, nope' }), reload, f.deps);
  assert.deepEqual(f.calls, []);
  assert.equal(f.toasts.length, 3);
  assert.match(f.toasts[0]!, /^error:.*fixed IP/i);
  assert.equal(f.toasts[2], 'error:"nope" is not a valid DNS IP.');
  assert.equal(reloads, 0);
});

test('wired AP: 90 s rollback to the new address; services off only after keep, failures shown', async () => {
  const f = fake();
  let reloads = 0;
  await submitWired(st(), form(), async () => void reloads++, f.deps);
  assert.deepEqual(f.calls, ['wired', 'confirm']);
  const c = f.confirm();
  assert.equal(c.label, 'Wired Access Point mode');
  assert.equal(c.opts.timeout, AP_ROLLBACK_SEC);
  assert.equal(AP_ROLLBACK_SEC, 90);
  assert.equal(c.opts.newIp, '192.168.1.2');
  assert.deepEqual(c.opts.confirmQuery, { ap_svc: 'off' });
  (c.opts.onKeep as () => void)();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(f.calls.slice(2), ['finalize:true']);
  assert.deepEqual(f.toasts, ['error:firewall still running']);
  assert.equal(reloads, 1);
  (c.opts.onRevert as () => void)();
  assert.equal(reloads, 2);
});

test('wired AP keeping services and the same address: no hand-off, no ap_svc', async () => {
  const f = fake();
  await submitWired(st(), form({ lanIp: '192.168.1.1', disableServices: false }), async () => {}, f.deps);
  assert.equal(f.confirm().opts.newIp, undefined);
  assert.equal(f.confirm().opts.confirmQuery, undefined);
});

test('apply failure: error shown, no rollback confirm started', async () => {
  const f = fake({
    applyWiredAp: async () => {
      throw new Error('uci apply failed');
    }
  });
  await submitWired(st(), form(), async () => {}, f.deps);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.toasts, ['error:uci apply failed']);
});

test('wireless: WDS validates then uses the bridged confirm; repeater uses 60 s and keeps the address', async () => {
  const w = fake();
  await submitWireless(st(), net, 'k', 'wds', form({ lanNetmask: 'bad' }), async () => {}, w.deps);
  assert.deepEqual(w.calls, []);
  await submitWireless(st(), net, 'k', 'wds', form(), async () => {}, w.deps);
  assert.deepEqual(w.calls, ['wds', 'confirm']);
  assert.equal(w.confirm().label, 'Wireless WDS Bridge to Home');
  assert.equal(w.confirm().opts.timeout, 90);
  const r = fake();
  await submitWireless(st(), net, 'k', 'repeater', form({ lanIp: 'ignored' }), async () => {}, r.deps);
  assert.deepEqual(r.calls, ['repeater', 'confirm']);
  assert.equal(r.confirm().opts.timeout, REPEATER_ROLLBACK_SEC);
  assert.equal(r.confirm().opts.newIp, undefined);
});

test('back to Gateway: address checked first, warnings shown, hand-off to the restored address', async () => {
  const f = fake();
  await submitRouter(st(), '192.168.1.300', '255.255.255.0', async () => {}, f.deps);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.toasts, ['error:Enter a valid router address and subnet mask.']);
  await submitRouter(st({ lanIp: '192.168.1.2' }), '192.168.1.1', '255.255.255.0', async () => {}, f.deps);
  assert.deepEqual(f.calls, ['router', 'confirm']);
  assert.equal(f.toasts.at(-1), 'error:odhcpd did not start');
  assert.equal(f.confirm().opts.newIp, '192.168.1.1');
  assert.equal(f.confirm().opts.timeout, 90);
  // HW-54: the new page (only it can Keep) gets the services to enable at boot.
  assert.deepEqual(f.confirm().opts.confirmQuery, { gw_svc: 'firewall,odhcpd' });
});

test('form helpers', () => {
  assert.equal(suggestApIp('10.0.0.1'), '10.0.0.2');
  assert.equal(suggestApIp('10.0.0.2'), '10.0.0.3');
  assert.equal(cardForMode('wired_ap'), 'wired');
  assert.equal(cardForMode('wireless_repeater'), 'wireless');
  const fromAp = apFormFromState(
    st({ currentMode: 'wired_ap', lanIp: '10.0.0.5', lanGateway: '10.0.0.1', wanInLanBridge: false })
  );
  assert.equal(fromAp.lanIp, '10.0.0.5');
  assert.equal(fromAp.lanDns, '10.0.0.1');
  assert.equal(fromAp.includeWanPort, false);
  assert.equal(fromAp.disableServices, false);
  const fromGw = apFormFromState(st());
  assert.equal(fromGw.lanGateway, '192.168.1.1');
  assert.equal(fromGw.includeWanPort, true);
  assert.equal(fromGw.disableServices, true);
  assert.equal(validateStaticLan(form({ lanProto: 'dhcp', lanIp: 'x' })), '');
  assert.equal(apNewIp('dhcp', '1.2.3.4', '1.1.1.1'), undefined);
  assert.equal(apNewIp('static', ' 1.2.3.4 ', '1.1.1.1'), '1.2.3.4');
  assert.notEqual(wiredSnapshot(form()), wiredSnapshot(form({ includeWanPort: false })));
  assert.deepEqual(signalBars(2), [true, true, false, false]);
  assert.match(apLuciRows('wireless', 'repeater')[0]!.what, /repeater/);
});

test('WDS bridge: an automatic address is refused; the Keep window says what to check first', async () => {
  const none = async () => {};
  const up: string[] = [];
  const f = fake({ gatewayAnswers: async (gw: string) => up.push(gw) > 1 });
  await submitWireless(st(), net, 'pw', 'wds', form({ lanProto: 'dhcp' }), none, f.deps);
  assert.deepEqual(f.calls, []);

  // A new address: the page cannot look there, the user does.
  await submitWireless(st(), net, 'pw', 'wds', form(), none, f.deps);
  assert.match(String(f.confirm().opts.warnings), /check that the internet works/);
  assert.deepEqual(up, []);

  // The same address: the main router is asked over the link.
  const same = form({ lanIp: '192.168.1.1', lanGateway: '192.168.1.9' });
  await submitWireless(st(), net, 'pw', 'wds', same, none, f.deps);
  assert.match(String(f.confirm().opts.warnings), /192\.168\.1\.9.*does not answer/);
  await submitWireless(st(), net, 'pw', 'wds', same, none, f.deps);
  assert.equal(f.confirm().opts.warnings, undefined);
  assert.deepEqual(up, ['192.168.1.9', '192.168.1.9']);
});

test('repeater: what the join found out is shown before Keep', async () => {
  const f = fake({ applyWirelessRepeater: async () => ['no address yet'] });
  await submitWireless(st(), net, 'pw', 'repeater', form(), async () => {}, f.deps);
  assert.deepEqual(f.confirm().opts.warnings, ['no address yet']);
});
