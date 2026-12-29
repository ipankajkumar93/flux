<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Devices → AP / Node and Connection filter pills (multi-select; "All" clears).
  import type { ApOption, ConnFilter, ConnOption } from '../../lib/devicesView';

  interface Props {
    showAp: boolean;
    showConn: boolean;
    apOpts: ApOption[];
    connOpts: ConnOption[];
    apFilters: string[];
    connFilters: Exclude<ConnFilter, 'all'>[];
    onToggleAp: (id: string) => void;
    onToggleConn: (id: ConnFilter) => void;
  }

  let { showAp, showConn, apOpts, connOpts, apFilters, connFilters, onToggleAp, onToggleConn }: Props = $props();

  const apSel = (id: string) => (id === 'all' ? apFilters.length === 0 : apFilters.includes(id));
  const connSel = (id: ConnFilter) => (id === 'all' ? connFilters.length === 0 : connFilters.includes(id));
</script>

{#if showAp}
  <div class="conn-bar" role="group" aria-label={tr('deviceFilterBars.filterByApNode', 'Filter by AP / Node')}>
    <span class="conn-lbl">{tr('common.apNode', 'AP / Node')}</span>
    <div class="conn-pills">
      {#each apOpts as opt (opt.id)}
        <button
          type="button"
          class="conn-pill {opt.cls || ''}"
          class:active={apSel(opt.id)}
          aria-pressed={apSel(opt.id)}
          onclick={() => onToggleAp(opt.id)}
        >
          <span>{opt.label}</span>
          <span class="ccnt" data-private-always>{opt.count}</span>
        </button>
      {/each}
    </div>
  </div>
{/if}
{#if showConn}
  <div class="conn-bar" role="group" aria-label={tr('deviceFilterBars.filterByConnection', 'Filter by connection')}>
    <span class="conn-lbl">{tr('common.connection', 'Connection')}</span>
    <div class="conn-pills">
      {#each connOpts as opt (opt.id)}
        <button
          type="button"
          class="conn-pill"
          class:active={connSel(opt.id)}
          aria-pressed={connSel(opt.id)}
          onclick={() => onToggleConn(opt.id)}
        >
          {#if opt.dot}<i class="cdot" style="background:{opt.dot}" aria-hidden="true"></i>{/if}
          <span>{opt.label}</span>
          <span class="ccnt" data-private-always>{opt.count}</span>
        </button>
      {/each}
    </div>
  </div>
{/if}

<style>
  .conn-bar {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding: 11px 20px;
    border-bottom: 1px solid var(--line-soft);
    background: color-mix(in srgb, var(--panel-2) 45%, var(--panel));
  }
  .conn-lbl {
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0.8px;
    text-transform: uppercase;
    color: var(--muted);
  }
  .conn-pills {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
  }
  .conn-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 30px;
    padding: 0 12px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink-dim);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: 0.14s;
  }
  .conn-pill:hover:not(.active) {
    background: var(--hover-bg);
    border-color: var(--accent);
    color: var(--hover-ink);
  }
  .conn-pill.active {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--accent-deep);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  :global(:root[data-theme='dark']) .conn-pill.active {
    color: var(--hover-ink);
  }
  /* Router-kind pills share the badge colours (app.css --node-*, set via the node-* class). */
  .conn-pill[class*='node-'] {
    border-color: var(--nb);
  }
  .conn-pill[class*='node-']:hover:not(.active) {
    border-color: var(--nb);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--nb) 35%, transparent);
  }
  .conn-pill[class*='node-'].active {
    background: color-mix(in srgb, var(--nb) 14%, var(--panel));
    border-color: var(--nb);
    color: color-mix(in srgb, var(--nb) 78%, var(--ink));
    box-shadow: inset 0 0 0 1px var(--nb);
  }
  .conn-pill:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .cdot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex: 0 0 auto;
  }
  .ccnt {
    font-size: 11.5px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .conn-pill.active .ccnt {
    color: inherit;
  }
</style>
