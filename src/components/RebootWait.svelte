<script lang="ts">
  import { tr } from '../lib/i18n';
  import { dialogFocus } from '../lib/a11y';
  import { closing } from '../lib/uiMotion';
  import { POLL_MS, TIMEOUT_MS } from '../lib/defaults';
  import { onDestroy, untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import { rebootingState } from '../lib/stores';
  import { UBUS_URL, getSession } from '../lib/ubus';
  import { MOCK_ENABLED } from '../lib/mockUbus';

  let elapsed = $state(0);
  let timer: ReturnType<typeof setInterval> | undefined;
  let probing = false;

  async function probeRouterUp(): Promise<boolean> {
    if (MOCK_ENABLED) return elapsed >= 4;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS.rebootProbe) : null;
    try {
      const res = await fetch(UBUS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 99999,
          method: 'call',
          params: [getSession(), 'system', 'board', {}]
        }),
        signal: ctl?.signal ?? null
      });
      if (!res.ok) return false;
      const json = await res.json();
      // Any JSON-RPC reply (even access denied after rpcd wiped pre-reboot sessions) means the router is back up.
      return Boolean(json && (json.result !== undefined || json.error !== undefined));
    } catch {
      return false;
    } finally {
      if (t) clearTimeout(t);
    }
  }

  function onRebootingChange(active: boolean) {
    if (!active) {
      if (timer) stop();
      return;
    }
    if (timer) return;
    elapsed = 0;
    timer = setInterval(async () => {
      elapsed = Math.max(0, Math.floor((Date.now() - $rebootingState.startedAt) / 1000));
      // Give the router at least 12s to actually drop before polling for return.
      if (!MOCK_ENABLED && elapsed < 12) return;
      if (probing) return;
      probing = true;
      try {
        const up = await probeRouterUp();
        if (up) {
          stop();
          rebootingState.set({ active: false, startedAt: 0, reason: '' });
          location.reload();
        }
      } finally {
        probing = false;
      }
    }, POLL_MS.rebootProbe);
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = undefined; }
  }
  onDestroy(stop);
  $effect.pre(() => {
    const active = $rebootingState.active;
    untrack(() => onRebootingChange(active));
  });
</script>

{#if $rebootingState.active}
  <div class="overlay" use:closing>
    <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="rb-title" use:dialogFocus>
      <div class="rb-spin"><Icon name="i-refresh" size={28} /></div>
      <h3 id="rb-title">{$rebootingState.reason || tr('rebootWait.rebootingRouter', 'Rebooting router…')}</h3>
      <p>{tr('rebootWait.theNetworkConnectionWillDrop', 'The network connection will drop briefly while the router restarts. Keep this page open — it reconnects automatically when the router is ready.')}</p>
      <div class="hint mono">{tr('rebootWait.elapsedS', 'Elapsed: {elapsed}s', { elapsed })}</div>
    </div>
  </div>
{/if}

<style>
  .dlg { width: min(440px, 94vw); max-height: 92vh; overflow-y: auto; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 26px 22px; box-shadow: 0 30px 80px -20px rgba(0,0,0,.45); text-align: center; }
  .rb-spin { width: 56px; height: 56px; margin: 0 auto 14px; border-radius: 50%; background: var(--accent-soft); color: var(--accent); display: grid; place-items: center; }
  .rb-spin :global(svg) { animation: spin 1.8s linear infinite; }
  .dlg h3 { margin: 0 0 8px; font-size: 19px; }
  .dlg p { margin: 0 0 14px; color: var(--ink-dim); font-size: 14.5px; line-height: 1.55; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
