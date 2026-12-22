<script lang="ts">
  // Change History screen (U-TD2, TO_DO item 2).
  // Lists confirmed Flux changes and outside-Flux edits (LuCI/SSH). Read-only users see metadata only.
  import { onMount } from 'svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta, session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { errorText } from '../lib/errors';
  import { fetchPendingDiffs } from '../lib/uciTx';
  import {
    getHistoryDetail,
    laterChangesTouching,
    listHistory,
    riskyUndoConfigs,
    undoEntry,
    type HistoryDetail,
    type HistoryEntry
  } from '../lib/changeHistory';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Modal from '../components/Modal.svelte';
  import HistoryItem from '../components/history/HistoryItem.svelte';

  let entries = $state<HistoryEntry[]>([]);
  let loading = $state(true);
  let error = $state('');
  let unsupported = $state(false);

  let expandedId = $state('');
  let detailCache = $state<Record<string, HistoryDetail>>({});
  let detailLoading = $state('');
  let detailError = $state<Record<string, string>>({});

  let undoTarget = $state<HistoryEntry | null>(null);
  let undoBusy = $state(false);

  const readOnly = $derived($session.readOnly === true);
  const newestFirst = $derived([...entries].sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id)));

  function isNotFound(e: unknown): boolean {
    const code = (e as { code?: unknown } | null)?.code;
    const msg = e instanceof Error ? e.message : String(e ?? '');
    return code === 'NOT_FOUND' || code === 4 || /not found|method not found/i.test(msg);
  }

  async function load() {
    loading = true;
    error = '';
    unsupported = false;
    try {
      entries = await listHistory();
    } catch (e) {
      if (isNotFound(e)) {
        unsupported = true;
        entries = [];
      } else {
        error = errorText(e, tr('history.loadFailed', 'Could not load change history from the router.'));
      }
    } finally {
      loading = false;
    }
  }
  onMount(load);

  async function toggleEntry(entry: HistoryEntry) {
    if (readOnly) return;
    if (expandedId === entry.id) {
      expandedId = '';
      return;
    }
    expandedId = entry.id;
    if (detailCache[entry.id]) return;
    detailLoading = entry.id;
    const { [entry.id]: _old, ...rest } = detailError;
    detailError = rest;
    try {
      const detail = await getHistoryDetail(entry.id);
      detailCache = { ...detailCache, [entry.id]: detail };
    } catch (e) {
      detailError = {
        ...detailError,
        [entry.id]: errorText(e, tr('history.detailFailed', 'Could not read this history entry.'))
      };
    } finally {
      if (detailLoading === entry.id) detailLoading = '';
    }
  }

  /** Undo stages on top of whatever is staged: refuse while unapplied edits exist, so they never mix. */
  async function openUndo(entry: HistoryEntry) {
    if (readOnly) return;
    try {
      const pending = await fetchPendingDiffs();
      if (pending.length) {
        toast(
          tr('history.undoStagedFirst', 'Apply or discard the changes waiting in the Changes Bar first, then undo.'),
          'warning'
        );
        return;
      }
    } catch (e) {
      toast(errorText(e, tr('history.undoCheckFailed', 'Could not check for staged changes. Try again.')), 'error');
      return;
    }
    undoTarget = entry;
  }

  async function confirmUndo() {
    const target = undoTarget;
    if (!target || readOnly) return;
    undoBusy = true;
    try {
      const detail = detailCache[target.id] ?? (await getHistoryDetail(target.id));
      detailCache = { ...detailCache, [target.id]: detail };
      const count = await undoEntry(detail);
      await fetchPendingDiffs().catch(() => []);
      undoTarget = null;
      if (count === 0) {
        toast(tr('history.alreadyMatches', 'The router already matches this earlier state — nothing was staged.'));
      } else {
        toast(
          tr('history.stagedCount', 'Staged {count} change(s) in the Changes Bar. Review before applying.', { count }),
          'success'
        );
      }
    } catch (e) {
      await fetchPendingDiffs().catch(() => []);
      toast(
        errorText(
          e,
          tr('history.undoFailed', 'Could not stage all changes for undo. Check the Changes Bar for any partial edits.')
        ),
        'error'
      );
      undoTarget = null;
    } finally {
      undoBusy = false;
    }
  }

  const undoConfigs = $derived(undoTarget ? undoTarget.configs.join(', ') : '');
  const undoLater = $derived(undoTarget ? laterChangesTouching(entries, undoTarget).length : 0);
  const undoRisky = $derived(undoTarget ? riskyUndoConfigs(undoTarget.configs) : []);
  const undoMessage = $derived(
    [
      tr(
        'history.undoWhat',
        'Puts {configs} back the way it was before this change. It is staged in the Changes Bar first, so nothing changes until you apply it.',
        {
          configs: undoConfigs
        }
      ),
      undoLater
        ? tr('history.undoLater', '{n} later change(s) to the same settings will be undone too.', { n: undoLater })
        : '',
      undoRisky.length
        ? tr(
            'history.undoRisky',
            'Undoing {list} can change how you reach this router. After applying, reconnect if needed and confirm within 90 seconds, or everything rolls back on its own.',
            { list: undoRisky.join(', ') }
          )
        : ''
    ]
      .filter(Boolean)
      .join(' ')
  );
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>
      {tr(
        'history.intro',
        'Every confirmed change made in Flux, plus edits spotted from LuCI or SSH. Undo stages the earlier config in the Changes Bar so you can review and apply it with rollback safety.'
      )}
    </p>
  </div>
