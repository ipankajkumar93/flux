<script lang="ts">
  import { HUBS } from '../lib/nav';
  import { routeTab, go } from '../lib/stores';

  export let hubId: string;
  export let loaders: Record<string, () => Promise<{ default: any }>>;

  $: hub = HUBS[hubId];
  $: activeTab = hub?.tabs.some((t) => t.id === $routeTab) ? $routeTab : (hub?.tabs[0]?.id ?? '');
  $: loader = loaders[activeTab];
</script>

{#if hub}
  {#key hubId}
    <div class="seg" role="tablist" style="margin:0 auto 18px">
      {#each hub.tabs as t}
        <button class:active={activeTab === t.id} on:click={() => go(hubId, t.id)}>{t.label}</button>
      {/each}
    </div>
  {/key}
{/if}

{#if loader}
  {#await loader()}
    <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:40px"></div><div class="skel" style="height:160px"></div></div></div>
  {:then mod}
    {#key activeTab}
      <div class="page-enter">
        <svelte:component this={mod.default} />
      </div>
    {/key}
  {/await}
{/if}
