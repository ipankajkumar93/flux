<script lang="ts">
  import { tr } from '../../lib/i18n';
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
    <h2>{tr('guestIpPanel.ipDhcpRange', 'IP & DHCP range')}</h2>
    <Help text={tr('guestIpPanel.routerAddressIpv4SubnetAnd', 'Router address, IPv4 subnet, and DHCP pool assigned to devices connecting to Guest Wi-Fi.')} />
    <span class="sub mono">{tr('guestIpPanel.guest', 'guest')}</span>
  </div>
  <div class="panel-b">
    <div class="ro-box" style="width:100%">
      <div class="ro-row">
        <span class="ro-tag">{tr('common.routerAddress', 'Router address')}</span>
        <span class="ro-val mono">{subnetIp ? `${subnetIp}/${maskToPrefix(netmask)}` : '—'}</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">{tr('common.subnet', 'Subnet')}</span>
        <span class="ro-val mono">{formatSubnetRange(subnetIp, netmask) || '—'}</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">{tr('common.dhcpPool', 'DHCP pool')}</span>
        {#if dhcpDisabled}
          <span class="ro-sub">{tr('common.disabled', 'Disabled')}</span>
        {:else}
          <span class="ro-val mono">{formatDhcpPoolRange(subnetIp, netmask, dhcpStart, dhcpLimit) || '—'}</span>
        {/if}
      </div>
    </div>
  </div>
</div>
