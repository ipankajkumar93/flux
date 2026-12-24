<script lang="ts">
  import { tr } from '../lib/i18n';
  // The one "this is the Gateway's job" panel shown on an Adopted AP (see nav.GATEWAY_ONLY_PAGES / GATEWAY_ONLY_TABS).
  import { pageMeta } from '../lib/stores';
  import { meshMembership, gatewayFluxUrl } from '../lib/meshMembership';

  export let reason: string;
  /** false inside a page tab, where the page already shows its own title. */
  export let head = true;
  $: gwUrl = gatewayFluxUrl($meshMembership.gatewayIp, location.protocol);
</script>

{#if head}
  <div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1></div></div>
{/if}
<div class="panel" style="max-width:720px">
  <div class="panel-b">
    <p style="margin:0 0 6px"><span class="statechip st-ok">{tr('common.managedByGateway', 'Managed by Gateway')}</span></p>
    <p style="margin:8px 0 14px">{reason}</p>
    {#if gwUrl}
      <a class="btn primary" href={gwUrl} target="_blank" rel="noopener">{tr('managedByGateway.openTheGateway', 'Open the Gateway ({gatewayIp}) ↗', { gatewayIp: $meshMembership.gatewayIp })}</a>
    {/if}
  </div>
</div>
