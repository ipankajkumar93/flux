<script lang="ts">
  import { HUBS } from '../lib/nav';
  import { routeTab, go } from '../lib/stores';
  import { pendingUpdateSummary } from '../lib/update';
  import { pkgUpdateState } from '../lib/pkgUpdates';
  import LazyScreen from '../components/LazyScreen.svelte';
  import { prefetchRoute, type ScreenLoader } from '../lib/screenCache';

  interface Props {
    hubId: string;
    loaders: Record<string, ScreenLoader>;
  }

  let { hubId, loaders }: Props = $props();

  let hub = $derived(HUBS[hubId]);
  let activeTab = $derived(hub?.tabs.some((t) => t.id === $routeTab) ? $routeTab : (hub?.tabs[0]?.id ?? ''));
  let loader = $derived(loaders[activeTab] as ScreenLoader | undefined);

  /** Keeps the active tab visible when the tab strip scrolls sideways (phones). */
  function revealWhen(node: HTMLElement, active: boolean) {
    const reveal = (on: boolean) => { if (on) node.scrollIntoView?.({ block: 'nearest', inline: 'center' }); };
    reveal(active);
    return { update: reveal };
  }
</script>

{#if hub}
  {#key hubId}
    <div class="seg u-m-0-auto-18" role="tablist">
      {#each hub.tabs as t, ki (ki)}
        <button
          role="tab"
          aria-selected={activeTab === t.id}
          class:active={activeTab === t.id}
          use:revealWhen={activeTab === t.id}
          onclick={() => go(hubId, t.id)}
          onpointerenter={() => prefetchRoute(t.id)}
          onfocus={() => prefetchRoute(t.id)}
          ontouchstart={() => prefetchRoute(t.id)}
        >
          {t.label}
          {#if hubId === 'hub-system' && t.id === 'software' && $pendingUpdateSummary.totalCount + $pkgUpdateState.addons > 0}
            <span class="statechip st-sched u-ml-6 u-p-0-6 u-fs-10-5 u-lh-1-5">{$pendingUpdateSummary.totalCount + $pkgUpdateState.addons}</span>
          {/if}
        </button>
      {/each}
    </div>
  {/key}
{/if}

{#if loader}
  {#key activeTab}
    <div class="page-enter">
      <LazyScreen id={activeTab} {loader} />
    </div>
  {/key}
{/if}
