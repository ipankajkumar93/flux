// Port Forwarding page rules (U-R5x): presets, the form checks (every value reaching UCI is
// validated here and again by the lib), payload naming, the review diff and row texts.
import { tr } from './i18n';
import type { PortFwd } from './firewall';
import { portSpan } from './dmzRules';
import { isCidr4, isIpv4, isPortOrRange, prefixToMask, subnetsOverlap } from './validate';

export const PF_PRESETS = [
  { id: 'mc', label: 'Minecraft', port: '25565', proto: 'tcp' },
  { id: 'ssh', label: 'SSH', port: '22', proto: 'tcp' },
  { id: 'web', label: 'Web (HTTPS)', port: '443', proto: 'tcp' },
  { id: 'plex', label: 'Plex Media', port: '32400', proto: 'tcp' },
  { id: 'game', label: 'Game console', port: '3074', proto: 'tcp udp' },
  { id: 'remote', label: 'Remote desktop', port: '3389', proto: 'tcp' },
  { id: 'custom', label: 'Custom', port: '', proto: 'tcp' }
];
export type PfPreset = (typeof PF_PRESETS)[number];
export type PfPayload = Omit<PortFwd, 'id' | 'enabled'>;

export interface PfForm {
  preset: string;
  name: string;
  proto: string;
  port: string;
  destPort: string;
  destIp: string;
  srcIp: string;
  reflection: boolean;
}

export interface DiffRow {
  label: string;
  before: string;
  after: string;
}

/** Fields compared for "unsaved" (the preset chip itself is not a setting). */
export const pfFormSnap = (f: PfForm): string =>
  JSON.stringify({
    name: f.name,
    proto: f.proto,
    port: f.port,
    destPort: f.destPort,
    destIp: f.destIp,
    srcIp: f.srcIp,
    reflection: f.reflection
  });

/** Custom keeps what was typed; any other preset fills name, protocol and both ports. */
export function withPreset(f: PfForm, p: PfPreset): PfForm {
  if (p.id === 'custom') return { ...f, preset: p.id };
  return { ...f, preset: p.id, name: p.label, proto: p.proto, port: p.port, destPort: p.port };
}

export function newPfForm(): PfForm {
  // PF_PRESETS is a fixed non-empty table
  return withPreset(
    { preset: '', name: '', proto: 'tcp', port: '', destPort: '', destIp: '', srcIp: '', reflection: true },
    PF_PRESETS[0]!
  );
}

export const pfFormFromRule = (r: PortFwd): PfForm => ({
  preset: 'custom',
  name: r.name,
  proto: r.proto,
  port: r.port,
  destPort: r.destPort || r.port,
  destIp: r.destIp,
  srcIp: r.srcIp,
  reflection: r.reflection
});

export function pfFormProblem(f: Pick<PfForm, 'destIp' | 'port' | 'destPort' | 'srcIp'>): string {
  const srcIp = f.srcIp;
  if (!f.destIp) return 'Choose a device';
  if (!isPortOrRange(f.port)) return 'Enter a valid external port (1–65535 or a-b)';
  if (f.destPort.trim() && !isPortOrRange(f.destPort)) return 'Enter a valid internal port';
  const [ea, eb] = portSpan(f.port);
  const [ia, ib] = portSpan(f.destPort || f.port);
  if (ib !== ia && ib - ia !== eb - ea) return 'The internal port range must be as long as the external one';
  if (!isIpv4(f.destIp)) return 'Device address must be a valid IPv4 address';
  if (srcIp.trim() && !isIpv4(srcIp.trim()) && !isCidr4(srcIp.trim()))
    return 'Source must be an IPv4 address or network such as 203.0.113.0/24';
  return '';
}

/**
 * A preset's label only describes its own ports: if the ports or protocol were changed but the
 * name was left as the preset label, don't save "Minecraft" for e.g. 18443 -> 443.
 */
export function pfPayload(f: PfForm): PfPayload {
  const pre = PF_PRESETS.find((x) => x.id === f.preset);
  const port = f.port.trim();
  const presetEdited =
    !!pre &&
    pre.id !== 'custom' &&
    f.name.trim() === pre.label &&
    (port !== pre.port || (f.destPort.trim() || port) !== pre.port || f.proto !== pre.proto);
  return {
    name: presetEdited ? `Port ${port}` : f.name.trim() || 'Service',
    proto: f.proto,
    port,
    destPort: f.destPort.trim() || port,
    destIp: f.destIp.trim(),
    srcIp: f.srcIp.trim(),
    reflection: f.reflection
  };
}

const protosOf = (p: string): string[] => (p === 'all' ? ['tcp', 'udp'] : p.split(' '));
function sourcesMeet(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return true; // no source: anyone
  const [ipA = '', pA = '32'] = a.trim().split('/');
  const [ipB = '', pB = '32'] = b.trim().split('/');
  return subnetsOverlap(ipA, prefixToMask(Number(pA)), ipB, prefixToMask(Number(pB)));
}

/** The port a program has open through UPnP right now and this forward would take over, or null. */
export function pfUpnpClash<T extends { proto: string; extPort: string }>(leases: T[], payload: PfPayload): T | null {
  const [from, to] = portSpan(payload.port);
  return (
    leases.find((l) => {
      const p = Number(l.extPort);
      return p >= from && p <= to && protosOf(payload.proto).includes(l.proto.toLowerCase());
    }) ?? null
  );
}

