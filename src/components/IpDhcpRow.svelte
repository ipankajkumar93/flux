<script lang="ts">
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
    <div class="ro-box">
      <div class="ro-row">
        <span class="ro-tag mono">{network || tr('ipDhcpRow.lan', 'lan')}</span>
        {#if info}
          <span class="ro-val mono">{info.ip}/{info.prefix}</span>
        {:else}
          <span class="ro-sub">{tr('ipDhcpRow.interfaceAddressUnavailable', 'Interface address unavailable')}</span>
        {/if}
      </div>
      {#if info}
        <div class="ro-row">
          <span class="ro-tag">{info.dhcpRange ? tr('ipDhcpRow.dhcpRange', 'DHCP range') : tr('common.subnet', 'Subnet')}</span>
          <span class="ro-val mono">{info.dhcpRange || info.subnetRange}</span>
        </div>
      {/if}
    </div>
  </div>
</div>
