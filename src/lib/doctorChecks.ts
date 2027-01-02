// Network Doctor: the checks themselves. Their own file, loaded when they run (doctor.ts is in the main bundle).
import { routerProbes } from './connectionCheck';
import { DIAG_TARGETS } from './defaults';
import type { CheckOptions, Finding } from './doctor';
import { tr } from './i18n';
import {
  getWan,
  getSysInfo,
  getPublicIp,
  cachedPublicIp,
  isPrivateIp,
  isCgnatIp,
  getClients,
  getLog,
  wifiDiag,
  wifiAbsent
} from './net';

// Thresholds kept conservative and visible. memUsedPct is Linux "used incl.
// cache" via net.ts (total-available), so only flag when genuinely high.
const MEM_WARN = 90;

/**
 * HW-80: a connection with an address looks healthy although no name resolves. Asks the router's own resolver, the
 * one every device uses; that goes to the user's DNS servers and to nobody else, so background runs may do it too.
 * Null when names resolve, or when the router could not run the test (read-only account, tool missing).
 */
async function lookupProblem(accessPoint: boolean): Promise<Finding | null> {
  const probes = routerProbes();
  try {
    const [named, reached] = await Promise.all([probes.lookup(DIAG_TARGETS.host), probes.ping(DIAG_TARGETS.ip)]);
    // The router remembers names for a while, also without internet (HW-137). Some lines do not let a ping through.
    if (named && (reached || (await probes.answersNow()))) return null;
    // No answer from any address either: the line is the fault, not DNS.
    if (!reached)
      return {
        id: 'wan',
        title: tr('conncheck.netFail', 'The internet does not answer.'),
        severity: 'crit',
        detail: accessPoint
          ? tr(
              'conncheck.netFailAdviceAp',
              'The main router has no internet either, or blocks this access point. Run this check on the main router.'
            )
          : tr(
              'conncheck.netFailAdvice',
              'The provider connection is up but no traffic gets through. Restart the modem; if it continues, contact your provider.'
            ),
        screen: accessPoint ? 'local-network' : 'connection-vlan'
      };
  } catch {
    return null;
  }
  return {
    id: 'dns',
    title: tr('conncheck.dnsFail', 'Names do not resolve (DNS).'),
    severity: 'crit',
    detail: tr(
      'doctor.dnsFailDetail',
      'The internet answers, but websites do not open because their names cannot be looked up. Check the DNS servers under DNS & Local Names, and DNS filtering (ad blocking, DNS over HTTPS).'
    ),
    screen: accessPoint ? 'local-network' : 'local-network/dns-local-names'
  };
}

