<script lang="ts">
  import { tr } from '../lib/i18n';
  // Shown for a route that does not exist (old bookmark, mistyped link, removed page).
  import { go } from '../lib/stores';
  export let id: string;
  export let title: string;
</script>

<div class="page-head">
  <div>
    <h1>{title && title !== 'Flux' ? title : tr('placeholder.pageNotFound', 'Page not found')}</h1>
    <p>{tr('placeholder.thisPageDoesNotExist', 'This page does not exist in this version of Flux.')}</p>
  </div>
</div>

<div class="panel">
  <div class="panel-b" style="padding:36px;text-align:center">
    <p style="margin:0 0 14px;color:var(--muted)">{tr('placeholder.theLink', 'The link')} <code>#{id}</code> {tr('placeholder.mayBeFromAnOlder', 'may be from an older bookmark.')}</p>
    <button type="button" class="btn primary" on:click={() => go('map')}>{tr('placeholder.goToOverview', 'Go to Overview')}</button>
  </div>
</div>
