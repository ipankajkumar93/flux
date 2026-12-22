// SQM (Smart Queue Management) via sqm-scripts. One `config queue` per WAN interface in
// /etc/config/sqm, running a CAKE/HTB shaper at set download/upload rates to
// kill bufferbloat. Rates are the MEASURED line speed (from a speed test, set
// a little below the result), not the advertised plan — otherwise cake polices
// the wrong queue. If sqm-scripts isn't installed the read fails and we report
// it unavailable.
import { tr } from './i18n';
import { uciAdd, uciSet, uciDelete } from './ubus';
import { RcList, callChecked, getUciConfig, type UciSection } from './schemas';
import { execOk } from './exec';
import { isNotPresent } from './errors';
import { applyWithVerifiedConfirm } from './confirm';
import { getWan, getDevices } from './net';

export type QosLinklayer = 'none' | 'ethernet' | 'atm';

export interface QosQueue {
  id: string | null;     // null = no queue section yet
  interface: string;     // device the shaper attaches to (e.g. eth1, wan)
  enabled: boolean;
  // MEASURED (speed-test) rates, NOT the advertised plan — set a bit below the
  // tested result so cake controls the queue instead of fighting the ISP's.
  downMbps: number;      // 0 = don't limit this direction
  upMbps: number;
  script: string;        // piece_of_cake.qos (simple) | layer_cake.qos (prioritised)
  linklayer?: QosLinklayer;
  overhead?: string;     // packet overhead in bytes (e.g. 44 for VDSL/PPPoE, 18 for DOCSIS)
}

export interface QosState {
  installed: boolean;
  running: boolean;
  wanDevice: string;     // detected WAN device, used as a default interface
  devices: string[];     // live network devices reported by network.device.status
  queue: QosQueue;
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
const kbitToMbps = (k: string): number => {
  const n = parseFloat(k);
  return Number.isFinite(n) && n > 0 ? Math.round((n / 1000) * 10) / 10 : 0;
};
const mbpsToKbit = (m: number): string => String(Number.isFinite(m) && m > 0 ? Math.round(m * 1000) : 0);

function normLinklayer(v: unknown): QosLinklayer {
  const s = text(v).toLowerCase();
  if (s === 'ethernet' || s === 'atm') return s;
  return 'none';
}

function collectQosDevices(wanDevice: string, current: string, liveNames: string[]): string[] {
  const seen = new Set<string>();
  const add = (name: string) => {
    const clean = name.trim();
    if (clean && clean !== 'lo') seen.add(clean);
  };
  add(wanDevice);
  add(current);
  for (const name of liveNames) add(name);
  return Array.from(seen);
}

export async function loadQos(): Promise<QosState> {
  const [wanDevice, devList, rcList] = await Promise.all([
    getWan().then((w) => w.device || '').catch(() => ''),
    getDevices().then((ds) => ds.map((d) => d.name)).catch(() => [] as string[]),
    callChecked(RcList, 'rc', 'list', {}).catch(() => null)
  ]);
  const running = Boolean(rcList?.sqm?.running);

  let values: Record<string, UciSection>;
  try {
    values = await getUciConfig('sqm');
  } catch (e) {
    if (!isNotPresent(e)) throw e; // a failed read is an error (Retry), not "not installed" (U-X5)
    return {
      installed: false,
      running: false,
      wanDevice,
      devices: collectQosDevices(wanDevice, wanDevice, devList),
      queue: {
        id: null, interface: wanDevice, enabled: false, downMbps: 0, upMbps: 0,
        script: 'piece_of_cake.qos', linklayer: 'none', overhead: ''
      }
    };
  }

  for (const [id, s] of Object.entries(values)) {
    if (s['.type'] !== 'queue') continue;
    const iface = text(s.interface) || wanDevice;
    return {
      installed: true,
      running,
      wanDevice,
      devices: collectQosDevices(wanDevice, iface, devList),
      queue: {
        id,
        interface: iface,
        enabled: text(s.enabled) === '1',
        downMbps: kbitToMbps(text(s.download)),
        upMbps: kbitToMbps(text(s.upload)),
        script: text(s.script) || 'piece_of_cake.qos',
        linklayer: normLinklayer(s.linklayer),
        overhead: text(s.overhead)
      }
    };
  }
  // sqm installed but no queue configured yet.
  return {
    installed: true,
    running,
    wanDevice,
    devices: collectQosDevices(wanDevice, wanDevice, devList),
    queue: {
      id: null, interface: wanDevice, enabled: false, downMbps: 0, upMbps: 0,
      script: 'piece_of_cake.qos', linklayer: 'none', overhead: ''
    }
  };
}

export async function saveQos(q: QosQueue): Promise<void> {
  const linklayer: QosLinklayer = q.linklayer || 'none';
  const ohRaw = (q.overhead ?? '').trim();
  const ohNum = ohRaw && /^\d+$/.test(ohRaw) ? String(Number(ohRaw)) : '';
  const values: Record<string, unknown> = {
    interface: q.interface,
    enabled: q.enabled ? '1' : '0',
    download: mbpsToKbit(q.downMbps),
    upload: mbpsToKbit(q.upMbps),
    script: q.script,
    linklayer
  };
  if (linklayer !== 'none' && ohNum) values.overhead = ohNum;
  if (!q.interface.trim()) throw new Error(tr('qos.chooseTheWanInterfaceTo', 'Choose the WAN interface to shape first.'));

  if (q.id) {
    await uciSet('sqm', q.id, values);
    if (linklayer === 'none' || !ohNum) await uciDelete('sqm', q.id, 'overhead');
  } else {
    await uciAdd('sqm', 'queue', undefined, { ...values, qdisc: 'cake' }); // an existing queue keeps its own qdisc
  }
  await applyWithVerifiedConfirm({ configs: ['sqm'] });
  // Restart the shaper so the new rates take effect immediately.
  try {
    await execOk('/etc/init.d/sqm', ['restart']);
  } catch (e) {
    throw Object.assign(new Error(tr('qos.settingsSavedButTheSqm', 'Settings saved, but the sqm service did not restart: {e}', { e: e instanceof Error ? e.message : String(e) })), { cause: e });
  }
}
