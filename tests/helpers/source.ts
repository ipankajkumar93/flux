// Source-scan tests read UI files through this. A component that was split (Phase 4, U-R5) reads as the
// component followed by its parts folder and the lib files that took its logic, so checks on "the Beacons
// screen" still cover the code that moved out of it.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Split component → folders (all .svelte inside) and files that now hold its code. */
export const SPLIT_PARTS: Record<string, string[]> = {
  'src/components/ApDetailPage.svelte': [
    'src/components/apDetail',
    'src/lib/apDetailTabs.ts',
    'src/lib/apWifi.ts',
    'src/components/WifiQrModal.svelte'
  ],
  'src/screens/Beacons.svelte': [
    'src/components/beacons',
    'src/lib/beaconsView.ts',
    'src/lib/beaconsJoin.ts',
    'src/lib/beaconsJoinRun.ts',
    'src/lib/beaconsLive.ts'
  ],
  'src/screens/NetworkMap.svelte': ['src/components/overview', 'src/lib/overview.ts', 'src/lib/overviewLoad.ts'],
  'src/components/overview/OverviewDetail.svelte': [
    'src/components/overview/OverviewDetailBeacon.svelte',
    'src/components/overview/OverviewDetailRouter.svelte',
    'src/lib/overview.ts'
  ],
  'src/screens/Wireless.svelte': ['src/components/wireless', 'src/lib/wirelessView.ts', 'src/lib/wirelessRun.ts'],
  'src/screens/Lan.svelte': ['src/components/lan', 'src/lib/lanView.ts', 'src/lib/lanRun.ts'],
  'src/screens/Devices.svelte': [
    'src/components/devices',
    'src/lib/devicesView.ts',
    'src/lib/devicesRun.ts',
    'src/lib/devicesPage.ts'
  ],
  'src/screens/Software.svelte': ['src/components/software', 'src/lib/softwareView.ts'],
  'src/components/DeviceDrawer.svelte': ['src/components/drawer', 'src/lib/deviceDrawer.ts', 'src/lib/limitChanges.ts'],
  'src/screens/SpeedUptime.svelte': ['src/components/speed', 'src/lib/speedUptimeView.ts'],
  'src/screens/ParentalControls.svelte': ['src/components/parental', 'src/lib/parentalView.ts', 'src/lib/limitChanges.ts'],
  'src/screens/Vpn.svelte': ['src/components/vpn', 'src/lib/vpnView.ts'],
  'src/components/WanSpeedGraph.svelte': ['src/lib/wanSpeedGraphView.ts', 'src/lib/wanSpeedGraphDraw.ts'],
  'src/screens/PortForwarding.svelte': ['src/components/portForward', 'src/lib/portForwardView.ts', 'src/lib/portForwardRun.ts'],
  'src/screens/SetupWizard.svelte': ['src/components/setupWizard', 'src/lib/setupWizardView.ts', 'src/lib/setupWizardRun.ts'],
  'src/screens/Wan.svelte': ['src/components/wan', 'src/lib/wanView.ts', 'src/lib/wanRun.ts'],
  'src/components/SegmentPortMap.svelte': ['src/components/portMap', 'src/lib/segmentPortMapView.ts'],
  'src/components/Topbar.svelte': ['src/components/topbar', 'src/lib/topbarView.ts'],
  'src/screens/TrafficMonitor.svelte': ['src/components/traffic', 'src/lib/trafficMonitorView.ts'],
  'src/screens/Administration.svelte': ['src/components/admin', 'src/lib/adminView.ts', 'src/lib/adminRun.ts'],
  'src/screens/Firewall.svelte': ['src/components/firewall', 'src/lib/firewallView.ts', 'src/lib/firewallRun.ts'],
  'src/screens/IotNetwork.svelte': ['src/components/iot', 'src/lib/iotView.ts', 'src/lib/iotRun.ts'],
  'src/screens/GuestNetwork.svelte': ['src/components/guest', 'src/lib/guestView.ts'],
  'src/screens/AccessPoint.svelte': ['src/components/accessPoint', 'src/lib/accessPointView.ts', 'src/lib/accessPointRun.ts'],
  'src/screens/ConfigHealth.svelte': ['src/components/health', 'src/lib/configHealthView.ts'],
  'src/screens/Leds.svelte': ['src/components/leds', 'src/lib/ledsView.ts'],
  'src/screens/Segments.svelte': ['src/components/segments', 'src/lib/segmentsView.ts', 'src/lib/segmentsRun.ts'],
  'src/components/SegmentWizard.svelte': [
    'src/components/segmentWizard',
    'src/lib/segmentWizard.ts',
    'src/lib/segmentWizardRun.ts'
  ]
};