export async function runChecks(opts: CheckOptions = {}): Promise<Finding[]> {
  const allowLookup = opts.allowPublicIpLookup !== false;
  const out: Finding[] = [];

  // 1–3. WAN reachability, DNS, and CGNAT/double-NAT — all from one dump.
  try {
    const wan = await getWan();
    if (wan.iface === 'lan') {
      // Access point: no WAN of its own; internet arrives through the LAN from another router.
      out.push({
        id: 'wan',
        title:
          wan.up && wan.gateway
            ? `Internet comes through the LAN from ${wan.gateway} (access point).`
            : 'This router is an access point; its LAN has no internet route.',
        severity: wan.up && wan.gateway ? 'ok' : 'warn'
      });
    } else if (!wan.up) {
      out.push({ id: 'wan', title: 'Internet connection (WAN) is down.', severity: 'crit', screen: 'connection-vlan' });
    } else if (!wan.ipv4) {
      out.push({
        id: 'wan',
        title: 'WAN is up but has no IP address yet.',
        severity: 'crit',
        screen: 'connection-vlan'
      });
    } else {
      out.push({ id: 'wan', title: 'Internet connection is up.', severity: 'ok' });
      if (!wan.dns.length) {
        out.push({
          id: 'dns',
          title: 'No DNS servers on the WAN — names may not resolve.',
          severity: 'warn',
          screen: 'connection-vlan'
        });
      }
      // A private WAN address means another NAT in front of this router. 100.64/10 is the ISP's
      // carrier-grade NAT; an RFC 1918 address is another router/modem on your side (double NAT,
      // seen on hardware: 192.168.0.x was wrongly reported as CGNAT). The fixes differ.
      if (isPrivateIp(wan.ipv4)) {
        const pub = allowLookup ? await getPublicIp() : cachedPublicIp();
        const confirmed = pub && !isPrivateIp(pub);
        const likelyDoubleNat = !isCgnatIp(wan.ipv4) && Boolean(wan.gateway);
        if (confirmed || likelyDoubleNat) {
          out.push(
            isCgnatIp(wan.ipv4)
              ? {
                  id: 'cgnat',
                  title: 'Your ISP puts you behind carrier-grade NAT.',
                  severity: 'warn',
                  detail: `WAN address ${wan.ipv4} is in the ISP's shared range; the internet sees ${pub}. Port forwarding and inbound VPN will not work unless your ISP gives you a public IP.`
                }
              : {
                  id: 'double-nat',
                  title: 'This router is behind another router (double NAT).',
                  severity: 'warn',
                  detail: confirmed
                    ? `WAN address ${wan.ipv4} comes from ${wan.gateway || 'another router or modem'}; the internet sees ${pub}. For port forwarding or inbound VPN, forward the ports on that device too, or put it in bridge / IP-passthrough mode.`
                    : `WAN address ${wan.ipv4} comes from ${wan.gateway || 'another router or modem'}. For port forwarding or inbound VPN, forward the ports on that device too, or put it in bridge / IP-passthrough mode.`
                }
          );
        }
      }
    }
    if (wan.up && wan.ipv4) {
      const problem = await lookupProblem(wan.iface === 'lan');
      if (problem) {
        // It says the same thing better than the line it replaces ("connection is up", "no DNS servers").
        const at = out.findIndex((f) => f.id === problem.id);
        if (at >= 0) out[at] = problem;
        else out.splice(1, 0, problem);
      }
    }
  } catch {
    out.push({
      id: 'wan',
      title: 'Could not read the WAN status from the router.',
      severity: 'warn',
      screen: 'connection-vlan'
    });
  }

  // 4. Memory pressure.
  try {
    const sys = await getSysInfo();
    if (sys.memUsedPct >= MEM_WARN) {
      out.push({
        id: 'mem',
        title: `Memory is ${sys.memUsedPct}% used — services may restart under load.`,
        severity: 'warn'
      });
    } else {
      out.push({ id: 'mem', title: `Memory use is healthy (${sys.memUsedPct}%).`, severity: 'ok' });
    }
  } catch {
    out.push({ id: 'mem', title: 'Could not read system memory info.', severity: 'warn' });
  }

  // 5. Wireless subsystem answered. getClients() populates net.ts's wifiDiag
  //    live binding: '' means the radios answered, otherwise it holds the first
  //    problem (e.g. a hostapd error) that the rest of the UI only whispers.
  try {
    await getClients();
    if (wifiAbsent) {
      out.push({ id: 'wifi', title: 'This router has no Wi-Fi radios (wired only).', severity: 'ok' });
    } else if (wifiDiag) {
      out.push({
        id: 'wifi',
        title: 'The Wi-Fi subsystem did not report cleanly.',
        severity: 'warn',
        detail: wifiDiag,
        screen: 'main-wi-fi'
      });
    } else {
      out.push({ id: 'wifi', title: 'Wi-Fi radios are responding.', severity: 'ok' });
    }
  } catch {
    out.push({ id: 'wifi', title: 'Could not query the Wi-Fi subsystem.', severity: 'warn', screen: 'main-wi-fi' });
  }

  // 6. Error-level events in the recent system log (level <= 3 = err/crit/
  //    alert/emerg; getLog strips the syslog facility). Ignore routine BusyBox notices
  //    that log at error priority on every boot/password change.
  try {
    const log = await getLog(200);
    const errs = log.filter(
      (e) =>
        e.priority <= 3 &&
        !/\bcrond(?:\[\d+\])?:\s.*\bstarted\b/i.test(e.msg) &&
        // BusyBox crond logs EVERY job start at err level ("USER root pid N cmd ..."), incl.
        // Flux's own 5-minute WAN probe: that alone raised a false "critical" (seen on 25.12.6).
        !/\bcrond(?:\[\d+\])?:\s+USER\s+\S+\s+pid\s+\d+\s+cmd\b/.test(e.msg) &&
        // hostapd on every Wi-Fi reload (25.12.6): harmless cleanup of its control directory.
        !/\bhostapd:\s+rmdir\[ctrl_interface=[^\]]*\]:\s+Permission denied\b/.test(e.msg) &&
        !/\bpasswd:\s+password\b.*\bchanged\b/i.test(e.msg)
    );
    if (errs.length) {
      out.push({
        id: 'log',
        title: `${errs.length} error-level event${errs.length > 1 ? 's' : ''} in the recent system log.`,
        severity: errs.length >= 10 ? 'crit' : 'warn',
        detail: errs
          .slice(-5)
          .map((e) => e.msg)
          .join('\n'),
        screen: 'system-log'
      });
    } else {
      out.push({ id: 'log', title: 'No error-level events in the recent system log.', severity: 'ok' });
    }
  } catch {
    out.push({ id: 'log', title: 'Could not read the system log.', severity: 'warn', screen: 'system-log' });
  }

  return out;
}
