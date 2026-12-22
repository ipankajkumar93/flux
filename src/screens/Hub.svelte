<script lang="ts">
  import { HUBS } from '../lib/nav';
  import { routeTab, go } from '../lib/stores';
  import { pendingUpdateSummary } from '../lib/update';
  import { pkgUpdateState } from '../lib/pkgUpdates';
  import LazyScreen from '../components/LazyScreen.svelte';
  import { prefetchRoute } from '../lib/screenCache';

  export let hubId: string;
  export let loaders: Record<string, () => Promise<{ default: any }>>;

  $: hub = HUBS[hubId];
  $: activeTab = hub?.tabs.some((t) => t.id === $routeTab) ? $routeTab : (hub?.tabs[0]?.id ?? '');
  $: loader = loaders[activeTab] as (() => Promise<{ default: any }>) | undefined;

  /** Keeps the active tab visible when the tab strip scrolls sideways (phones). */
  function revealWhen(node: HTMLElement, active: boolean) {
    const reveal = (on: boolean) => { if (on) node.scrollIntoView?.({ block: 'nearest', inline: 'center' }); };
    reveal(active);
    return { update: reveal };
  }
</script>

{#if hub}
  {#key hubId}
    <div class="seg" role="tablist" style="margin:0 auto 18px">
      {#each hub.tabs as t, ki (ki)}
        <button
          role="tab"
          aria-selected={activeTab === t.id}
          class:active={activeTab === t.id}
          use:revealWhen={activeTab === t.id}
          on:click={() => go(hubId, t.id)}
          on:pointerenter={() => prefetchRoute(t.id)}
          on:focus={() => prefetchRoute(t.id)}
          on:touchstart|passive={() => prefetchRoute(t.id)}
        >
          {t.label}
          {#if hubId === 'hub-system' && t.id === 'software' && $pendingUpdateSummary.totalCount + $pkgUpdateState.addons > 0}
            <span class="statechip st-sched" style="margin-left:6px;padding:0 6px;font-size:10.5px;line-height:1.5">{$pendingUpdateSummary.totalCount + $pkgUpdateState.addons}</span>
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
