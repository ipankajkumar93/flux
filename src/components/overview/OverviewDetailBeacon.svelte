<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Overview detail for a selected Beacon (Adopted or Monitored AP): mode, backhaul, devices, session.
  import Icon from '../Icon.svelte';
  import { formatPortSpeed } from '../../lib/net';
  import type { FleetBeaconNode } from '../../lib/fleet';
  import { beaconBackhaulText } from '../../lib/overview';
  import { go, pendingDevicesApFilter, pendingManageBeaconIp } from '../../lib/stores';

  interface Props {
    node: FleetBeaconNode;
  }
  let { node }: Props = $props();
</script>

<div class="big">
  <div class="devicon"><Icon name="d-router" size={24} /></div>
  <div style="min-width:0">
    <b>{node.name}</b>
    <div class="m mono">{node.ip}</div>
  </div>
</div>
<div class="ro-box" style="width:100%">
  <div class="ro-row">
    <span class="ro-tag">{tr('common.mode', 'Mode')}</span><span class="ro-val">
      {node.mode === 'monitor' ? tr('common.monitoredAp', 'Monitored AP') : tr('common.adoptedAp', 'Adopted AP')}
    </span>
  </div>
  <div class="ro-row">
    <span class="ro-tag">{tr('overviewDetailBeacon.backhaul', 'Backhaul')}</span><span class="ro-val">{beaconBackhaulText(node, formatPortSpeed)}</span>
  </div>
  <div class="ro-row">
    <span class="ro-tag">{tr('common.devices', 'Devices')}</span><span class="ro-val mono">
      {node.clientCount}
      {node.authenticated ? tr('overviewDetailBeacon.verifiedOnAp', 'verified on AP') : tr('overviewDetailBeacon.estimated', 'estimated')}
    </span>
  </div>
  <div class="ro-row">
    <span class="ro-tag">{tr('overviewDetailBeacon.beaconSession', 'Beacon session')}</span><span class="ro-val">
      {node.authenticated ? tr('overviewDetailBeacon.signedIn', 'Signed in') : tr('overviewDetailBeacon.notSignedIn', 'Not signed in')}
    </span>
  </div>
</div>
<div style="display:flex;gap:8px;margin-top:12px">
  <button
    class="btn primary"
    style="flex:1;justify-content:center"
    onclick={() => {
      pendingManageBeaconIp.set(node.ip);
      go('beacons');
    }}
  >
    {tr('overviewDetailBeacon.manageBeacon', 'Manage Beacon')}
  </button>
  <button
    class="btn"
    style="flex:1;justify-content:center"
    onclick={() => {
      pendingDevicesApFilter.set(node.ip);
      go('devices');
    }}
  >
    {tr('overviewDetailBeacon.viewDevices', 'View Devices')}
  </button>
</div>
