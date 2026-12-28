<script lang="ts">
  import Icon from './Icon.svelte';
  import { tr } from '../lib/i18n';
  // The one "this is the Gateway's job" panel shown on an Adopted AP (see nav.GATEWAY_ONLY_PAGES / GATEWAY_ONLY_TABS).
  import { pageMeta } from '../lib/stores';
  import { meshMembership, gatewayFluxUrl } from '../lib/meshMembership';

  interface Props {
    reason: string;
    /** false inside a page tab, where the page already shows its own title. */
    head?: boolean;
  }

  let { reason, head = true }: Props = $props();
  let gwUrl = $derived(gatewayFluxUrl($meshMembership.gatewayIp, location.protocol));
</script>

{#if head}
  <div class="page-head"><div><h1>{$pageMeta.title}</h1></div></div>
{/if}
<div class="panel u-max-w-720">
  <div class="panel-b">
    <p class="u-m-0-0-6"><span class="statechip st-ok">{tr('common.managedByGateway', 'Managed by Gateway')}</span></p>
    <p class="u-m-8-0-14">{reason}</p>
    {#if gwUrl}
      <a class="btn primary" href={gwUrl} target="_blank" rel="noopener">{tr('managedByGateway.openGatewayLink', 'Open the Gateway ({gatewayIp})', { gatewayIp: $meshMembership.gatewayIp })} <Icon name="i-external" size={14} /></a>
    {/if}
  </div>
</div>
