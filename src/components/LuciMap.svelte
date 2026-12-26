<script lang="ts">
  import { tr } from '../lib/i18n';
  interface Props {
    rows?: { what: string; luci: string; config?: string }[];
    maxWidth?: string;
    summary?: string;
  }

  let { rows = [], maxWidth = '780px', summary = 'Where to verify in LuCI' }: Props = $props();
</script>

{#if rows.length}
  <details class="adv" style={maxWidth ? `max-width:${maxWidth}` : undefined}>
    <summary>{summary}</summary>
    <div class="advb luci-map">
      <div class="luci-intro">
        {tr('luciMap.modifyingAddingOrDeletingSettings', 'Modifying, adding, or deleting settings on this page updates the following LuCI sections:')}
      </div>
      {#each rows as row, ki (ki)}
        <div class="luci-row">
          <div class="luci-what">{row.what}</div>
          <div class="luci-dest">
            <span class="luci-path">{row.luci}</span>
            {#if row.config}<code class="mono luci-cfg">{row.config}</code>{/if}
          </div>
        </div>
      {/each}
    </div>
  </details>
{/if}
<!-- Styles live in app.css (.luci-map …) so the Mesh plugin can render the same section. -->
