// What flow offloading takes away from other features (FW-06), and what the router really made of the switch (FW-05).
// Offloaded traffic goes straight from port to port: it never reaches the forward chain, where Flux counts device limits.
import type { FwDefaults } from './firewall';
import { tr } from './i18n';
import {
  MonitorCapabilities,
  ServiceList,
  callChecked,
  getUciConfig,
  noUciIfMissing,
  type UciSection
} from './schemas';
import { defaultUbusClient, type UbusClient } from './ubus';

export interface OffloadFacts {
  sqm: boolean;
  limits: boolean;
  /** nlbwmon runs: it adds up what the connection table says. */
  usage: boolean;
  vpn: boolean;
  /** What the firewall loaded; null when the router did not say. */
  live: 'hardware' | 'software' | 'off' | null;
}

const on = (s: UciSection, option: string) => s[option] !== '0';
const VPN_DEVICE = /^(wg|tun|tap|tailscale)/;

/** Never fails: a question without an answer counts as "not there", the switches stay usable. */
export async function loadOffloadFacts(client: UbusClient = defaultUbusClient): Promise<OffloadFacts> {
  const config = (name: string) =>
    getUciConfig(name, client)
      .catch(noUciIfMissing)
      .then((c) => Object.values(c))
      .catch((): UciSection[] => []);
  const [sqm, flux, network, services, monitor] = await Promise.all([
    config('sqm'),
    config('flux'),
    config('network'),
    callChecked(ServiceList, 'service', 'list', { name: 'nlbwmon' }, { retries: 0 }, client).catch(() => null),
    callChecked(MonitorCapabilities, 'flux.monitor', 'capabilities', {}, { retries: 0 }, client).catch(() => null)
  ]);
  return {
    sqm: sqm.some((s) => s['.type'] === 'queue' && s.enabled === '1'),
    limits: flux.some((s) => s['.type'] === 'bw_limit' && on(s, 'enabled')),
    usage: Object.values(services?.nlbwmon?.instances ?? {}).some(
      (i) => (i as { running?: unknown } | null)?.running === true
    ),
    vpn: network.some(
      (s) =>
        s['.type'] === 'interface' &&
        s.disabled !== '1' &&
        (s.proto === 'wireguard' || VPN_DEVICE.test(String(s.device ?? '')))
    ),
    live: monitor?.offload ?? null
  };
}

/** One sentence for each feature that the chosen switches take something from. */
export function offloadConflicts(d: Pick<FwDefaults, 'flowOffload' | 'hwOffload'>, f: OffloadFacts | null): string[] {
  if (!d.flowOffload || !f) return [];
  return [
    f.sqm && tr('offload.sqm', 'SQM is on: offloaded traffic can pass it by, so delays under load may come back.'),
    f.limits && tr('offload.limits', 'Device speed limits are on: they do not slow down offloaded traffic.'),
    d.hwOffload &&
      f.usage &&
      tr('offload.usage', 'Usage History is on: it can miss traffic that the hardware forwards.'),
    d.hwOffload &&
      f.vpn &&
      tr(
        'offload.vpn',
        'A VPN is set up: its traffic cannot use the hardware, and the router may offload in software only.'
      )
  ].filter((t): t is string => Boolean(t));
}

/** The saved switch asks for hardware, but the firewall loaded software offloading (a chip or a connection without it). */
export const hardwareNotUsed = (
  saved: Pick<FwDefaults, 'flowOffload' | 'hwOffload'>,
  f: OffloadFacts | null
): boolean => saved.flowOffload && saved.hwOffload && f?.live === 'software';