</div>

{#if readOnly}
  <div class="note ch-note">
    <Icon name="i-lock" size={16} />
    <span>
      {tr(
        'history.readOnlyNote',
        'Read-only accounts can see when and which configs changed, but cannot inspect config diffs or undo changes.'
      )}
    </span>
  </div>
{/if}

{#if loading && entries.length === 0}
  <div class="panel"><div class="panel-b"><div class="skel ch-skel"></div></div></div>
{:else if unsupported}
  <div class="panel">
    <div class="panel-b ch-center">
      <p class="ch-empty-title">{tr('history.unavailableTitle', 'Change history is not installed')}</p>
      <p class="hint">
        {tr(
          'history.unavailableDesc',
          'This router does not have the flux.history helper yet. Update Flux to record and undo changes.'
        )}
      </p>
      <button class="btn sm" type="button" onclick={load}>
        <Icon name="i-refresh" size={14} />{tr('common.retry', 'Retry')}
      </button>
    </div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b ch-center">
      <p class="ch-err">{error}</p>
      <button class="btn primary" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <div class="panel">
    <div class="panel-h">
      <h2>{tr('history.listTitle', 'Recorded changes')} <span class="cnt-pill">{entries.length}</span></h2>
      <button class="btn sm ch-refresh" type="button" onclick={load} disabled={loading}>
        <span class="spin-ic" class:spinning={loading}><Icon name="i-refresh" size={14} /></span>{tr(
          'common.refresh',
          'Refresh'
        )}
      </button>
    </div>
    {#if newestFirst.length === 0}
      <div class="panel-b ch-center">
        <p class="hint">
          {tr('history.empty', 'No changes have been recorded yet. Apply a setting in Flux and it will appear here.')}
        </p>
      </div>
    {:else}
      <div class="panel-b ch-list">
        {#each newestFirst as e (e.id)}
          <HistoryItem
            entry={e}
            {readOnly}
            expanded={expandedId === e.id}
            detail={detailCache[e.id]}
            detailLoading={detailLoading === e.id}
            detailError={detailError[e.id] ?? ''}
            onToggle={() => toggleEntry(e)}
            onUndo={() => openUndo(e)}
          />
        {/each}
      </div>
    {/if}
  </div>
{/if}

<Modal
  open={undoTarget !== null}
  title={tr('history.undoTitle', 'Stage undo for this change?')}
  message={undoMessage}
  confirmLabel={tr('history.undoConfirm', 'Stage undo')}
  cancelLabel={tr('common.cancel', 'Cancel')}
  busy={undoBusy}
  onConfirm={confirmUndo}
  onCancel={() => (undoTarget = null)}
/>

<LuciMap
  maxWidth="none"
  rows={[
    {
      what: tr('history.luciRow', 'Flux-recorded config history (no equivalent in stock LuCI)'),
      luci: tr('history.luciNone', 'Flux only'),
      config: '/etc/flux/history/index.json'
    }
  ]}
/>

<style>
  .ch-note {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 16px;
  }
  .ch-skel {
    height: 180px;
  }
  .ch-center {
    text-align: center;
    padding: 32px;
    display: grid;
    justify-items: center;
    gap: 10px;
  }
  .ch-empty-title {
    margin: 0;
    font-weight: 600;
    color: var(--ink);
  }
  .ch-err {
    color: var(--crit-text);
    margin: 0;
  }
  .ch-list {
    display: grid;
    gap: 12px;
  }
  .ch-refresh {
    margin-left: auto;
  }
</style>
