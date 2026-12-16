<script lang="ts">
  // Flux update panel body for a single router: feed problem, feed missing, update available or up to date.
  import { session } from '../../lib/stores';
  import { formatCheckedAgo, shortVersion } from '../../lib/softwareView';
  import type { UpdateCheck } from '../../lib/update';
  import Icon from '../Icon.svelte';

  interface Props {
    upd: UpdateCheck | null;
    target: UpdateCheck['items'][number] | null;
    hasUpdate: boolean;
    checkingNow: boolean;
    checkedAt: number | null;
    onCheck: () => void;
    onUpdate: () => void;
  }
  let { upd, target, hasUpdate, checkingNow, checkedAt, onCheck, onUpdate }: Props = $props();
</script>

{#snippet checkButton(cls: string)}
  <button class={cls} onclick={onCheck} disabled={checkingNow}>
    <Icon name="i-refresh" size={14} />
    {checkingNow ? 'Checking…' : 'Check for updates'}
  </button>
{/snippet}

{#if upd?.problem}
  <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
    <div class="caution" style="margin:0;flex:1;min-width:220px">
      <Icon name="i-pkg" size={20} /><span>{upd.problem}</span>
    </div>
    {@render checkButton('btn primary')}
  </div>
{:else if upd?.feed === false}
  <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
    <div class="caution" style="margin:0;flex:1;min-width:220px">
      <Icon name="i-pkg" size={20} /><span>The Flux package feed is not configured on this router yet.</span>
    </div>
    {@render checkButton('btn')}
  </div>
{:else if hasUpdate && target}
  <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
    <div style="flex:1;min-width:220px">
      <div style="font-weight:700">Version {shortVersion(target.to)} is available</div>
      <div class="hint mono">{upd?.items.map((i) => `${i.name} ${i.from} → ${i.to}`).join(' · ')}</div>
      <div class="hint" style="margin-top:3px">{formatCheckedAgo(checkedAt)}</div>
    </div>
    <button class="btn good" onclick={onUpdate} disabled={$session.readOnly || checkingNow}>
      {checkingNow ? 'Checking…' : 'Check and Update'}
    </button>
  </div>
{:else}
  <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
    <div style="flex:1;min-width:220px">
      {#if upd}
        <div style="font-weight:600;color:var(--good)">Flux is up to date.</div>
      {:else}
        <span class="hint">Check the package feed for a newer version of Flux.</span>
      {/if}
      <div class="hint" style="margin-top:2px">{formatCheckedAgo(checkedAt)}</div>
    </div>
    {@render checkButton('btn primary')}
  </div>
{/if}
