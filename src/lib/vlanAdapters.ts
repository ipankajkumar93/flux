// Switch-model detection (DSA vs swconfig vs none) and VLAN UCI adapters.
// All ubus calls live outside this module (pure detection + op generation).
import {
  SEG_PREFIX, segVlanSection, type PortMode, type UciOp, type VlanRowLike
} from './segmentsModel';

export type SwitchModel = 'dsa' | 'swconfig' | 'none';

export interface VlanRow extends VlanRowLike {
  device: string; // e.g. 'br-lan' (DSA) or 'switch0' (swconfig)
}

export interface SwitchInventory {
  model: SwitchModel;
  bridgeDevice: string;    // DSA bridge name (usually 'br-lan')
  switchName: string;      // swconfig switch device (e.g. 'switch0')
  cpuPort: string;         // swconfig CPU port (e.g. '0' or '6')
  lanPorts: string[];      // physical LAN port identifiers shown in the UI
  vlanRows: VlanRow[];
  needsVlanMigration: boolean;
  mainLanIface: string;    // actual main LAN interface name (e.g. 'lan')
  mainLanDevice: string;   // current device on main LAN (e.g. 'br-lan' or 'br-lan.1')
  mainLanPorts: string[];  // physical ports on main bridge
  mgmtVlanId: number | null;
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
const toArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v.trim() ? v.trim().split(/\s+/) : [];

export interface VlanAdapter {
  readonly model: SwitchModel;
  readVlans(networkUci: Record<string, any>): VlanRow[];
  writeVlanOps(sectionId: string, vlanId: number, ports: Record<string, PortMode>, inv: SwitchInventory): UciOp[];
  deleteVlanOps(sectionId: string): UciOp[];
}

// ---- DSA Adapter (bridge-vlan) ---------------------------------------------
export const DsaVlanAdapter: VlanAdapter = {
  model: 'dsa',

  readVlans(networkUci) {
    const out: VlanRow[] = [];
    for (const [id, s] of Object.entries<any>(networkUci ?? {})) {
      if (s?.['.type'] !== 'bridge-vlan') continue;
      const ports: Record<string, PortMode> = {};
      for (const entry of toArr(s.ports)) {
        const clean = entry.replace(/\*$/, '');
        const [p, flag] = clean.split(':');
        if (!p) continue;
        ports[p] = flag === 't' ? 'tagged' : 'untagged';
      }
      out.push({
        sectionId: id,
        device: text(s.device) || 'br-lan',
        vlan: parseInt(text(s.vlan), 10) || 1,
        ports,
        managed: id.startsWith(SEG_PREFIX)
      });
    }
    return out.sort((a, b) => a.vlan - b.vlan);
  },

  writeVlanOps(sectionId, vlanId, ports, inv) {
    const portList: string[] = [];
    for (const [p, mode] of Object.entries(ports)) {
      if (mode === 'tagged') portList.push(`${p}:t`);
      else if (mode === 'untagged') portList.push(`${p}:u*`);
    }
    const exists = inv.vlanRows.some((r) => r.sectionId === sectionId);
    const values = { device: inv.bridgeDevice, vlan: String(vlanId), ports: portList };
    return exists
      ? [{ op: 'set', config: 'network', section: sectionId, values }]
      : [{ op: 'add', config: 'network', type: 'bridge-vlan', name: sectionId, values }];
  },

  deleteVlanOps(sectionId) {
    return [{ op: 'delete', config: 'network', section: sectionId }];
  }
};

// ---- swconfig Adapter (switch_vlan) ----------------------------------------
export const SwconfigVlanAdapter: VlanAdapter = {
  model: 'swconfig',

  readVlans(networkUci) {
    const out: VlanRow[] = [];
    for (const [id, s] of Object.entries<any>(networkUci ?? {})) {
      if (s?.['.type'] !== 'switch_vlan') continue;
      const ports: Record<string, PortMode> = {};
      for (const entry of toArr(s.ports)) {
        const m = entry.match(/^(\d+)(t?)$/);
        if (!m) continue;
        ports[m[1]] = m[2] === 't' ? 'tagged' : 'untagged';
      }
      out.push({
        sectionId: id,
        device: text(s.device) || 'switch0',
        vlan: parseInt(text(s.vlan), 10) || 1,
        ports,
        managed: id.startsWith(SEG_PREFIX)
      });
    }
    return out.sort((a, b) => a.vlan - b.vlan);
  },

  writeVlanOps(sectionId, vlanId, ports, inv) {
    // Always keep CPU port tagged on swconfig switch_vlan
    const portTokens: string[] = inv.cpuPort ? [`${inv.cpuPort}t`] : [];
    for (const [p, mode] of Object.entries(ports)) {
      if (p === inv.cpuPort) continue;
      if (mode === 'tagged') portTokens.push(`${p}t`);
      else if (mode === 'untagged') portTokens.push(p);
    }
    const exists = inv.vlanRows.some((r) => r.sectionId === sectionId);
    const values = { device: inv.switchName, vlan: String(vlanId), ports: portTokens.join(' ') };
    return exists
      ? [{ op: 'set', config: 'network', section: sectionId, values }]
      : [{ op: 'add', config: 'network', type: 'switch_vlan', name: sectionId, values }];
  },

  deleteVlanOps(sectionId) {
    return [{ op: 'delete', config: 'network', section: sectionId }];
  }
};

export const NoVlanAdapter: VlanAdapter = {
  model: 'none',
  readVlans: () => [],
  writeVlanOps: () => [],
  deleteVlanOps: () => []
};

export function getVlanAdapter(model: SwitchModel): VlanAdapter {
  if (model === 'dsa') return DsaVlanAdapter;
  if (model === 'swconfig') return SwconfigVlanAdapter;
  return NoVlanAdapter;
}

/** Detect DSA vs swconfig vs none from luci-rpc.getBoardJSON + UCI network. */
export function detectSwitchInventory(
  boardJson: any,
  networkUci: Record<string, any>,
  swconfigFeatures?: any
): SwitchInventory {
  const mainLanIface = 'lan';
  const lanSec = networkUci?.[mainLanIface] ?? {};
  const mainLanDevice = text(lanSec.device || lanSec.ifname) || 'br-lan';
  const bridgeDevice = mainLanDevice.split('.')[0] || 'br-lan';

  // Collect bridge device ports (DSA devices list physical ports in `config device 'br-lan'`)
  let mainLanPorts: string[] = [];
  for (const [, s] of Object.entries<any>(networkUci ?? {})) {
    if (s?.['.type'] === 'device' && text(s.name) === bridgeDevice) {
      mainLanPorts = toArr(s.ports);
      break;
    }
  }
  if (!mainLanPorts.length && boardJson?.network?.lan?.ports) {
    mainLanPorts = toArr(boardJson.network.lan.ports);
  }

  // Check swconfig first: board.json `switch` key or UCI `switch`/`switch_vlan` sections
  const boardSwitches = boardJson?.switch ? Object.keys(boardJson.switch) : [];
  const uciSwitchSec = Object.entries<any>(networkUci ?? {}).find(([, s]) => s?.['.type'] === 'switch');
  const uciSwitchVlans = Object.values<any>(networkUci ?? {}).some((s) => s?.['.type'] === 'switch_vlan');

  if (boardSwitches.length || uciSwitchSec || uciSwitchVlans) {
    const switchName = boardSwitches[0] || text(uciSwitchSec?.[1]?.name) || 'switch0';
    const swVlans = SwconfigVlanAdapter.readVlans(networkUci);
    let cpuPort = '0';
    const portsSet = new Set<string>();
    const swBoard = boardJson?.switch?.[switchName];
    if (Array.isArray(swBoard?.ports)) {
      for (const p of swBoard.ports) {
        if (p?.device) cpuPort = String(p.num ?? '0');
        else if (p?.num != null && p?.role !== 'wan') portsSet.add(String(p.num));
      }
    }
    if (!portsSet.size && swconfigFeatures?.ports) {
      for (const p of swconfigFeatures.ports) {
        if (p?.cpu) cpuPort = String(p.num ?? '0');
        else if (p?.num != null) portsSet.add(String(p.num));
      }
    }
    for (const vr of swVlans) {
      for (const p of Object.keys(vr.ports)) if (p !== cpuPort) portsSet.add(p);
    }
    const vm = mainLanDevice.match(/\.(\d+)$/);
    return {
      model: 'swconfig',
      bridgeDevice,
      switchName,
      cpuPort,
      lanPorts: [...portsSet].sort((a, b) => +a - +b),
      vlanRows: swVlans,
      needsVlanMigration: false,
      mainLanIface,
      mainLanDevice,
      mainLanPorts,
      mgmtVlanId: vm ? +vm[1] : null
    };
  }

  // DSA detection: physical ports on bridge or existing bridge-vlan sections
  const dsaVlans = DsaVlanAdapter.readVlans(networkUci);
  if (mainLanPorts.length || dsaVlans.length) {
    const vm = mainLanDevice.match(/\.(\d+)$/);
    // DSA VLAN filtering requires at least one `bridge-vlan` section (even if `lan.device` already ends in `.1`).
    const needsVlanMigration = dsaVlans.length === 0;
    const portsSet = new Set<string>(mainLanPorts);
    for (const vr of dsaVlans) for (const p of Object.keys(vr.ports)) portsSet.add(p);
    return {
      model: 'dsa',
      bridgeDevice,
      switchName: '',
      cpuPort: '',
      lanPorts: [...portsSet].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      vlanRows: dsaVlans,
      needsVlanMigration,
      mainLanIface,
      mainLanDevice,
      mainLanPorts,
      mgmtVlanId: vm ? +vm[1] : (dsaVlans[0]?.vlan ?? null)
    };
  }

  return {
    model: 'none',
    bridgeDevice,
    switchName: '',
    cpuPort: '',
    lanPorts: [],
    vlanRows: [],
    needsVlanMigration: false,
    mainLanIface,
    mainLanDevice,
    mainLanPorts: [],
    mgmtVlanId: null
  };
}

/** Build UCI ops to migrate a flat DSA bridge (`br-lan`) to VLAN 1 filtering (`br-lan.1`). */
export function buildEnableVlanModeOps(inv: SwitchInventory): UciOp[] {
  if (inv.model !== 'dsa' || !inv.needsVlanMigration) return [];
  const ports = inv.mainLanPorts.map((p) => `${p}:u*`);
  const ops: UciOp[] = [
    {
      op: 'add',
      config: 'network',
      type: 'bridge-vlan',
      name: 'lan_vlan_1',
      values: { device: inv.bridgeDevice, vlan: '1', ports }
    }
  ];
  const targetDev = `${inv.bridgeDevice}.1`;
  if (inv.mainLanDevice !== targetDev) {
    ops.push({
      op: 'set',
      config: 'network',
      section: inv.mainLanIface,
      values: { device: targetDev }
    });
  }
  return ops;
}

/** Build UCI ops to revert a VLAN-1-only or half-migrated DSA bridge (`br-lan.1`) back to a flat bridge (`br-lan`). */
export function buildDisableVlanModeOps(inv: SwitchInventory): UciOp[] {
  if (inv.model !== 'dsa') return [];
  if (inv.vlanRows.some((r) => r.managed) || inv.vlanRows.length > 1) return [];
  const ops: UciOp[] = [];
  if (inv.mainLanDevice !== inv.bridgeDevice) {
    ops.push({
      op: 'set',
      config: 'network',
      section: inv.mainLanIface,
      values: { device: inv.bridgeDevice }
    });
  }
  for (const r of inv.vlanRows) {
    ops.push({ op: 'delete', config: 'network', section: r.sectionId });
  }
  return ops;
}

/** Build VLAN port-update ops when moving an untagged port away from another non-mgmt or mgmt VLAN. */
export function buildSegmentVlanAndPortOps(
  slug: string,
  vlanId: number | null,
  ports: Record<string, PortMode>,
  inv: SwitchInventory
): UciOp[] {
  if (inv.model === 'none' || vlanId === null) return [];
  const adapter = getVlanAdapter(inv.model);
  const mySection = segVlanSection(slug);
  const ops: UciOp[] = [];

  // If a physical port is chosen as untagged in this segment, remove its untagged entry from any existing VLAN
  // (e.g. VLAN 1) so the PVID invariant (only 1 untagged VLAN per port) holds.
  const myUntagged = Object.entries(ports).filter(([, m]) => m === 'untagged').map(([p]) => p);
  if (myUntagged.length) {
    for (const row of inv.vlanRows) {
      if (row.sectionId === mySection) continue;
      const changed = myUntagged.some((p) => row.ports[p] === 'untagged');
      if (!changed) continue;
      const updatedPorts: Record<string, PortMode> = { ...row.ports };
      for (const p of myUntagged) if (updatedPorts[p] === 'untagged') delete updatedPorts[p];
      ops.push(...adapter.writeVlanOps(row.sectionId, row.vlan, updatedPorts, inv));
    }
  }

  ops.push(...adapter.writeVlanOps(mySection, vlanId, ports, inv));
  return ops;
}
