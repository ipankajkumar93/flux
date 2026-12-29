<script lang="ts">
  import Facts from './Facts.svelte';
  import { tr } from '../lib/i18n';
  // "IP & DHCP range" row for one Wi-Fi network: shared by Main Wi-Fi and Beacons > Manage > Wi-Fi
  // (the node's own interface and DHCP pool, read from that node).
  import Help from './Help.svelte';
  import type { NetworkRangeSummary } from '../lib/net';
  import { subnetParts } from '../lib/validate';
  import { prefixToMask } from '../lib/validate';

  interface Props {
    network?: string;
    info?: NetworkRangeSummary | undefined;
  }

  let { network = 'lan', info = undefined }: Props = $props();
  const subnet = $derived(info ? subnetParts(info.ip, prefixToMask(info.prefix)) : null);
</script>

<div class="form-row">
  <div class="lbl">{tr('ipDhcpRow.ipDhcpRange', 'IP & DHCP range')}<Help text={tr('ipDhcpRow.theRouterInterfaceAndIpv4', 'The router interface and IPv4 address pool assigned to devices connecting to this Wi-Fi network.')} /></div>
  <div class="ctl">
    <Facts>
      <dt>{tr('common.routerAddress', 'Router address')}</dt>
      {#if info}
        <dd>{info.ip}/{info.prefix}<small>{network}</small></dd>
        <dt>{tr('common.subnet', 'Subnet')}</dt>
        <dd>{subnet?.net || '—'}{#if subnet?.range}<small>{subnet.range}</small>{/if}</dd>
        {#if info.dhcpRange}
          <dt>{tr('common.dhcpPool', 'DHCP pool')}</dt>
          <dd>{info.dhcpRange}</dd>
        {/if}
      {:else}
        <dd class="quiet">{tr('ipDhcpRow.interfaceAddressUnavailable', 'Interface address unavailable')}<small>{network}</small></dd>
      {/if}
    </Facts>
  </div>
</div>
