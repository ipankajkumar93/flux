// Connection check (TO_DO item 11): one button that tests the internet path in order (cable/link →
// provider address → internet → name lookup), stops at the first failure and says what to do.
// Read-only. It runs only when the user presses the button: the ping and lookup leave the router.
// The NAT notice is worked out from the WAN address alone, so no third-party IP service is asked.
import { defaultUbusClient, type UbusClient } from './ubus';
import { DeviceStatus, callChecked } from './schemas';
import { execFile } from './exec';
import { getWan, isCgnatIp, isPrivateIp, type WanStatus } from './net';
import { DIAG_TARGETS, TIMEOUT_MS } from './defaults';
import { tr } from './i18n';

export type StepId = 'link' | 'address' | 'internet' | 'dns';
/** `unknown`: the router could not answer this step (tool missing, access denied); the check goes on. */
export type StepState = 'pass' | 'fail' | 'unknown' | 'skipped';

export interface StepResult {
  id: StepId;
  state: StepState;
  title: string;
  /** What to do next; set on `fail` and `unknown`. */
  advice?: string;
  /** Short technical detail (device name, address, command output tail). */
  detail?: string;
}

export interface NatNotice {
  kind: 'cgnat' | 'double-nat';
  wanIp: string;
  text: string;
}

export interface ConnectionReport {
  steps: StepResult[];
  /** First step that failed, or null when every step passed or could not be checked. */
  failedAt: StepId | null;
  nat: NatNotice | null;
}

/** Router reads the check needs; injectable for tests. */
export interface ConnectionProbes {
  wan(): Promise<WanStatus>;
  /** true/false = link state, null = the device reported no carrier field. Throws when unreadable. */
  carrier(device: string): Promise<boolean | null>;
  /** true when any target answered. Throws when ping could not be started. */
  ping(targets: readonly string[]): Promise<boolean>;
  /** true when the name resolved through the router's own resolver. Throws when nslookup could not start. */
  lookup(host: string): Promise<boolean>;
  /** true when a DNS server on the internet answered now, not the memory of the router. Throws like `lookup`. */
  answersNow(): Promise<boolean>;
}

export const STEP_ORDER: readonly StepId[] = ['link', 'address', 'internet', 'dns'];

// Must match the forms the router helper accepts (openwrt/files/usr/libexec/flux/run, see runHelper.ts).
const PING_CMD = '/bin/ping';
const PING_ARGS = ['-c', '3', '-w', '5'] as const;
const NSLOOKUP_CMD = '/usr/bin/nslookup';

export function routerProbes(client: UbusClient = defaultUbusClient): ConnectionProbes {
  const run = { timeoutMs: TIMEOUT_MS.diagnostics, retries: 0 };
  return {
    wan: () => getWan(client),
    async carrier(device) {
      const st = await callChecked(
        DeviceStatus,
        'network.device',
        'status',
        { name: device },
        { timeoutMs: TIMEOUT_MS.deviceStatus, retries: 0 },
        client
      );
      return typeof st.carrier === 'boolean' ? st.carrier : null;
    },
    async ping(targets) {
      for (const ip of targets) {
        if ((await execFile(PING_CMD, [...PING_ARGS, ip], run, client)).ok) return true;
      }
      return false;
    },
    async lookup(host) {
      return (await execFile(NSLOOKUP_CMD, [host], run, client)).ok;
    },
    async answersNow() {
      // Nobody asked for this name before, so it is in no memory: "does not exist" is an answer too.
      const name = `flux-${Date.now().toString(36)}.${DIAG_TARGETS.host}`;
      const r = await execFile(NSLOOKUP_CMD, [name], run, client);
      return r.ok || /NXDOMAIN/i.test(r.stdout + r.stderr);
    }
  };
}

const isAccessPoint = (w: WanStatus) => w.iface === 'lan';

function linkAdvice(w: WanStatus): string {
  return isAccessPoint(w)
    ? tr(
        'conncheck.linkAdviceAp',
        'Check the cable from this access point to the main router, and that the main router is on.'
      )
    : tr(
        'conncheck.linkAdvice',
        "Check the cable between the router's internet (WAN) port and your modem or wall socket, and that the modem is on and its lights look normal."
      );
}

