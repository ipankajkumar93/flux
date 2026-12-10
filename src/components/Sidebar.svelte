<script lang="ts">
  import { onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import { nav, type NavItem } from '../lib/nav';
  import { plugins, buildNav } from '../lib/plugins';
  import { route, go } from '../lib/stores';

  export let open: boolean = false;
  export let onNavigate: () => void = () => {};

  const version = __APP_VERSION__;

  $: groups = buildNav(nav, $plugins);

  // Desktop rail shows icons only, so each item gets a tooltip on hover/focus.
  let tip: { label: string; y: number } | null = null;
  function showTip(e: Event, label: string) {
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    tip = { label, y: r.top + r.height / 2 };
  }
  function hideTip() { tip = null; }

  function isActive(item: NavItem, cur: string): boolean {
    if (item.id === cur) return true;
    return !!item.matches?.includes(cur);
  }

  function navigate(id: string) {
    hideTip();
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

<nav class="sidebar" class:open aria-label="Main navigation" on:scroll={hideTip}>
  {#each groups as group}
    <div class="nav-label">{group.label}</div>
    <div class="nav-group">
      {#each group.items as item}
        <button
          class="nav-item"
          class:active={isActive(item, $route)}
          aria-label={item.label}
          aria-current={isActive(item, $route) ? 'page' : undefined}
          on:click={() => navigate(item.id)}
          on:mouseenter={(e) => showTip(e, item.label)}
          on:mouseleave={hideTip}
          on:focus={(e) => showTip(e, item.label)}
          on:blur={hideTip}
        >
          <span class="nav-ic tone-{item.tone ?? 'accent'}" aria-hidden="true">
            <Icon name={item.icon} size={16} />
          </span>
          <span class="nav-txt">{item.label}</span>
          {#if item.soon}<span class="tag">soon</span>{/if}
        </button>
      {/each}
    </div>
  {/each}

  <div class="nav-foot">
    <div class="ver">Flux {version}</div>
    <div>by <a href="https://pankaj.xyz" target="_blank" rel="noopener">Pankaj Kumar</a></div>
    <a class="gh" href="https://github.com/ipankajkumar93/flux" target="_blank" rel="noopener"><svg><use href="#i-github" /></svg> GitHub</a>
  </div>
</nav>
{#if tip && !open}
  <div class="rail-tip" role="presentation" style="top:{tip.y}px">{tip.label}</div>
{/if}
