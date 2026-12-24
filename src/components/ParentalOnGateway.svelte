<script lang="ts">
  // HW-57: shown on a Monitored AP whose own DHCP is off (meshMembership.monitoredDhcpOff). It only
  // passes its devices' traffic on to the Gateway, so parental rules set here (pause, block, schedule,
  // bandwidth limit) would not apply: new rules are disabled and this note links to the Gateway.
  import { tr } from '../lib/i18n';
  import Icon from './Icon.svelte';
  import { meshMembership, gatewayFluxUrl } from '../lib/meshMembership';

  const gwIp = $derived($meshMembership.gatewayIp);
  const gwUrl = $derived(gatewayFluxUrl(gwIp, location.protocol));
</script>

<div class="caution parental-gw" role="note">
  <Icon name="i-info" size={16} />
  <div>
    <b>{tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.')}</b>
    {tr(
      'parentalOnGateway.why',
      'This access point hands out no addresses and passes its devices’ traffic on to the Gateway, so a pause, block, schedule or speed limit set here would not take effect. Rules already here can still be turned off or removed.'
    )}
    {#if gwUrl}
      <a href={gwUrl} target="_blank" rel="noopener">{tr('parentalOnGateway.open', 'Open the Gateway ({gatewayIp}) ↗', { gatewayIp: gwIp })}</a>
    {/if}
  </div>
</div>

<style>
  .parental-gw a {
    white-space: nowrap;
    font-weight: 600;
  }
</style>