function readPart(root: string, rel: string): string[] {
  const abs = join(root, rel);
  if (!statSync(abs).isDirectory()) return [readFileSync(abs, 'utf8')];
  return readdirSync(abs)
    .filter((f) => f.endsWith('.svelte'))
    .sort()
    .map((f) => readFileSync(join(abs, f), 'utf8'));
}

export function readSource(rel: string): string {
  const root = process.cwd();
  const main = readFileSync(join(root, rel), 'utf8');
  const parts = (SPLIT_PARTS[rel] ?? []).flatMap((p) => readPart(root, p));
  return untr([main, ...parts].join('\n'));
}

/** One file as written, with its i18n calls read back as the text they render (see {@link untr}). */
export function readUi(rel: string): string {
  return untr(readFileSync(join(process.cwd(), rel), 'utf8'));
}

/** Reads a single-quoted JS string at `i` (which points at the quote). Returns [value, index after it]. */
function readStr(src: string, i: number): [string, number] {
  let out = '';
  let j = i + 1;
  while (j < src.length && src[j] !== "'") {
    if (src[j] === '\\') {
      const c = src[j + 1];
      if (c === 'n') out += '\n';
      else if (c === 'u') {
        out += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16));
        j += 4;
      } else out += c;
      j += 2;
    } else out += src[j++];
  }
  return [out, j + 1];
}

/** `{ a, b: x.y }` at `i` → map name → expression, and the index after the closing brace. */
function readVars(src: string, i: number): [Map<string, string>, number] {
  let depth = 0;
  let j = i;
  let quote = '';
  for (; j < src.length; j++) {
    const c = src[j];
    if (quote) {
      if (c === '\\') j++;
      else if (c === quote) quote = '';
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') {
      depth--;
      if (depth === 0) break;
    }
  }
  const body = src.slice(i + 1, j);
  const vars = new Map<string, string>();
  let part = '';
  let d = 0;
  quote = '';
  const flush = () => {
    const p = part.trim();
    if (p) {
      const k = p.indexOf(':');
      const name = (k === -1 ? p : p.slice(0, k)).trim();
      vars.set(name, k === -1 ? name : p.slice(k + 1).trim());
    }
    part = '';
  };
  for (let k = 0; k < body.length; k++) {
    const c = body[k]!;
    if (quote) {
      if (c === '\\') part += c + (body[++k] ?? '');
      else {
        if (c === quote) quote = '';
        part += c;
      }
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    if ('{(['.includes(c)) d++;
    if ('})]'.includes(c)) d--;
    if (c === ',' && d === 0) flush();
    else part += c;
  }
  flush();
  return [vars, j + 1];
}

/**
 * Phase 5 (U-X7) routed UI text through `tr('key', 'English', { vars })`. Source-scan tests assert the
 * visible copy, so read it back in its original form: `{tr(…)}` → `English {expr}`, `attr={tr(…)}` →
 * `attr="English"`, and a `tr(…)` inside an expression → `'English'`.
 */
export function untr(src: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const k = src.indexOf("tr('", i);
    if (k === -1) break;
    if (/[\w$.]/.test(src[k - 1] ?? '')) {
      out += src.slice(i, k + 4);
      i = k + 4;
      continue;
    }
    const [, afterKey] = readStr(src, k + 3);
    if (src.slice(afterKey, afterKey + 3) !== ", '") {
      out += src.slice(i, k + 4);
      i = k + 4;
      continue;
    }
    let [en, j] = readStr(src, afterKey + 2);
    if (src.slice(j, j + 3) === ', {') {
      const [vars, after] = readVars(src, j + 2);
      for (const [name, expr] of vars) en = en.split(`{${name}}`).join(`{${expr}}`);
      j = after;
    }
    if (src[j] !== ')') {
      out += src.slice(i, k + 4);
      i = k + 4;
      continue;
    }
    j++;
    const before = src.slice(i, k);
    if (before.endsWith('={') && src[j] === '}') {
      out += before.slice(0, -2) + '="' + en + '"';
      j++;
    } else if (before.endsWith('{') && src[j] === '}') {
      out += before.slice(0, -1) + en;
      j++;
    } else out += before + "'" + en + "'";
    i = j;
  }
  return out + src.slice(i);
}
