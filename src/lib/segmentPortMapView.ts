// Port map rules (U-R5u): port labels, who owns a port untagged, the last-management-port guard
// (lockout: the only direct port on the management network cannot be switched away).
import { segVlanSection, type PortMode, type Segment } from './segmentsModel';
import type { SwitchInventory } from './vlanAdapters';

export interface UntaggedOwner {
  label: string;
  isMgmt: boolean;
  vlan: number;
}

export const portLabel = (model: SwitchInventory['model'], p: string): string =>
  model === 'swconfig' ? `Port ${p}` : p.toUpperCase();

/** The other VLAN (not the one being edited) that already has `port` untagged. */
export function untaggedOwner(
  inventory: Pick<SwitchInventory, 'vlanRows'>,
  segments: Segment[],
  port: string,
  editingSlug: string,
  mgmtVlanId: number | null
): UntaggedOwner | null {
  const mySection = editingSlug ? segVlanSection(editingSlug) : '';
  const row = inventory.vlanRows.find((r) => r.sectionId !== mySection && r.ports[port] === 'untagged');
  if (!row) return null;
  const isMgmt = mgmtVlanId !== null && row.vlan === mgmtVlanId;
  const seg = segments.find((s) => s.vlanId === row.vlan);
  return {
    vlan: row.vlan,
    isMgmt,
    label: isMgmt ? `Main network (VLAN ${row.vlan})` : seg ? `${seg.name} (VLAN ${row.vlan})` : `VLAN ${row.vlan}`
  };
}

/** True when `port` is the management network's only untagged port. */
export function isLastMgmtPort(
  port: string,
  mgmtUntaggedPorts: string[],
  selectedPorts: Record<string, PortMode>
): boolean {
  if (!mgmtUntaggedPorts.includes(port)) return false;
  // Count how many mgmt untagged ports are NOT currently claimed as untagged in selectedPorts
  const remaining = mgmtUntaggedPorts.filter((p) => p === port || selectedPorts[p] !== 'untagged');
  return remaining.length <= 1 && mgmtUntaggedPorts.length === 1;
}

export function directDisabled(owner: UntaggedOwner | null, blockedMgmt: boolean): boolean {
  return (owner !== null && !owner.isMgmt) || blockedMgmt;
}

export function directTitle(owner: UntaggedOwner | null, blockedMgmt: boolean): string {
  if (blockedMgmt) return 'Last direct port on your management network';
  return owner && !owner.isMgmt ? `Already used by ${owner.label}` : 'Untagged direct port';
}

export function matrixRowLabel(
  segments: Segment[],
  row: { vlan: number; sectionId: string },
  mgmtVlanId: number | null
): string {
  const seg = segments.find((s) => s.vlanId === row.vlan);
  const isMgmt = mgmtVlanId !== null && row.vlan === mgmtVlanId;
  return seg ? seg.name : isMgmt ? 'Main LAN' : row.sectionId;
}
