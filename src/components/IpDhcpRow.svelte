<script lang="ts">
  // "IP & DHCP range" row for one Wi-Fi network: shared by Main Wi-Fi and Beacons > Manage > Wi-Fi
  // (the node's own interface and DHCP pool, read from that node).
  import Help from './Help.svelte';
  import type { NetworkRangeSummary } from '../lib/net';

  export let network = 'lan';
  export let info: NetworkRangeSummary | undefined = undefined;
</script>

<div class="form-row">
  <div class="lbl">IP &amp; DHCP range<Help text="The router interface and IPv4 address pool assigned to devices connecting to this Wi-Fi network." /></div>
  <div class="ctl">
    <div class="ro-box">
      <div class="ro-row">
        <span class="ro-tag mono">{network || 'lan'}</span>
        {#if info}
          <span class="ro-val mono">{info.ip}/{info.prefix}</span>
        {:else}
          <span class="ro-sub">Interface address unavailable</span>
        {/if}
      </div>
      {#if info}
        <div class="ro-row">
          <span class="ro-tag">{info.dhcpRange ? 'DHCP range' : 'Subnet'}</span>
          <span class="ro-val mono">{info.dhcpRange || info.subnetRange}</span>
        </div>
      {/if}
    </div>
  </div>
</div>
