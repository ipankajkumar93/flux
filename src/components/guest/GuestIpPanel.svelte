<script lang="ts">
  import Facts from '../Facts.svelte';
  import { tr } from '../../lib/i18n';
  // Read-only guest addressing: router address, subnet and DHCP pool.
  import { formatDhcpPoolRange, subnetParts, maskToPrefix } from '../../lib/validate';
  import Help from '../Help.svelte';

  interface Props {
    subnetIp: string;
    netmask: string;
    dhcpStart: string;
    dhcpLimit: string;
    dhcpDisabled: boolean;
  }
  let { subnetIp, netmask, dhcpStart, dhcpLimit, dhcpDisabled }: Props = $props();
  const subnet = $derived(subnetParts(subnetIp, netmask));
</script>

<div class="panel u-max-w-720 u-mt-18">
  <div class="panel-h">
    <h2>{tr('guestIpPanel.ipDhcpRange', 'IP & DHCP range')}</h2>
    <Help text={tr('guestIpPanel.routerAddressIpv4SubnetAnd', 'Router address, IPv4 subnet, and DHCP pool assigned to devices connecting to Guest Wi-Fi.')} />
    <span class="sub mono">{tr('guestIpPanel.guest', 'guest')}</span>
  </div>
  <div class="panel-b">
    <Facts>
      <dt>{tr('common.routerAddress', 'Router address')}</dt>
      <dd>{subnetIp ? `${subnetIp}/${maskToPrefix(netmask)}` : '—'}</dd>
      <dt>{tr('common.subnet', 'Subnet')}</dt>
      <dd>{subnet.net || '—'}{#if subnet.range}<small>{subnet.range}</small>{/if}</dd>
      <dt>{tr('common.dhcpPool', 'DHCP pool')}</dt>
        {#if dhcpDisabled}
          <dd class="quiet">{tr('common.disabled', 'Disabled')}</dd>
        {:else}
          <dd>{formatDhcpPoolRange(subnetIp, netmask, dhcpStart, dhcpLimit) || '—'}</dd>
        {/if}
    </Facts>
  </div>
</div>
