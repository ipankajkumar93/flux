<script lang="ts">
  // One reachability line of the Access Map: endpoint, outcome chip, reason; exceptions fold away.
  import { tr } from '../../lib/i18n';
  import Icon from '../Icon.svelte';
  import type { AccessPath } from '../../lib/accessMap';
  import {
    becauseText,
    endpointIcon,
    endpointLabel,
    exceptionsLabel,
    outcome,
    outcomeLabel,
    OUTCOME_CHIP,
    OUTCOME_ICON
  } from '../../lib/accessMapView';

  let { path, endpoint, label }: { path: AccessPath; endpoint: string; label?: string | undefined } = $props();

  const o = $derived(outcome(path));
  const kindLabel = (k: AccessPath['exceptions'][number]['kind']) =>
    k === 'dmz'
      ? tr('accessmap.kindDmz', 'DMZ')
      : k === 'port-forward'
        ? tr('accessmap.kindForward', 'Port forward')
        : tr('accessmap.kindRule', 'Rule');
</script>

<li class="pr">
  <span class="pr-ic" aria-hidden="true"><Icon name={endpointIcon(endpoint)} size={16} /></span>
  <div class="pr-main">
    <div class="pr-line">
      <b>{label ?? endpointLabel(endpoint)}</b>
      <span class="statechip {OUTCOME_CHIP[o]}"><Icon name={OUTCOME_ICON[o]} size={12} />{outcomeLabel(o)}</span>
    </div>
    <div class="hint">{becauseText(path)}</div>
    {#if path.exceptions.length}
      <details class="pr-exc">
        <summary>{exceptionsLabel(path.exceptions.length)}</summary>
        <ul>
          {#each path.exceptions as e (e.id)}
            <li>
              <span class="statechip {e.allow ? 'st-ok' : 'st-paused'}">
                {e.allow ? tr('accessmap.excAllows', 'Allows') : tr('accessmap.excBlocks', 'Blocks')}
              </span>
              <span class="pr-what">{e.what}</span>
              <span class="hint">{kindLabel(e.kind)} “{e.name}”</span>
            </li>
          {/each}
        </ul>
      </details>
    {/if}
  </div>
</li>

<style>
  .pr {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 12px 0;
    border-bottom: 1px solid var(--line-soft);
  }
  .pr:last-child {
    border-bottom: 0;
    padding-bottom: 0;
  }
  .pr:first-child {
    padding-top: 0;
  }
  .pr-ic {
    flex: 0 0 auto;
    width: 32px;
    height: 32px;
    border-radius: var(--radius-sm);
    display: grid;
    place-items: center;
    background: var(--panel-2);
    border: 1px solid var(--line);
    color: var(--ink-dim);
  }
  .pr-main {
    flex: 1 1 auto;
    min-width: 0;
  }
  .pr-line {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .pr-exc {
    margin-top: 6px;
  }
  .pr-exc summary {
    cursor: pointer;
    font-size: 13px;
    font-weight: 600;
    color: var(--accent);
    min-height: 24px;
    display: inline-flex;
    align-items: center;
  }
  .pr-exc ul {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .pr-exc li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    word-break: break-word;
  }
  .pr-what {
    font-size: 13.5px;
  }
</style>