/** The active forward that already takes (part of) these outside ports, or null. Only one of the two can work (HW-68). */
export function pfPortClash(rules: PortFwd[], payload: PfPayload, editId: string | null): PortFwd | null {
  const [from, to] = portSpan(payload.port);
  return (
    rules.find((r) => {
      if (r.id === editId || !r.enabled) return false;
      const [a, b] = portSpan(r.port);
      if (a > to || b < from) return false;
      return protosOf(r.proto).some((x) => protosOf(payload.proto).includes(x)) && sourcesMeet(r.srcIp, payload.srcIp);
    }) ?? null
  );
}

export const protoLabel = (p: string): string => (p === 'tcp udp' ? 'TCP/UDP' : p.toUpperCase());

export const deviceName = (clients: { ip: string; name: string }[], ip: string): string =>
  clients.find((c) => c.ip === ip)?.name ?? ip;

const fmtPorts = (ext: string, intr: string) => (intr && intr !== ext ? `${ext} → ${intr}` : ext);

export function pfReviewDiffs(
  prev: PortFwd | null | undefined,
  payload: PfPayload,
  clients: { ip: string; name: string }[]
): DiffRow[] {
  const diffs: DiffRow[] = [];
  if (!prev) {
    diffs.push(
      { label: 'Rule name', before: 'New rule', after: payload.name },
      { label: 'Target device', before: '—', after: `${deviceName(clients, payload.destIp)} (${payload.destIp})` },
      {
        label: 'Ports',
        before: '—',
        after: `${fmtPorts(payload.port, payload.destPort)} (${protoLabel(payload.proto)})`
      }
    );
    if (payload.srcIp) diffs.push({ label: 'Allowed source', before: '—', after: payload.srcIp });
    if (payload.reflection) diffs.push({ label: 'NAT loopback', before: '—', after: 'Enabled' });
  } else {
    if (prev.name !== payload.name) diffs.push({ label: 'Rule name', before: prev.name, after: payload.name });
    if (prev.destIp !== payload.destIp)
      diffs.push({ label: 'Target device', before: prev.destIp, after: payload.destIp });
    const prevP = `${fmtPorts(prev.port, prev.destPort)} (${protoLabel(prev.proto)})`;
    const nextP = `${fmtPorts(payload.port, payload.destPort)} (${protoLabel(payload.proto)})`;
    if (prevP !== nextP) diffs.push({ label: 'Ports', before: prevP, after: nextP });
    if ((prev.srcIp || '') !== payload.srcIp)
      diffs.push({ label: 'Allowed source', before: prev.srcIp || 'Anyone', after: payload.srcIp || 'Anyone' });
    if (prev.reflection !== payload.reflection)
      diffs.push({
        label: 'NAT loopback',
        before: prev.reflection ? 'On' : 'Off',
        after: payload.reflection ? 'On' : 'Off'
      });
  }
  return diffs.length ? diffs : [{ label: 'Rule', before: prev?.name || '—', after: payload.name }];
}

export function pfRuleSummary(r: PortFwd, wanIp: string, clients: { ip: string; name: string }[]): string {
  const dest = deviceName(clients, r.destIp);
  return `${wanIp || 'wan'}:${r.port} → ${dest}${r.destPort && r.destPort !== r.port ? `:${r.destPort}` : ''} · ${protoLabel(r.proto)}${r.srcIp ? ` · from ${r.srcIp}` : ''}`;
}

export const pfRuleTitle = (r: PortFwd, clients: { ip: string; name: string }[]): string =>
  r.name || deviceName(clients, r.destIp);

/** Well-known risky ports: warn clearly before forwarding them to the whole internet (FWD-07). */
/** Services that should not be open to everyone. */
const riskyPorts = (): ReadonlyArray<{ port: number; what: string; why: string }> => [
  { port: 22, what: 'SSH (22)', why: tr('pfRisk.ssh', 'Anyone on the internet and automated bots will try to guess passwords and break in.') },
  { port: 23, what: 'Telnet (23)', why: tr('pfRisk.telnet', 'Passwords travel unencrypted and anyone on the internet or bots can attack it.') },
  { port: 80, what: tr('pfRisk.httpName', 'HTTP / web page (80)'), why: tr('pfRisk.http', 'Anyone on the internet can reach this unencrypted login or device page.') },
  { port: 443, what: tr('pfRisk.httpsName', 'HTTPS / web page (443)'), why: tr('pfRisk.https', 'Anyone on the internet can reach this login or device page and try to guess passwords.') },
  { port: 445, what: tr('pfRisk.smbName', 'File sharing SMB (445)'), why: tr('pfRisk.smb', 'Bots on the internet actively attack file sharing to steal or encrypt files.') },
  { port: 3389, what: tr('pfRisk.rdpName', 'Remote Desktop (3389)'), why: tr('pfRisk.rdp', 'Automated bots on the internet constantly try to guess passwords and take over the computer.') },
  { port: 5900, what: tr('pfRisk.vncName', 'VNC remote screen (5900)'), why: tr('pfRisk.vnc', 'Anyone on the internet can try to view or control the screen.') }
];

export function pfRiskyPortWarning(payload: Pick<PfPayload, 'port' | 'srcIp'>): string | null {
  if (payload.srcIp.trim()) return null;
  const [from, to] = portSpan(payload.port);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const hit = riskyPorts().find((r) => r.port >= from && r.port <= to);
  return hit ? tr('pfRisk.warning', 'Risky port open to everyone ({what}): {why}', { what: hit.what, why: hit.why }) : null;
}

export const PF_LUCI_ROWS = [
  {
    what: 'Add, edit, toggle, or remove port forwards & NAT loopback',
    luci: 'Network → Firewall → Port Forwards',
    config: '/etc/config/firewall'
  }
];
