<script lang="ts">
  import { flushSync, mount, onMount, onDestroy, unmount, untrack } from 'svelte';
  import { makeApi } from '../lib/pluginApi';
  import type { FluxPlugin } from '../lib/plugins';
  import Loading from './Loading.svelte';

  interface Props {
    plugin: FluxPlugin;
  }

  let { plugin }: Props = $props();

  let container = $state<HTMLElement>();
  let cleanup: void | (() => void);
  let mountedId = '';
  /** Flux's own card on the Mesh page: loaded when first shown, then the same one moves along. */
  let cardEl: HTMLElement | null = null;
  let card: Record<string, unknown> | null = null;
  function placeBackhaul(slot: HTMLElement) {
    if (!cardEl) {
      const el = (cardEl = document.createElement('div'));
      import('./mesh/BackhaulPanel.svelte')
        .then((m) => {
          if (cardEl === el) card = mount(m.default, { target: el });
        })
        .catch((e) => console.warn('[flux] backhaul card did not load:', e));
    }
    slot.appendChild(cardEl);
  }
  function dropCards() {
    if (card) void unmount(card);
    card = cardEl = null;
  }
  function showLoading(into: HTMLElement, at: string, label?: string): () => void {
    const shown = mount(Loading, { target: into, props: { at: `plugin-${at}`, ...(label ? { label } : {}) } });
    flushSync(); // it measures its place now, before the plugin goes on
    let gone = false;
    return () => {
      if (!gone) void unmount(shown);
      gone = true;
    };
  }
  const api = makeApi({ placeBackhaul, showLoading });

  function remount(p: FluxPlugin) {
    if (!container || mountedId === p.id) return;
    if (typeof cleanup === 'function') { try { cleanup(); } catch { /* ignore */ } }
    dropCards();
    // eslint-disable-next-line svelte/no-dom-manipulating -- mount point: Svelte renders this div empty, the plugin owns its children
    container.innerHTML = '';
    mountedId = p.id;
    try {
      cleanup = p.mount(container, api);
    } catch (e) {
      // eslint-disable-next-line svelte/no-dom-manipulating -- same mount point; fixed text, no plugin data
      container.innerHTML =
        '<div class="panel"><div class="panel-b" style="color:var(--crit-text)">This plugin failed to render.</div></div>';
      console.warn('[flux] plugin mount error:', p.id, e);
    }
  }

  onMount(() => remount(plugin));
  onDestroy(() => {
    if (typeof cleanup === 'function') { try { cleanup(); } catch { /* ignore */ } }
    dropCards();
  });
  $effect.pre(() => {
    const p = plugin;
    if (container && p) untrack(() => remount(p));
  });
</script>

<div bind:this={container}></div>
