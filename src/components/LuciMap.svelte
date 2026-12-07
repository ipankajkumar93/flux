<script lang="ts">
  export let rows: { what: string; luci: string; config?: string }[] = [];
  export let maxWidth = '780px';
  export let summary = 'Where to verify in LuCI';
</script>

{#if rows.length}
  <details class="adv" style={maxWidth ? `max-width:${maxWidth};margin-top:16px` : 'margin-top:16px'}>
    <summary>{summary}</summary>
    <div class="advb luci-map">
      <div class="luci-intro">
        Modifying, adding, or deleting settings on this page updates the following LuCI sections:
      </div>
      {#each rows as row}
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

<style>
  .luci-map {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .luci-intro {
    font-size: 13px;
    opacity: 0.78;
    margin-bottom: 2px;
  }
  .luci-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 6px 14px;
    padding-top: 6px;
    border-top: 1px solid rgba(128, 128, 128, 0.16);
  }
  .luci-what {
    font-weight: 500;
    font-size: 13.5px;
  }
  .luci-dest {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px 10px;
  }
  .luci-path {
    font-size: 13.5px;
    font-weight: 600;
  }
  .luci-cfg {
    font-size: 12px;
    opacity: 0.72;
  }
</style>