function addressAdvice(w: WanStatus): string {
  if (isAccessPoint(w))
    return tr(
      'conncheck.addrAdviceAp',
      'The main router did not give this access point an address. Check that the main router is running and hands out addresses (DHCP).'
    );
  if (w.proto === 'pppoe')
    return tr(
      'conncheck.addrAdvicePppoe',
      'Your provider did not accept the connection. Check the PPPoE user name and password from your provider on the Internet (WAN) page.'
    );
  if (w.proto === 'static')
    return tr(
      'conncheck.addrAdviceStatic',
      'The fixed address settings are incomplete. Check the address, gateway and DNS from your provider on the Internet (WAN) page.'
    );
  if (w.proto === 'dhcp')
    return tr(
      'conncheck.addrAdviceDhcp',
      'Your modem or provider did not hand out an address. Restart the modem, wait two minutes, then check again.'
    );
  return tr(
    'conncheck.addrAdviceOther',
    'The connection did not come up. Check the settings on the Internet (WAN) page.'
  );
}

export function natNotice(w: WanStatus): NatNotice | null {
  if (isAccessPoint(w) || !w.ipv4 || !isPrivateIp(w.ipv4)) return null;
  if (isCgnatIp(w.ipv4)) {
    return {
      kind: 'cgnat',
      wanIp: w.ipv4,
      text: tr(
        'conncheck.natCgnat',
        'Your provider shares one public address between many customers (carrier-grade NAT). Port forwarding and a VPN server on this router cannot be reached from the internet unless your provider gives you a public address.'
      )
    };
  }
  return {
    kind: 'double-nat',
    wanIp: w.ipv4,
    text: tr(
      'conncheck.natDouble',
      'Another router or modem sits in front of this one (its address {ip} is private). For port forwarding or a VPN server, forward the ports on that device too, or switch it to bridge or IP-passthrough mode.',
      { ip: w.ipv4 }
    )
  };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Runs the steps in order. Never throws: an unreadable step is reported, not raised. */
export async function runConnectionCheck(probes: ConnectionProbes = routerProbes()): Promise<ConnectionReport> {
  const steps: StepResult[] = [];
  const done = (failedAt: StepId | null, nat: NatNotice | null): ConnectionReport => {
    for (const id of STEP_ORDER.slice(steps.length))
      steps.push({ id, state: 'skipped', title: tr('conncheck.skipped', 'Not checked: an earlier step failed.') });
    return { steps, failedAt, nat };
  };

  let wan: WanStatus;
  try {
    wan = await probes.wan();
  } catch (e) {
    steps.push({
      id: 'link',
      state: 'fail',
      title: tr('conncheck.wanUnreadable', 'Could not read the connection status from the router.'),
      advice: tr(
        'conncheck.wanUnreadableAdvice',
        'Reload the page and try again. If it keeps failing, restart the router.'
      ),
      detail: errText(e)
    });
    return done('link', null);
  }

  // 1. Link (cable or radio carrier). Unknown when the device cannot be read; the address step still decides.
  const dev = wan.linkDevice || wan.device;
  if (!dev) {
    steps.push({
      id: 'link',
      state: 'fail',
      title: tr('conncheck.noUplink', 'This router has no internet connection set up.'),
      advice: tr('conncheck.noUplinkAdvice', 'Set up the internet connection on the Internet (WAN) page.')
    });
    return done('link', null);
  }
  try {
    const carrier = await probes.carrier(dev);
    if (carrier === false) {
      steps.push({
        id: 'link',
        state: 'fail',
        title: tr('conncheck.linkDown', 'No cable link on the internet port.'),
        advice: linkAdvice(wan),
        detail: dev
      });
      return done('link', null);
    }
    steps.push(
      carrier
        ? { id: 'link', state: 'pass', title: tr('conncheck.linkUp', 'Cable link is up.'), detail: dev }
        : {
            id: 'link',
            state: 'unknown',
            title: tr('conncheck.linkUnknown', 'The port did not report its link state.'),
            advice: tr('conncheck.linkUnknownAdvice', 'Continuing with the other checks.'),
            detail: dev
          }
    );
  } catch (e) {
    steps.push({
      id: 'link',
      state: 'unknown',
      title: tr('conncheck.linkUnreadable', "Could not read the port's link state."),
      advice: tr('conncheck.linkUnknownAdvice', 'Continuing with the other checks.'),
      detail: `${dev}: ${errText(e)}`
    });
  }

  // 2. Address from the provider (or from the main router on an access point).
  const nat = natNotice(wan);
  if (!wan.up || !wan.ipv4) {
    steps.push({
      id: 'address',
      state: 'fail',
      title: wan.up
        ? tr('conncheck.addrNone', 'The connection is up but has no address yet.')
        : tr('conncheck.addrDown', 'The internet connection is not up.'),
      advice: addressAdvice(wan),
      detail: wan.proto
    });
    return done('address', nat);
  }
  if (!wan.gateway) {
    steps.push({
      id: 'address',
      state: 'fail',
      title: tr('conncheck.addrNoGateway', 'The connection has an address but no route to the internet.'),
      advice: addressAdvice(wan),
      detail: wan.ipv4
    });
    return done('address', nat);
  }
  steps.push({
    id: 'address',
    state: 'pass',
    title: tr('conncheck.addrOk', 'Got address {ip}.', { ip: wan.ipv4 }),
    detail: tr('conncheck.viaGateway', 'via {gw}', { gw: wan.gateway })
  });

  // 3. Internet reachability by IP (no name lookup involved).
  try {
    if (!(await probes.ping(DIAG_TARGETS.ip))) {
      steps.push({
        id: 'internet',
        state: 'fail',
        title: tr('conncheck.netFail', 'The internet does not answer.'),
        advice: isAccessPoint(wan)
          ? tr(
              'conncheck.netFailAdviceAp',
              'The main router has no internet either, or blocks this access point. Run this check on the main router.'
            )
          : tr(
              'conncheck.netFailAdvice',
              'The provider connection is up but no traffic gets through. Restart the modem; if it continues, contact your provider.'
            ),
        detail: DIAG_TARGETS.ip.join(', ')
      });
      return done('internet', nat);
    }
    steps.push({
      id: 'internet',
      state: 'pass',
      title: tr('conncheck.netOk', 'The internet answers.'),
      detail: DIAG_TARGETS.ip.join(', ')
    });
  } catch (e) {
    steps.push({
      id: 'internet',
      state: 'unknown',
      title: tr('conncheck.netUnknown', 'Could not run the reachability test (ping).'),
      advice: tr('conncheck.toolAdvice', 'Reinstall or update the Flux package so the router allows this test.'),
      detail: errText(e)
    });
  }

  // 4. Name lookup through the router's own resolver (what every device on the network uses).
  try {
    if (!(await probes.lookup(DIAG_TARGETS.host))) {
      steps.push({
        id: 'dns',
        state: 'fail',
        title: tr('conncheck.dnsFail', 'Names do not resolve (DNS).'),
        advice: wan.dns.length
          ? tr(
              'conncheck.dnsFailAdvice',
              'The internet works but name lookup does not. Try other DNS servers on the Internet (WAN) page, or check DNS filtering (ad blocking, DNS over HTTPS).'
            )
          : tr(
              'conncheck.dnsFailNoServers',
              'The connection has no DNS servers. Set DNS servers on the Internet (WAN) page.'
            ),
        detail: DIAG_TARGETS.host
      });
      return done('dns', nat);
    }
    steps.push({ id: 'dns', state: 'pass', title: tr('conncheck.dnsOk', 'Names resolve.'), detail: DIAG_TARGETS.host });
  } catch (e) {
    steps.push({
      id: 'dns',
      state: 'unknown',
      title: tr('conncheck.dnsUnknown', 'Could not run the name lookup test.'),
      advice: tr('conncheck.toolAdvice', 'Reinstall or update the Flux package so the router allows this test.'),
      detail: errText(e)
    });
  }
  return done(null, nat);
}

/** Short name of a step, shown as the stepper heading. */
export function stepName(id: StepId): string {
  switch (id) {
    case 'link':
      return tr('conncheck.nameLink', 'Cable link');
    case 'address':
      return tr('conncheck.nameAddress', 'Provider address');
    case 'internet':
      return tr('conncheck.nameInternet', 'Internet');
    case 'dns':
      return tr('conncheck.nameDns', 'Name lookup');
  }
}

/** Headline for the whole run. */
export function reportVerdict(r: ConnectionReport): 'ok' | 'fail' | 'partial' {
  if (r.failedAt) return 'fail';
  return r.steps.every((s) => s.state === 'pass') ? 'ok' : 'partial';
}
