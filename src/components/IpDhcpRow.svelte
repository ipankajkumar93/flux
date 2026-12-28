<script lang="ts">
  import Facts from './Facts.svelte';
  import { tr } from '../lib/i18n';
  // "IP & DHCP range" row for one Wi-Fi network: shared by Main Wi-Fi and Beacons > Manage > Wi-Fi
  // (the node's own interface and DHCP pool, read from that node).
  import Help from './Help.svelte';
  import type { NetworkRangeSummary } from '../lib/net';

  interface Props {
    network?: string;
    info?: NetworkRangeSummary | undefined;
  }

  let { network = 'lan', info = undefined }: Props = $props();
</script>

<div class="form-row">
  <div class="lbl">{tr('ipDhcpRow.ipDhcpRange', 'IP & DHCP range')}<Help text={tr('ipDhcpRow.theRouterInterfaceAndIpv4', 'The router interface and IPv4 address pool assigned to devices connecting to this Wi-Fi network.')} /></div>
  <div class="ctl">
    <Facts wide>
      <dt>{network || tr('ipDhcpRow.lan', 'lan')}</dt>
        {#if info}
          <dd>{info.ip}/{info.prefix}</dd>
        {:else}
          <dd class="quiet">{tr('ipDhcpRow.interfaceAddressUnavailable', 'Interface address unavailable')}</dd>
        {/if}
      {#if info}
        <dt>{info.dhcpRange ? tr('ipDhcpRow.dhcpRange', 'DHCP range') : tr('common.subnet', 'Subnet')}</dt>
        <dd>{info.dhcpRange || info.subnetRange}</dd>
      {/if}
    </Facts>
  </div>
</div>
