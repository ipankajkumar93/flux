<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { makeApi } from '../lib/pluginApi';
  import type { FluxPlugin } from '../lib/plugins';

  export let plugin: FluxPlugin;

  let container: HTMLElement;
  let cleanup: void | (() => void);
  let mountedId = '';
  const api = makeApi();

  function remount(p: FluxPlugin) {
    if (!container || mountedId === p.id) return;
    if (typeof cleanup === 'function') { try { cleanup(); } catch { /* ignore */ } }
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
  onDestroy(() => { if (typeof cleanup === 'function') { try { cleanup(); } catch { /* ignore */ } } });
  $: if (container && plugin) remount(plugin);
</script>

<div bind:this={container}></div>
