<script lang="ts">
  // Shown on an Adopted AP instead of the static-address actions (Add static device, Make static,
  // Reserve, the drawer's Static IP): its DHCP is off, so static addresses are set on the Gateway
  // (meshMembership.staticLeasePlace).
  import { tr } from '../lib/i18n';
  import { meshMembership, gatewayFluxUrl } from '../lib/meshMembership';

  interface Props {
    /** A table cell: "On the Gateway ›", with the full sentence as the accessible name. */
    short?: boolean;
  }
  let { short = false }: Props = $props();

  const gwUrl = $derived(gatewayFluxUrl($meshMembership.gatewayIp, location.protocol));
  const full = $derived(
    gwUrl
      ? tr('staticOnGateway.setOnTheGateway', 'Static addresses are set on the Gateway ({gatewayIp}) ›', {
          gatewayIp: $meshMembership.gatewayIp
        })
      : tr('staticOnGateway.setOnTheGatewayNoIp', 'Static addresses are set on the Gateway.')
  );
</script>

{#if gwUrl}
  <a class="hint" href={gwUrl} target="_blank" rel="noopener" aria-label={short ? full : undefined}>
    {short ? tr('staticOnGateway.onTheGateway', 'On the Gateway ›') : full}
  </a>
{:else}
  <span class="hint">{full}</span>
{/if}
