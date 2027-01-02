<script lang="ts">
  import { tr } from '../lib/i18n';
  // Renders a lazily-loaded screen:
  //  * already loaded -> rendered immediately (nothing flashes on revisits);
  //  * loading        -> the title and "Loading…" in the size of the page (Loading.svelte; a fast load does not show it);
  //  * failed         -> plain-language error with Retry (e.g. router rebooted mid-navigation).
  import { onDestroy, untrack } from 'svelte';
  import { cachedScreen, isModuleLoadError, loadScreen, routerServesFlux, type ScreenComponent, type ScreenLoader } from '../lib/screenCache';
  import { guardNavigation } from '../lib/unsaved';
  import { GATEWAY_ONLY_PAGES } from '../lib/nav';
  import { isAdoptedAp } from '../lib/meshMembership';
  import { placeNow } from '../lib/loadingShape';
  import { pageMeta } from '../lib/stores';
  import ManagedByGateway from './ManagedByGateway.svelte';
  import Loading from './Loading.svelte';

  interface Props {
    id: string;
    loader?: ScreenLoader | undefined;
  }

  let { id, loader = undefined }: Props = $props();

  let comp = $state<ScreenComponent | null>(null);
  let failed = $state(false);
  /** 'updated': the router serves a newer Flux build (reload needed); 'offline': router not answering. */
  let failure = $state<'updated' | 'offline' | 'other'>('other');
  let retrying = $state(false);
  let seq = 0;

  function load(target: string) {
    const run = ++seq;
    failed = false;
    const hit = cachedScreen(target);
    if (hit) {
      comp = hit;
      return;
    }
    comp = null;
    loadScreen(target, loader)
      .then((c) => { if (run === seq) comp = c; })
      .catch(async (e) => {
        if (run !== seq) return;
        failure = isModuleLoadError(e) ? ((await routerServesFlux()) ? 'updated' : 'offline') : 'other';
        if (run === seq) failed = true;
      });
  }

  $effect.pre(() => {
    const next = id;
    untrack(() => void load(next));
  });

  /**
   * A failed module stays failed in this tab (the browser caches it), so once the router answers
   * again the page is reloaded; while it does not answer, say so instead of doing nothing.
   */
  async function retry() {
    if (retrying) return;
    retrying = true;
    try {
      if (failure === 'other') { load(id); return; }
      if (!(await routerServesFlux())) { failure = 'offline'; return; }
      guardNavigation(() => location.reload());
    } finally {
      retrying = false;
    }
  }
  onDestroy(() => { seq++; });
</script>

{#if $isAdoptedAp && GATEWAY_ONLY_PAGES[id]}
  <ManagedByGateway reason={GATEWAY_ONLY_PAGES[id] ?? ''} />
  {#if id === 'guest-wi-fi' || id === 'iot-wi-fi'}
    <!-- Its own file: the first page load does not need it. Without it the message above is still there. -->
    {#await import('./wireless/ApGatewayNets.svelte') then { default: ApGatewayNets }}
      {#key id}<ApGatewayNets id={id === 'guest-wi-fi' ? 'guest' : 'iot'} />{/key}
    {:catch}
      <!-- The message above says it all. -->
    {/await}
  {/if}
{:else if comp}
  {@const SvelteComponent = comp}
  <SvelteComponent />
{:else if failed}
  <div class="panel" role="alert">
    <div class="panel-b u-flex u-items-center u-gap-12 u-flex-wrap">
      <span>
        {#if failure === 'updated'}
          {tr('lazyScreen.fluxWasUpdatedOnThis', 'Flux was updated on this router. Reload the page to use the new version.')}
        {:else if failure === 'offline'}
          {tr('lazyScreen.theRouterIsNotAnswering', 'The router is not answering. It may be restarting, or the connection dropped.')}
        {:else}
          {tr('lazyScreen.thisPageCouldNotBe', 'This page could not be loaded.')}
        {/if}
      </span>
      <button class="btn sm {failure === 'updated' ? 'primary' : ''}" type="button" disabled={retrying} onclick={retry}>
        {retrying ? tr('common.checking', 'Checking…') : failure === 'updated' ? tr('lazyScreen.reload', 'Reload') : tr('common.retry', 'Retry')}
      </button>
    </div>
  </div>
{:else}
  <div class="page-head"><div><h1>{$pageMeta.title}</h1><p>&nbsp;</p></div></div>
  <Loading at="{placeNow()}:page" />
{/if}
