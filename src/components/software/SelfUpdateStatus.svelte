<script lang="ts">
  import { tr } from '../../lib/i18n';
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
    {checkingNow ? tr('common.checking', 'Checking…') : tr('common.checkForUpdates', 'Check for updates')}
  </button>
{/snippet}

{#if upd?.problem}
  <div class="u-flex u-items-center u-gap-14 u-flex-wrap">
    <div class="caution u-m-0 u-flex-1 u-min-w-220">
      <Icon name="i-pkg" size={20} /><span>{upd.problem}</span>
    </div>
    {@render checkButton('btn primary')}
  </div>
{:else if upd?.feed === false}
  <div class="u-flex u-items-center u-gap-14 u-flex-wrap">
    <div class="caution u-m-0 u-flex-1 u-min-w-220">
      <Icon name="i-pkg" size={20} /><span>{tr('selfUpdateStatus.theFluxPackageFeedIs', 'The Flux package feed is not configured on this router yet.')}</span>
    </div>
    {@render checkButton('btn')}
  </div>
{:else if hasUpdate && target}
  <div class="u-flex u-items-center u-gap-14 u-flex-wrap">
    <div class="u-flex-1 u-min-w-220">
      <div class="u-fw-700">{tr('selfUpdateStatus.versionIsAvailable', 'Version {v} is available', { v: shortVersion(target.to) })}</div>
      <div class="hint mono">{upd?.items.map((i) => `${i.name} ${i.from} → ${i.to}`).join(' · ')}</div>
      <div class="hint u-mt-3">{formatCheckedAgo(checkedAt)}</div>
    </div>
    <button class="btn good" onclick={onUpdate} disabled={$session.readOnly || checkingNow}>
      {checkingNow ? tr('common.checking', 'Checking…') : tr('common.checkAndUpdate', 'Check and Update')}
    </button>
  </div>
{:else}
  <div class="u-flex u-items-center u-gap-14 u-flex-wrap">
    <div class="u-flex-1 u-min-w-220">
      {#if upd}
        <div class="u-fw-600 u-c-good-text">{tr('selfUpdateStatus.fluxIsUpToDate', 'Flux is up to date.')}</div>
      {:else}
        <span class="hint">{tr('selfUpdateStatus.checkThePackageFeedFor', 'Check the package feed for a newer version of Flux.')}</span>
      {/if}
      <div class="hint u-mt-2">{formatCheckedAgo(checkedAt)}</div>
    </div>
    {@render checkButton('btn primary')}
  </div>
{/if}
