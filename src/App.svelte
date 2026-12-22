<script lang="ts">
  import { tr } from './lib/i18n';
  import type { Component } from 'svelte';
  import IconSprite from './components/IconSprite.svelte';
  import Login from './components/Login.svelte';
  import { session } from './lib/stores';
  import { restoreSession } from './lib/ubus';

  // The signed-in app (Shell + Overview + fleet/audit/update libs) is a separate chunk, so the
  // login screen only needs the small entry bundle. It is prefetched in the background as soon
  // as the browser is idle, so it is normally ready by the time the user presses Sign in.
  let shellPromise: Promise<{ default: Component }> | null = null;
  const loadShell = () => (shellPromise ??= import('./components/Shell.svelte'));
  const prefetchShell = () => {
    const ric = (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback as ((cb: () => void, o?: { timeout: number }) => void) | undefined;
    if (ric) ric(() => void loadShell(), { timeout: 1500 });
    else setTimeout(() => void loadShell(), 300);
  };

  // Restore a persisted session token (sessionStorage) on boot and revalidate
  // it against the router before showing the Shell. This is what keeps the user
  // signed in across in-tab reloads and iOS/Safari/Firefox tab-discard restores
  // — without it, every reload lands on the login screen. While the probe runs
  // we show nothing (a blank splash) so the login form never flashes for an
  // already-signed-in user.
  const booting = restoreSession().then((username) => {
    if (username) session.set({ username });
    else prefetchShell();
  });
</script>

<IconSprite />

{#await booting}
  <div class="boot-splash" aria-hidden="true"></div>
{:then}
  {#if $session.username}
    {#await loadShell()}
      <div class="boot-splash" aria-hidden="true"></div>
    {:then mod}
      <svelte:component this={mod.default} />
    {:catch}
      <div class="boot-error" role="alert">
        {tr('app.fluxCouldNotLoadCheck', 'Flux could not load. Check the connection to the router and')} <button type="button" on:click={() => location.reload()}>{tr('app.reload', 'reload')}</button>.
      </div>
    {/await}
  {:else}
    <Login />
  {/if}
{/await}

<style>
  /* Neutral splash while the stored session is revalidated on boot. Uses the
     app background so there is no flash of the login screen for a signed-in
     user, and no flash of the shell for a signed-out one. */
  .boot-error {
    max-width: 420px;
    margin: 20vh auto 0;
    padding: 0 20px;
    text-align: center;
    color: var(--ink);
  }
  .boot-error button {
    font: inherit;
    color: var(--accent);
    background: none;
    border: 0;
    padding: 0;
    text-decoration: underline;
    cursor: pointer;
  }
  .boot-splash {
    position: fixed;
    inset: 0;
    background: var(--bg);
  }
</style>
