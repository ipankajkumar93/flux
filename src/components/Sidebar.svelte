<script lang="ts">
  import { tr } from '../lib/i18n';
  import { onDestroy, onMount, tick } from 'svelte';
  import Icon from './Icon.svelte';
  import { nav, type NavItem } from '../lib/nav';
  import { plugins, buildNav } from '../lib/plugins';
  import { route, go } from '../lib/stores';
  import { pendingUpdateSummary } from '../lib/update';
  import { pkgUpdateState } from '../lib/pkgUpdates';
  import { syncNavGlider } from '../lib/uiMotion';
  import { prefetchRoute } from '../lib/screenCache';

  export let open: boolean = false;
  export let onNavigate: () => void = () => {};

  const version = __APP_VERSION__;
  let navEl: HTMLElement | undefined;
  let gliderEl: HTMLElement | undefined;

  $: groups = buildNav(nav, $plugins);
  $: if (navEl && gliderEl && ($route || groups)) {
    tick().then(() => syncNavGlider(navEl, gliderEl));
  }
  onMount(() => {
    tick().then(() => syncNavGlider(navEl, gliderEl, true));
    const onResize = () => syncNavGlider(navEl, gliderEl, true);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  });

  function isActive(item: NavItem, cur: string): boolean {
    if (item.id === cur) return true;
    return !!item.matches?.includes(cur);
  }

  function navigate(id: string) {
    go(id);
    onNavigate();
  }
  function onKey(e: KeyboardEvent) {
    if (open && e.key === 'Escape') onNavigate();
  }
  if (typeof window !== 'undefined') window.addEventListener('keydown', onKey);
  onDestroy(() => {
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onKey);
  });
</script>

{#if open}
  <div class="nav-backdrop" role="presentation" on:click={onNavigate}></div>
{/if}

<nav bind:this={navEl} class="sidebar has-glider" class:open aria-label={tr('sidebar.mainNavigation', 'Main navigation')}>
  <span bind:this={gliderEl} class="nav-glider" aria-hidden="true"></span>
  {#each groups as group, ki (ki)}
    <div class="nav-label">{group.label}</div>
    <div class="nav-group">
      {#each group.items as item, ki (ki)}
        <button
          class="nav-item"
          class:active={isActive(item, $route)}
          on:click={() => navigate(item.id)}
          on:pointerenter={() => prefetchRoute(item.id)}
          on:focus={() => prefetchRoute(item.id)}
          on:touchstart|passive={() => prefetchRoute(item.id)}
        >
          <span class="nav-ic tone-{item.tone ?? 'accent'}" aria-hidden="true">
            <Icon name={item.icon} size={16} />
          </span>
          <span class="nav-txt">{item.label}</span>
          {#if item.id === 'hub-system' && $pendingUpdateSummary.totalCount + $pkgUpdateState.addons > 0}
            <span class="statechip st-sched" style="margin-left:auto;font-size:11px;padding:1px 7px">{$pendingUpdateSummary.totalCount + $pkgUpdateState.addons}</span>
          {:else if item.soon}
            <span class="tag">{tr('sidebar.soon', 'soon')}</span>
          {/if}
        </button>
      {/each}
    </div>
  {/each}

  <div class="nav-foot">
    <div class="ver">{tr('sidebar.flux', 'Flux {version}', { version })}</div>
    <div>{tr('sidebar.by', 'by')} <a href="https://pankaj.xyz" target="_blank" rel="noopener">{tr('sidebar.pankajKumar', 'Pankaj Kumar')}</a></div>
    <a class="gh" href="https://github.com/ipankajkumar93/flux" target="_blank" rel="noopener"><svg><use href="#i-github" /></svg> {tr('sidebar.github', 'GitHub')}</a>
  </div>
</nav>
