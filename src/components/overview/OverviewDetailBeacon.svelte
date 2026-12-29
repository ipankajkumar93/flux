<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Overview detail for a selected Beacon (Adopted or Monitored AP): mode, backhaul, devices, session.
  import Icon from '../Icon.svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';
  import Facts from '../Facts.svelte';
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
  <div class="u-min-w-0">
    <b>{node.name}</b>
    <div class="m mono">{node.ip}</div>
  </div>
</div>
<Facts divided>
  <dt>{tr('common.mode', 'Mode')}</dt>
  <dd>{node.mode === 'monitor' ? tr('common.monitoredAp', 'Monitored AP') : tr('common.adoptedAp', 'Adopted AP')}</dd>
  <dt>{tr('overviewDetailBeacon.backhaul', 'Backhaul')}</dt>
  <dd>{beaconBackhaulText(node, formatPortSpeed)}</dd>
  <dt>{tr('common.devices', 'Devices')}</dt>
  <dd>
    <PrivateNumbers text={node.clientCount} />
    {node.authenticated ? tr('overviewDetailBeacon.verifiedOnAp', 'verified on AP') : tr('overviewDetailBeacon.estimated', 'estimated')}
  </dd>
  <dt>{tr('overviewDetailBeacon.beaconSession', 'Beacon session')}</dt>
  <dd>{node.authenticated ? tr('overviewDetailBeacon.signedIn', 'Signed in') : tr('apSignIn.notSignedIn', 'Not signed in')}</dd>
</Facts>
<div class="u-flex u-gap-8 u-mt-16">
  <button
    class="btn primary u-flex-1 u-justify-center"
    onclick={() => {
      pendingManageBeaconIp.set(node.ip);
      go('beacons');
    }}
  >
    {tr('overviewDetailBeacon.manageBeacon', 'Manage Beacon')}
  </button>
  <button
    class="btn u-flex-1 u-justify-center"
    onclick={() => {
      pendingDevicesApFilter.set(node.ip);
      go('devices');
    }}
  >
    {tr('overviewDetailBeacon.viewDevices', 'View Devices')}
  </button>
</div>
