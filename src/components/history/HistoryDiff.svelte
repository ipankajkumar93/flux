<script lang="ts">
  // Diff view for a single Change History entry (U-TD2). Masks credential values unless explicitly revealed.
  import { tr } from '../../lib/i18n';
  import { hasSecretLines, lineDiff, maskUciLine, type HistoryDetail } from '../../lib/changeHistory';
  import Icon from '../Icon.svelte';

  let { detail }: { detail: HistoryDetail } = $props();

  let revealed = $state(false);
  let showContext = $state(false);

  const formatLine = (text: string) => (revealed ? text : maskUciLine(text));
  const hasSecrets = $derived(detail.configs.some((c) => hasSecretLines(c.before, c.after)));

  const blocks = $derived(
    detail.configs.map((c) => {
      const rows = lineDiff(c.before, c.after);
      const changed = rows.filter((r) => r.kind !== 'same').length;
      const visible = showContext ? rows : rows.filter((r) => r.kind !== 'same');
      return { name: c.name, rows: visible, total: rows.length, changed };
    })
  );
</script>

<div class="hd-wrap">
  <div class="hd-tools">
    <label class="hd-ctx">
      <input type="checkbox" bind:checked={showContext} />
      <span>{tr('history.showUnchanged', 'Show unchanged lines')}</span>
    </label>
    {#if hasSecrets}
      <button class="btn sm" type="button" aria-pressed={revealed} onclick={() => (revealed = !revealed)}>
        <Icon name={revealed ? 'i-eye-off' : 'i-eye'} size={14} />
        {revealed ? tr('history.hideSecrets', 'Hide secrets') : tr('history.revealSecrets', 'Reveal secrets')}
      </button>
    {/if}
  </div>

  {#each blocks as b (b.name)}
    <div class="hd-block">
      <div class="hd-head">
        <span class="mono hd-cfg">{b.name}</span>
        <span class="cnt-pill">
          {tr('history.changedLines', '{n} changed', { n: b.changed })}
        </span>
      </div>
      {#if b.rows.length === 0}
        <p class="hint hd-empty">{tr('history.noLineChanges', 'No line differences recorded.')}</p>
      {:else}
        <pre
          class="hd-pre"
          aria-label={tr('history.diffFor', 'Diff for {name}', { name: b.name })}>{#each b.rows as r, i (i)}<span
              class="hd-line {r.kind}"
              >{r.kind === 'add' ? '+ ' : r.kind === 'del' ? '− ' : '  '}{formatLine(r.text)}</span
            >{/each}</pre>
      {/if}
    </div>
  {/each}
</div>

<style>
  .hd-wrap {
    display: grid;
    gap: 12px;
    padding-top: 10px;
  }
  .hd-tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .hd-ctx {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--ink-dim);
    min-height: 24px;
    cursor: pointer;
  }
  .hd-block {
    border: 1px solid var(--line);
    border-radius: 10px;
    overflow: hidden;
    background: var(--panel-2);
  }
  .hd-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  }
  .hd-cfg {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }
  .hd-empty {
    margin: 0;
    padding: 10px 12px;
  }
  .hd-pre {
    margin: 0;
    padding: 8px 0;
    overflow-x: auto;
    font-family: var(--font-mono);
    font-size: 12px;
    line-height: 1.55;
    max-height: 360px;
    overflow-y: auto;
  }
  .hd-line {
    display: block;
    padding: 0 12px;
    white-space: pre;
    color: var(--ink-dim);
  }
  .hd-line.add {
    background: var(--good-soft);
    color: var(--good-text);
  }
  .hd-line.del {
    background: var(--crit-soft);
    color: var(--crit-text);
  }
  @media (pointer: coarse) {
    .hd-ctx {
      min-height: 44px;
    }
  }
</style>
