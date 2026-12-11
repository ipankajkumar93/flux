// Human-readable UCI staged-changes reader & global transaction controller.
import { uciChanges, uciApply, uciApplyRollback, uciRevert, findExternalUciChanges } from './ubus';
import { startRollbackConfirm } from './confirm';
import { stagedCount, externalUciConfigs } from './stores';

export interface DiffLine {
  config: string;
  op: string;
  section: string;
  option?: string;
  value?: string;
  summary: string;
}

const OPTION_LABELS: Record<string, string> = {
  ssid: 'Wi-Fi name (SSID)',
  key: 'Wi-Fi password',
  encryption: 'Wi-Fi security',
  channel: 'Wi-Fi channel',
  disabled: 'Disabled',
  ipaddr: 'IP address',
  netmask: 'Subnet mask',
  gateway: 'Gateway',
  proto: 'Connection type',
  hostname: 'Router name',
  zonename: 'Time zone',
  dns: 'DNS servers',
  start: 'DHCP pool start',
  limit: 'DHCP pool size',
  leasetime: 'DHCP lease time',
  enabled: 'Enabled',
  src_dport: 'External port',
  dest_ip: 'Target IP',
  dest_port: 'Internal port',
  target: 'Firewall action',
  trigger: 'LED trigger'
};

// AGENTS.md section 4: network, wireless, firewall, DHCP and the uhttpd/rpcd config can all cut
// the management connection, so they all get an apply-with-rollback window.
const RISKY_CONFIGS = new Set(['network', 'wireless', 'firewall', 'dhcp', 'uhttpd', 'rpcd']);

export function summarizeUciChanges(changes: Record<string, unknown[][]>): DiffLine[] {
  const lines: DiffLine[] = [];

  for (const [config, ops] of Object.entries(changes)) {
    if (!Array.isArray(ops)) continue;
    for (const entry of ops) {
      if (!Array.isArray(entry)) continue;
      const [op, section, a, b] = entry.map((x) => (x == null ? '' : x));
      const sec = String(section || '');
      if (op === 'set') {
        const opt = String(a || '');
        const lbl = OPTION_LABELS[opt] ?? `${config}.${opt}`;
        const val = humanVal(opt, b);
        lines.push({
          config, op: 'set', section: sec, option: opt, value: val,
          summary: opt ? `${lbl} on "${sec}" set to ${val}` : `Added ${sec} in ${config}`
        });
      } else if (op === 'add') {
        lines.push({ config, op: 'add', section: sec, value: String(a || ''), summary: `Created ${a || 'section'} "${sec}" in ${config}` });
      } else if (op === 'remove' || op === 'delete') {
        const opt = String(a || '');
        lines.push({
          config, op: 'remove', section: sec, option: opt || undefined,
          summary: opt ? `Removed ${OPTION_LABELS[opt] ?? opt} from "${sec}"` : `Deleted "${sec}" from ${config}`
        });
      } else {
        lines.push({ config, op: String(op), section: sec, summary: `${op} ${config}.${sec}` });
      }
    }
  }
  return lines;
}

function humanVal(opt: string | undefined, val: unknown): string {
  const s = Array.isArray(val) ? val.join(', ') : String(val ?? '');
  if (opt === 'key' || opt === 'password' || opt === 'private_key') return s ? '••••••••' : '(empty)';
  return s || '(empty)';
}

export async function fetchPendingDiffs(): Promise<DiffLine[]> {
  const r = await uciChanges();
  const lines = summarizeUciChanges(r?.changes ?? {});
  stagedCount.set(lines.length);
  if (!lines.length) externalUciConfigs.set([]);
  return lines;
}

export async function getExternalConflictWarning(configs: string[]): Promise<string | null> {
  let ext: Record<string, unknown[][]>;
  try {
    ext = await findExternalUciChanges(configs);
  } catch {
    // Fail closed: an unreadable `uci changes` is not the same as "nothing pending".
    return 'Could not check whether LuCI or another session has uncommitted changes. Applying here would also commit any such edits.';
  }
  const names = Object.keys(ext);
  if (!names.length) return null;
  const count = Object.values(ext).reduce((sum, list) => sum + list.length, 0);
  return `LuCI or another session has ${count} uncommitted change(s) in ${names.join(', ')}. Applying here will also commit those pending edits.`;
}

export async function applyPendingChanges(diffs: DiffLine[]): Promise<{ rollback: boolean }> {
  const risky = diffs.some((d) => RISKY_CONFIGS.has(d.config));
  externalUciConfigs.set([]);
  if (risky) {
    await uciApplyRollback(60);
    startRollbackConfirm('Staged configuration changes', {
      timeout: 60,
      configs: [...new Set(diffs.map((d) => d.config))]
    });
    return { rollback: true };
  }
  await uciApply();
  return { rollback: false };
}

export async function discardPendingChanges(): Promise<void> {
  externalUciConfigs.set([]);
  await uciRevert();
}
