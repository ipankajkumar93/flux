<script lang="ts">
  // Renders a lazily-loaded screen:
  //  * already loaded -> rendered immediately (no skeleton flash on revisits);
  //  * loading        -> skeleton, but only if it takes longer than 150 ms (no flicker on fast loads);
  //  * failed         -> plain-language error with Retry (e.g. router rebooted mid-navigation).
  import { onDestroy } from 'svelte';
  import { cachedScreen, loadScreen, type ScreenLoader } from '../lib/screenCache';
  import { GATEWAY_ONLY_PAGES } from '../lib/nav';
  import { isAdoptedAp } from '../lib/meshMembership';
  import ManagedByGateway from './ManagedByGateway.svelte';

  export let id: string;
  export let loader: ScreenLoader | undefined = undefined;

  let comp: any = null;
  let showSkeleton = false;
  let failed = false;
  let seq = 0;
  let skelTimer: ReturnType<typeof setTimeout> | undefined;

  function load(target: string) {
    const run = ++seq;
    clearTimeout(skelTimer);
    failed = false;
    const hit = cachedScreen(target);
    if (hit) {
      comp = hit;
      showSkeleton = false;
      return;
    }
    comp = null;
    showSkeleton = false;
    skelTimer = setTimeout(() => { if (run === seq && !comp) showSkeleton = true; }, 150);
    loadScreen(target, loader)
      .then((c) => { if (run === seq) { comp = c; showSkeleton = false; } })
      .catch(() => { if (run === seq) { failed = true; showSkeleton = false; } })
      .finally(() => clearTimeout(skelTimer));
  }

  $: load(id);
  onDestroy(() => { seq++; clearTimeout(skelTimer); });
</script>

{#if $isAdoptedAp && GATEWAY_ONLY_PAGES[id]}
  <ManagedByGateway reason={GATEWAY_ONLY_PAGES[id]} />
{:else if comp}
  <svelte:component this={comp} />
{:else if failed}
  <div class="panel" role="alert">
    <div class="panel-b" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <span>This page could not be loaded. The router may be restarting or the connection dropped.</span>
      <button class="btn sm" type="button" on:click={() => load(id)}>Retry</button>
    </div>
  </div>
{:else if showSkeleton}
  <div class="panel" aria-busy="true" aria-label="Loading">
    <div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:40px"></div><div class="skel" style="height:160px"></div></div>
  </div>
{/if}
