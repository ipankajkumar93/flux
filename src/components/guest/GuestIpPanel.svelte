<script lang="ts">
  // Read-only guest addressing: router address, subnet and DHCP pool.
  import { formatDhcpPoolRange, formatSubnetRange, maskToPrefix } from '../../lib/validate';
  import Help from '../Help.svelte';

  interface Props {
    subnetIp: string;
    netmask: string;
    dhcpStart: string;
    dhcpLimit: string;
    dhcpDisabled: boolean;
  }
  let { subnetIp, netmask, dhcpStart, dhcpLimit, dhcpDisabled }: Props = $props();
</script>

<div class="panel" style="max-width:720px;margin-top:18px">
  <div class="panel-h">
    <h2>IP &amp; DHCP range</h2>
    <Help text="Router address, IPv4 subnet, and DHCP pool assigned to devices connecting to Guest Wi-Fi." />
    <span class="sub mono">guest</span>
  </div>
  <div class="panel-b">
    <div class="ro-box" style="width:100%">
      <div class="ro-row">
        <span class="ro-tag">Router address</span>
        <span class="ro-val mono">{subnetIp ? `${subnetIp}/${maskToPrefix(netmask)}` : '—'}</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Subnet</span>
        <span class="ro-val mono">{formatSubnetRange(subnetIp, netmask) || '—'}</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">DHCP pool</span>
        {#if dhcpDisabled}
          <span class="ro-sub">Disabled</span>
        {:else}
          <span class="ro-val mono">{formatDhcpPoolRange(subnetIp, netmask, dhcpStart, dhcpLimit) || '—'}</span>
        {/if}
      </div>
    </div>
  </div>
</div>
