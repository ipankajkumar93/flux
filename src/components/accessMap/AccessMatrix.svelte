<script lang="ts">
  // Access Map overview: one row per source, one column per destination, an outcome chip per cell.
  // Clicking a zone row (or any of its cells) opens that zone below.
  import { tr } from '../../lib/i18n';
  import Icon from '../Icon.svelte';
  import { INTERNET, type AccessMap } from '../../lib/accessMap';
  import {
    accessMatrix,
    cellLabel,
    endpointIcon,
    endpointLabel,
    outcome,
    outcomeLabel,
    OUTCOME_CHIP,
    OUTCOME_ICON
  } from '../../lib/accessMapView';

  let { map, selected, onselect }: { map: AccessMap; selected: string; onselect: (zone: string) => void } = $props();

  const m = $derived(accessMatrix(map));
</script>

<div class="am-scroll" role="region" aria-label={tr('accessmap.gridTitle', 'Who can reach what')} tabindex="-1">
  <table class="am-grid">
    <thead>
      <tr>
        <th scope="col" class="am-corner">
          <span class="hint">{tr('accessmap.fromTo', 'From ↓ · To →')}</span>
        </th>
        {#each m.cols as c (c)}
          <th scope="col">
            <span class="am-ep"><Icon name={endpointIcon(c)} size={14} />{endpointLabel(c)}</span>
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each m.rows as r (r.from)}
        <tr class:am-sel={r.from === selected}>
          <th scope="row">
            {#if r.from === INTERNET}
              <span class="am-ep"><Icon name={endpointIcon(r.from)} size={14} />{endpointLabel(r.from)}</span>
            {:else}
              <button
                type="button"
                class="am-rowbtn"
                aria-pressed={r.from === selected}
                onclick={() => onselect(r.from)}
              >
                <Icon name={endpointIcon(r.from)} size={14} />{endpointLabel(r.from)}
              </button>
            {/if}
          </th>
          {#each r.cells as c (c.to)}
            <td>
              {#if c.path}
                {@const o = outcome(c.path)}
                <span class="statechip {OUTCOME_CHIP[o]}" title={cellLabel(c)} aria-label={cellLabel(c)}>
                  <Icon name={OUTCOME_ICON[o]} size={12} />{outcomeLabel(o)}
                </span>
              {:else}
                <span class="am-na" aria-label={cellLabel(c)}>—</span>
              {/if}
            </td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>

<style>
  .am-scroll {
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    /* The fixed first column has a solid background: clip it to the card's rounded corners. */
    border-radius: 0 0 calc(var(--radius) - 1px) calc(var(--radius) - 1px);
  }
  .am-grid {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    font-size: 13.5px;
  }
  .am-grid th,
  .am-grid td {
    padding: 10px 12px;
    text-align: left;
    white-space: nowrap;
    border-bottom: 1px solid var(--line-soft);
  }
  .am-grid thead th {
    font-weight: 600;
    color: var(--ink-dim);
    background: var(--panel-2);
  }
  .am-grid tbody tr:last-child th,
  .am-grid tbody tr:last-child td {
    border-bottom: 0;
  }
  .am-grid tbody th {
    font-weight: 600;
  }
  /* the source column stays visible while the grid scrolls sideways on small screens */
  .am-grid th:first-child {
    position: sticky;
    left: 0;
    z-index: 1;
    background: var(--panel);
    box-shadow: 1px 0 0 var(--line-soft);
  }
  .am-grid thead th:first-child {
    background: var(--panel-2);
  }
  /* The chosen zone: the whole row, its fixed first cell included. */
  .am-grid .am-sel th:first-child,
  .am-sel td {
    background: color-mix(in srgb, var(--accent) 7%, var(--panel));
  }
  .am-corner {
    min-width: 120px;
  }
  .am-ep {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .am-rowbtn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 4px 10px;
    margin: -4px -10px;
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--accent);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .am-rowbtn:hover {
    background: var(--hover-bg);
  }
  .am-rowbtn[aria-pressed='true'] {
    color: var(--ink);
  }
  .am-na {
    color: var(--muted);
  }
</style>
