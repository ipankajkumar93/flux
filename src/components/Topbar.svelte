<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import { theme, toggleTheme, paletteOpen, session, rebootingState } from '../lib/stores';
  import { guardNavigation } from '../lib/unsaved';
  import { logout } from '../lib/ubus';
  import { getBoard, getWan } from '../lib/net';

  export let onMenu: () => void = () => {};

  const version = __APP_VERSION__;
  let model = '';
  let firmware = '';
  let wanUp: boolean | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function refreshWan() {
    if (typeof document !== 'undefined' && document.hidden) return;
    if ($rebootingState.active) return;
    try {
      wanUp = (await getWan()).up;
    } catch {
      /* keep last known value */
    }
  }

  onMount(() => {
    getBoard()
      .then((b) => { model = b.model; firmware = b.firmware; })
      .catch(() => { /* leave blank until ubus is reachable */ });
    refreshWan();
    timer = setInterval(refreshWan, 5000);
  });
  onDestroy(() => clearInterval(timer));

  function doLogout() {
    guardNavigation(() => { void logout(); });
  }
</script>

<header class="topbar">
  <button class="hamburger" on:click={onMenu} aria-label="Open menu"><Icon name="i-menu" size={20} /></button>
  <div class="model">{model || 'Router'} <small>{[firmware, `Flux ${version}`].filter(Boolean).join(' · ')}</small></div>
  <div class="top-spacer"></div>
  {#if $session.readOnly}
    <span class="statechip st-sched" title="Signed in with a read-only account">Read-only</span>
  {/if}
  <button class="tbtn" id="cmdBtn" on:click={() => paletteOpen.set(true)} aria-label="Search">
    <Icon name="i-search" /><span class="lbltxt">Search</span><kbd class="kbd">⌘K</kbd>
  </button>
  <span class="pill" class:up={wanUp === true} class:down={wanUp === false} title={wanUp === null ? 'Checking Internet status…' : wanUp ? 'Internet is online' : 'Internet is offline'}>
    <span class="dot" class:down={wanUp === false} class:pending={wanUp === null} aria-hidden="true"></span>
    {wanUp === null ? 'Checking…' : wanUp ? 'Online' : 'Offline'}
  </span>
  <button class="tbtn icbtn" on:click={toggleTheme} aria-label="Toggle theme">
    <Icon name={$theme === 'dark' ? 'i-sun' : 'i-moon'} />
  </button>
  <button class="tbtn" on:click={doLogout} title={$session.username ? `Signed in as ${$session.username}` : 'Logout'}><Icon name="i-logout" /> Logout</button>
</header>
