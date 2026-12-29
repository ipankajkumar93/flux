<script lang="ts">
  import { tr } from '../lib/i18n';
  // Shown for a route that does not exist (old bookmark, mistyped link, removed page).
  import { go } from '../lib/stores';
  interface Props {
    id: string;
    title: string;
  }

  let { id, title }: Props = $props();
</script>

<div class="page-head">
  <div>
    <h1>{title && title !== 'Flux' ? title : tr('placeholder.pageNotFound', 'Page not found')}</h1>
    <p>{tr('placeholder.thisPageDoesNotExist', 'This page does not exist in this version of Flux.')}</p>
  </div>
</div>

<div class="panel">
  <div class="panel-b u-p-36 u-text-center">
    <p class="u-m-0-0-14 u-c-muted">{tr('placeholder.theLink', 'The link')} <code>#{id}</code> {tr('placeholder.mayBeFromAnOlder', 'may be from an older bookmark.')}</p>
    <button type="button" class="btn primary" onclick={() => go('overview')}>{tr('placeholder.goToOverview', 'Go to Overview')}</button>
  </div>
</div>
