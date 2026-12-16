<script lang="ts">
  // Multi-select of netdev trigger modes (link speeds, duplex, TX/RX). The page closes it on an outside
  // click (anything not inside .mode-dd) or Escape.
  import { formatModeSummary } from '../../lib/ledsView';
  import { NETDEV_MODE_OPTIONS, type NetdevMode } from '../../lib/system';

  interface Props {
    modes: NetdevMode[];
    open: boolean;
    disabled?: boolean;
    groupLabel: string;
    onToggleOpen: () => void;
    onToggle: (m: NetdevMode) => void;
  }
  let { modes, open, disabled = false, groupLabel, onToggleOpen, onToggle }: Props = $props();
</script>

<div class="mode-dd">
  <button type="button" class="mode-btn" {disabled} aria-expanded={open} onclick={onToggleOpen}>
    <span class:muted={!modes.length}>{formatModeSummary(modes)}</span>
    <span aria-hidden="true">▾</span>
  </button>
  {#if open}
    <div class="mode-pop" role="group" aria-label={groupLabel}>
      {#each NETDEV_MODE_OPTIONS as m (m.value)}
        <label class="mode-opt">
          <input type="checkbox" checked={modes.includes(m.value)} onchange={() => onToggle(m.value)} {disabled} />
          <span>{m.label}</span>
        </label>
      {/each}
    </div>
  {/if}
</div>

<style>
  .mode-dd {
    position: relative;
    width: min(280px, 100%);
    min-width: 0;
  }
  .mode-btn {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--ink);
    border-radius: 10px;
    padding: 10px 12px;
    font-size: 14px;
    font-family: inherit;
    cursor: pointer;
    text-align: left;
  }
  .mode-btn:focus-visible {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .mode-btn:disabled {
    background: var(--panel-2);
    color: var(--muted);
    cursor: not-allowed;
    opacity: 0.75;
  }
  .mode-btn .muted {
    color: var(--muted);
  }
  .mode-pop {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    right: 0;
    z-index: 40;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: var(--shadow);
    padding: 6px;
    max-height: 280px;
    overflow-y: auto;
    display: grid;
    gap: 2px;
  }
  .mode-opt {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 7px 9px;
    border-radius: 7px;
    font-size: 13.5px;
    cursor: pointer;
    color: var(--ink);
  }
  .mode-opt:hover {
    background: var(--hover-bg);
    color: var(--hover-ink);
  }
  .mode-opt input {
    accent-color: var(--accent);
    margin: 0;
  }
</style>
