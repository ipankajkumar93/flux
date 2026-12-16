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
  'src/components/overview/OverviewDetail.svelte': ['src/components/overview/OverviewDetailBeacon.svelte', 'src/lib/overview.ts'],
  'src/screens/Wireless.svelte': ['src/components/wireless', 'src/lib/wirelessView.ts', 'src/lib/wirelessRun.ts'],
  'src/screens/Lan.svelte': ['src/components/lan', 'src/lib/lanView.ts', 'src/lib/lanRun.ts'],
  'src/screens/Devices.svelte': ['src/components/devices', 'src/lib/devicesView.ts', 'src/lib/devicesRun.ts'],
  'src/screens/Software.svelte': ['src/components/software', 'src/lib/softwareView.ts'],
  'src/components/DeviceDrawer.svelte': ['src/components/drawer', 'src/lib/deviceDrawer.ts'],
  'src/screens/SpeedUptime.svelte': ['src/components/speed', 'src/lib/speedUptimeView.ts'],
  'src/screens/ParentalControls.svelte': ['src/components/parental', 'src/lib/parentalView.ts'],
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
  return [main, ...parts].join('\n');
}
