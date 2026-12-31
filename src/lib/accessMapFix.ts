// Access Map write side (U-TD9c): stores zone purposes on the router (`flux.zone_purpose`) with
// one-time browser import, and applies minimal rollback-protected fixes for supported mismatches.
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { applyWithVerifiedConfirm } from './confirm';
import { getUciConfig, noUciIfMissing, type UciSection } from './schemas';
import { carriesManagementPath, type ManagementPath } from './mgmtGuard';
import { loadInterfaces } from './lan';
import { PURPOSES, type Mismatch, type Purpose } from './accessMap';
import { loadPurposes, PURPOSE_STORAGE_KEY } from './accessMapView';

// Reads are strict: only a missing config (ubus code 4) counts as empty. A failed read never looks
// like "no rules yet" (that would add duplicates or re-import old browser purposes).

const ZONE_NAME = /^[A-Za-z0-9_-]{1,32}$/;
const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

export function zonePurposeSectionId(zone: string): string {
  return `zp_${zone.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`;
}

export async function loadZonePurposes(
  client: UbusClient = defaultUbusClient
): Promise<{ purposes: Record<string, Purpose>; fromBrowser: boolean }> {
  const fluxVals = await getUciConfig('flux', client).catch(noUciIfMissing);
  const out: Record<string, Purpose> = {};
  for (const s of Object.values(fluxVals)) {
    if (s?.['.type'] !== 'zone_purpose') continue;
    const zone = text(s.zone).trim();
    const purpose = text(s.purpose).trim();
    if (ZONE_NAME.test(zone) && (PURPOSES as readonly string[]).includes(purpose)) {
      out[zone] = purpose as Purpose;
    }
  }
  if (Object.keys(out).length > 0) return { purposes: out, fromBrowser: false };
  const browser = loadPurposes();
  return { purposes: browser, fromBrowser: Object.keys(browser).length > 0 };
}

export async function saveZonePurpose(
  zone: string,
  purpose: Purpose | undefined,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  if (!ZONE_NAME.test(zone)) throw new Error(tr('accessmap.badZone', 'Invalid firewall zone name.'));
  if (purpose && !(PURPOSES as readonly string[]).includes(purpose)) {
    throw new Error(tr('accessmap.badPurpose', 'Unknown network purpose.'));
  }
  const fluxVals = await getUciConfig('flux', client).catch(noUciIfMissing);
  const id = zonePurposeSectionId(zone);
  if (!purpose) {
    if (fluxVals[id]) {
      await client.uciDelete('flux', id);
      await client.uciApply();
    }
    return;
  }
  const values = { zone, purpose };
  if (fluxVals[id]) await client.uciSet('flux', id, values);
  else await client.uciAdd('flux', 'zone_purpose', id, values);
  await client.uciApply();
}

