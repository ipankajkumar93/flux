<script lang="ts">
  // One Change History entry (U-TD2): time, source, user, page, configs; diff + undo for admins.
  import { tr } from '../../lib/i18n';
  import { historyPageLabel, type HistoryDetail, type HistoryEntry } from '../../lib/changeHistory';
  import HistoryDiff from './HistoryDiff.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    entry: HistoryEntry;
    readOnly: boolean;
    expanded: boolean;
    detail: HistoryDetail | undefined;
    detailLoading: boolean;
    detailError: string;
    onToggle: () => void;
    onUndo: () => void;
  }
  let { entry, readOnly, expanded, detail, detailLoading, detailError, onToggle, onUndo }: Props = $props();

  function formatTime(ts: number): string {
    if (!ts) return tr('history.unknownTime', 'Unknown time');
    try {
      return new Date(ts * 1000).toLocaleString();
    } catch {
      return String(ts);
    }
  }
  const by = $derived([entry.user, historyPageLabel(entry.page)].filter(Boolean).join(' · '));
</script>

<div class="ch-item">
  <div class="ch-row">
    <div class="ch-meta">
      <div class="ch-top">
        <span class="ch-time">{formatTime(entry.ts)}</span>
        <span class="statechip {entry.kind === 'outside' ? 'st-sched' : 'st-gw'}">
          {entry.kind === 'outside' ? tr('history.kindOutside', 'Outside Flux') : tr('history.kindFlux', 'Flux')}
        </span>
        {#if by}<span class="ch-sub-txt">{by}</span>{/if}
      </div>
      <div class="ch-cfgs">
        {#each entry.configs as cfg (cfg)}
          <span class="cnt-pill mono">{cfg}</span>
        {/each}
      </div>
    </div>
    {#if !readOnly}
      <div class="ch-actions">
        <button class="btn sm" type="button" aria-expanded={expanded} onclick={onToggle}>
          {expanded ? tr('history.hideDiff', 'Hide diff') : tr('history.viewDiff', 'View diff')}
        </button>
        <button class="btn sm warn" type="button" onclick={onUndo}>{tr('history.undo', 'Undo')}</button>
      </div>
    {/if}
  </div>

  {#if !readOnly && expanded}
    {#if detailLoading}
      <Loading at="history-change" line />
    {:else if detailError}
      <p class="ch-err ch-sub" role="alert">{detailError}</p>
    {:else if detail}
      <HistoryDiff {detail} />
    {/if}
  {/if}
</div>

<style>
  .ch-item {
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 12px 14px;
    background: var(--panel);
  }
  .ch-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .ch-meta {
    display: grid;
    gap: 6px;
    min-width: 0;
    flex: 1 1 240px;
  }
  .ch-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .ch-time {
    font-weight: 600;
    font-size: 13.5px;
    color: var(--ink);
  }
  .ch-sub-txt {
    font-size: 12.5px;
    color: var(--ink-dim);
  }
  .ch-cfgs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .ch-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    flex: 0 0 auto;
  }
  .ch-sub {
    margin: 10px 0 0;
  }
  .ch-err {
    color: var(--crit-text);
  }
</style>
