<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadUpnp, saveUpnp, type UpnpState } from '../lib/upnp';
  import { toast } from '../lib/toast';
  import { go, session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let state: UpnpState | null = null;
  let orig = '';
  let loading = true;
  let error = '';
  let busy = false;

  async function load() {
    loading = true;
    try {
      state = await loadUpnp();
      orig = state ? JSON.stringify({ enabled: state.enabled, secure: state.secure }) : '';
      error = '';
    }
    catch { error = 'Could not read the UPnP configuration.'; }
    finally { loading = false; }
  }
  onMount(load);

  async function apply(): Promise<boolean> {
    if (!state) return false;
    busy = true;
    try { await saveUpnp(state); toast(state.enabled ? 'UPnP turned on' : 'UPnP turned off'); await load(); return true; }
    catch { toast('Could not apply UPnP settings', 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'UPnP settings',
    isDirty: () => !$session.readOnly && Boolean(state?.installed && orig && JSON.stringify({ enabled: state.enabled, secure: state.secure }) !== orig),
    save: apply,
    discard: () => {
      if (state && orig) {
        const s = JSON.parse(orig);
        state.enabled = s.enabled;
        state.secure = s.secure;
      }
    }
  }));
</script>

<div class="page-head"><div><div class="breadcrumb">Security &amp; Firewall</div><h1>UPnP</h1><p>Let games and apps open ports automatically, and inspect active leases.</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:80px"></div></div></div>
{:else if error || !state}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-ink);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else if !state.installed}
  <div class="panel" style="max-width:720px"><div class="panel-b">
    <p style="margin:0 0 6px"><b>UPnP isn't installed yet.</b></p>
    <p class="hint" style="margin:0 0 14px">Install <span class="mono">miniupnpd-nftables</span> from Software to enable automatic port opening.</p>
    <button class="btn primary" on:click={() => go('software')}>Open Software ›</button>
  </div></div>
{:else}
  <div class="panel" style="max-width:740px;margin-bottom:16px">
    <div class="panel-h">
      <h2>UPnP Service</h2>
      <span class="statechip {state.enabled ? 'st-ok' : 'st-sched'}">{state.enabled ? 'Active' : 'Off'}</span>
    </div>
    <div class="panel-b">
      <div class="form-row"><div class="lbl">Allow automatic port opening<Help text="Lets consoles and apps request inbound ports on demand." /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={state.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
      {#if state.enabled}
        <div class="form-row"><div class="lbl">Secure mode<Help text="A device may only open ports to itself, not other devices. Keep on." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={state.secure} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
      {/if}
      {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={apply} disabled={busy}>{busy ? 'Applying…' : 'Apply'}</button></div>{/if}
    </div>
  </div>

  {#if state.enabled}
    <div class="panel" style="max-width:740px">
      <div class="panel-h"><h2>Active UPnP Port Mappings</h2><span class="statechip {state.leases.length ? 'st-ok' : 'st-sched'}">{state.leases.length} active</span></div>
      <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
        <thead><tr><th>App / Description</th><th>External</th><th>Internal</th><th>Proto</th></tr></thead>
        <tbody>
          {#each state.leases as l}
            <tr style="cursor:default">
              <td><b>{l.desc || 'App mapping'}</b></td>
              <td class="mono">:{l.extPort}</td>
              <td class="mono">{l.intIp}:{l.intPort}</td>
              <td class="mono">{l.proto}</td>
            </tr>
          {/each}
          {#if !state.leases.length}
            <tr><td colspan="4" style="color:var(--muted);padding:18px">No active UPnP port mappings right now.</td></tr>
          {/if}
        </tbody>
      </table></div>
      <div class="mcard-list">
        {#each state.leases as l}
          <div class="mcard">
            <div class="mcard-h">
              <b>{l.desc || 'App mapping'}</b>
              <span class="chip mono">{l.proto}</span>
            </div>
            <div class="mcard-meta mono">
              <span>:{l.extPort} → {l.intIp}:{l.intPort}</span>
            </div>
          </div>
        {/each}
        {#if !state.leases.length}
          <div class="mcard-empty">No active UPnP port mappings right now.</div>
        {/if}
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="740px" rows={[
    { what: 'Automatic UPnP port mapping, secure mode & active leases', luci: 'Services → UPnP', config: '/etc/config/upnpd' }
  ]} />
{/if}