export async function importBrowserPurposes(
  purposes: Record<string, Purpose>,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const entries = Object.entries(purposes).filter(
    ([z, p]) => ZONE_NAME.test(z) && (PURPOSES as readonly string[]).includes(p)
  );
  if (!entries.length) return;
  const fluxVals = await getUciConfig('flux', client).catch(noUciIfMissing);
  for (const [zone, purpose] of entries) {
    const id = zonePurposeSectionId(zone);
    if (fluxVals[id]) await client.uciSet('flux', id, { zone, purpose });
    else await client.uciAdd('flux', 'zone_purpose', id, { zone, purpose });
  }
  await client.uciApply();
  try {
    globalThis.localStorage?.removeItem(PURPOSE_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export interface FixPlan {
  label: string;
  detail: string;
  /** The exact changes, one line each, shown before the user confirms. */
  steps: string[];
  configs: string[];
  kind: 'block-zone' | 'restrict-router' | 'enable-isolation';
}

/** A firewall rule this module may add; matched against existing rules so re-applying adds nothing. */
type RuleSpec = Record<string, string | string[]>;

/** Rules that keep a zone working when the router itself is closed to it: DHCP, DNS, DHCPv6 and the
 * ICMPv6 messages IPv6 needs to find the router (same shape as stock OpenWrt's Allow-ICMPv6-Input). */
export function routerServiceRules(zone: string): RuleSpec[] {
  return [
    {
      name: `AccessMap: Allow ${zone} DHCP`,
      src: zone,
      proto: 'udp',
      dest_port: '67-68',
      family: 'ipv4',
      target: 'ACCEPT'
    },
    { name: `AccessMap: Allow ${zone} DNS`, src: zone, proto: ['tcp', 'udp'], dest_port: '53', target: 'ACCEPT' },
    {
      name: `AccessMap: Allow ${zone} DHCPv6`,
      src: zone,
      proto: 'udp',
      dest_port: '547',
      family: 'ipv6',
      target: 'ACCEPT'
    },
    {
      name: `AccessMap: Allow ${zone} ICMPv6`,
      src: zone,
      proto: 'icmp',
      family: 'ipv6',
      icmp_type: ['router-solicitation', 'neighbour-solicitation', 'neighbour-advertisement', 'echo-request'],
      target: 'ACCEPT'
    }
  ];
}

export function blockZoneRule(zone: string, other: string): RuleSpec {
  return { name: `AccessMap: Block ${zone} to ${other}`, src: zone, dest: other, target: 'REJECT' };
}

const norm = (v: unknown): string =>
  (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\s+/)).filter(Boolean).sort().join(' ');

/** An enabled-or-disabled rule that already does what `spec` does (the name is ignored). */
export function findSameRule(fw: Record<string, UciSection>, spec: RuleSpec): string | undefined {
  const keys = Object.keys(spec).filter((k) => k !== 'name');
  return Object.entries(fw).find(
    ([, s]) =>
      s['.type'] === 'rule' &&
      keys.every((k) => norm(s[k]) === norm(spec[k])) &&
      ['src', 'dest', 'proto', 'dest_port', 'family', 'icmp_type', 'src_ip', 'dest_ip', 'src_mac', 'src_port']
        .filter((k) => !keys.includes(k))
        .every((k) => !norm(s[k]) || (k === 'proto' && norm(s[k]) === 'all'))
  )?.[0];
}

/** Adds `spec` unless the same rule exists; a disabled copy is switched back on. Returns true if staged. */
async function ensureRule(fw: Record<string, UciSection>, spec: RuleSpec, client: UbusClient): Promise<boolean> {
  const id = findSameRule(fw, spec);
  if (id) {
    if (String(fw[id]?.enabled ?? '1') === '0') {
      await client.uciSet('firewall', id, { enabled: '1' });
      return true;
    }
    return false;
  }
  await client.uciAdd('firewall', 'rule', undefined, { ...spec, enabled: '1' });
  return true;
}

/** Does this zone carry the browser's own connection to the router? */
export async function zoneCarriesManagement(
  zoneSec: UciSection,
  host: string,
  client: UbusClient = defaultUbusClient
): Promise<ManagementPath> {
  // Zones matched by device or subnet cannot be mapped to an interface here.
  if (zoneSec.device || zoneSec.subnet) return 'unknown';
  const nets = new Set(
    (Array.isArray(zoneSec.network) ? zoneSec.network : String(zoneSec.network ?? '').split(/\s+/)).filter(Boolean)
  );
  if (!nets.size) return 'no';
  const ifaces = (await loadInterfaces(client)).filter((i) => nets.has(i.name));
  const paths = ifaces.map((i) => carriesManagementPath(i, host));
  if (paths.includes('yes')) return 'yes';
  return paths.includes('unknown') ? 'unknown' : 'no';
}

export function planMismatchFix(m: Mismatch): FixPlan | null {
  if (m.code === 'reaches-other' && m.other) {
    return {
      label: tr('accessmap.fixBlockZone', 'Block {zone} → {other}', { zone: m.zone, other: m.other }),
      detail: tr(
        'accessmap.fixBlockZoneDesc',
        'Adds a firewall rule rejecting traffic from “{zone}” to “{other}” and applies it with rollback protection.',
        { zone: m.zone, other: m.other }
      ),
      steps: [
        tr('accessmap.stepAddRule', 'Add firewall rule “{name}”', { name: String(blockZoneRule(m.zone, m.other).name) })
      ],
      configs: ['firewall'],
      kind: 'block-zone'
    };
  }
  if (m.code === 'reaches-router' && m.zone !== 'lan') {
    return {
      label: tr('accessmap.fixRouter', 'Allow only DHCP & DNS'),
      detail: tr(
        'accessmap.fixRouterDesc',
        'Devices on “{zone}” keep getting addresses and name lookups (IPv4 and IPv6) but can no longer open the router’s admin pages or other services. Applied with rollback protection.',
        { zone: m.zone }
      ),
      steps: [
        ...routerServiceRules(m.zone).map((r) =>
          tr('accessmap.stepAddRule', 'Add firewall rule “{name}”', { name: String(r.name) })
        ),
        tr('accessmap.stepInputReject', 'Set the router input policy of “{zone}” to REJECT', { zone: m.zone })
      ],
      configs: ['firewall'],
      kind: 'restrict-router'
    };
  }
  if (m.code === 'no-isolation' && m.other) {
    return {
      label: tr('accessmap.fixIsolation', 'Enable isolation'),
      detail: tr(
        'accessmap.fixIsolationDesc',
        'Turns on client isolation for the Wi-Fi network “{ssid}” and applies with rollback protection.',
        { ssid: m.other }
      ),
      steps: [tr('accessmap.stepIsolate', 'Turn on client isolation for “{ssid}”', { ssid: m.other })],
      configs: ['wireless'],
      kind: 'enable-isolation'
    };
  }
  return null;
}

/** Result of a fix: `applied` false when the router already had every change (nothing to do). */
export interface FixResult {
  applied: boolean;
}

export async function applyMismatchFix(
  m: Mismatch,
  plan: FixPlan,
  client: UbusClient = defaultUbusClient,
  host: string = typeof location !== 'undefined' ? location.hostname : ''
): Promise<FixResult> {
  if (!ZONE_NAME.test(m.zone) || (m.other && plan.kind === 'block-zone' && !ZONE_NAME.test(m.other))) {
    throw new Error(tr('accessmap.badZone', 'Invalid firewall zone name.'));
  }

  if (plan.kind === 'block-zone' && m.other) {
    const fw = await getUciConfig('firewall', client);
    if (!(await ensureRule(fw, blockZoneRule(m.zone, m.other), client))) return { applied: false };
    await applyWithVerifiedConfirm({ client, configs: ['firewall'], timeout: 90 });
    return { applied: true };
  }

  if (plan.kind === 'restrict-router') {
    const fw = await getUciConfig('firewall', client);
    const zoneSec = Object.entries(fw).find(([, s]) => s['.type'] === 'zone' && text(s.name) === m.zone);
    if (!zoneSec) throw new Error(tr('accessmap.zoneNotFound', 'Could not find zone “{zone}”.', { zone: m.zone }));
    // Closing the router to the zone this browser is on would end this session for certain.
    if ((await zoneCarriesManagement(zoneSec[1], host, client)) === 'yes') {
      throw new Error(
        tr(
          'accessmap.fixRouterMgmt',
          'You are connected through “{zone}”: this fix would lock you out of Flux. Connect from another network to apply it.',
          { zone: m.zone }
        )
      );
    }
    let staged = false;
    for (const r of routerServiceRules(m.zone)) staged = (await ensureRule(fw, r, client)) || staged;
    if (text(zoneSec[1].input).toUpperCase() !== 'REJECT') {
      await client.uciSet('firewall', zoneSec[0], { input: 'REJECT' });
      staged = true;
    }
    if (!staged) return { applied: false };
    await applyWithVerifiedConfirm({ client, configs: ['firewall'], timeout: 90 });
    return { applied: true };
  }

  if (plan.kind === 'enable-isolation' && m.other) {
    const wVals = await getUciConfig('wireless', client);
    let matched = 0;
    let staged = 0;
    for (const [id, s] of Object.entries(wVals)) {
      if (s['.type'] !== 'wifi-iface') continue;
      if (s.mode && text(s.mode) !== 'ap') continue;
      if (text(s.ssid) !== m.other) continue;
      matched++;
      const nets = Array.isArray(s.network) ? s.network.map(String) : s.network ? [String(s.network)] : [];
      const needIso = text(s.isolate) !== '1';
      // HW-102: separate clients across bands on non-main networks without cutting LAN Wi-Fi off from wired ports.
      const needBridge = !nets.includes('lan') && text(s.bridge_isolate) !== '1';
      if (!needIso && !needBridge) continue;
      await client.uciSet('wireless', id, {
        ...(needIso ? { isolate: '1' } : {}),
        ...(needBridge ? { bridge_isolate: '1' } : {})
      });
      staged++;
    }
    if (!matched) {
      throw new Error(tr('accessmap.ssidNotFound', 'Could not find Wi-Fi network “{ssid}”.', { ssid: m.other }));
    }
    if (!staged) return { applied: false };
    await applyWithVerifiedConfirm({ client, configs: ['wireless'], timeout: 90 });
    return { applied: true };
  }
  return { applied: false };
}
