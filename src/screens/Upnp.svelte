<script lang="ts">
  import { tr } from '../lib/i18n';
  import NotInstalled from '../components/NotInstalled.svelte';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadUpnp, saveUpnp, type UpnpState } from '../lib/upnp';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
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
    catch { error = tr('upnp.couldNotReadTheUpnp', 'Could not read the UPnP configuration.'); }
    finally { loading = false; }
  }
  onMount(load);

  async function apply(): Promise<boolean> {
    if (!state) return false;
    busy = true;
    try { await saveUpnp(state); toast(state.enabled ? 'UPnP turned on' : 'UPnP turned off'); await load(); return true; }
    catch { toast(tr('upnp.couldNotApplyUpnpSettings', 'Could not apply UPnP settings'), 'error'); return false; }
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

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>{tr('upnp.letGamesAndAppsOpen', 'Let games and apps open ports automatically, and inspect active leases.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:80px"></div></div></div>
{:else if error || !state}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-text);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else if !state.installed}
  <NotInstalled feature={tr('upnp.upnp', 'UPnP')} pkg="miniupnpd-nftables" then={tr('upnp.thenComeBackHereTo', 'then come back here to turn on automatic port opening.')} />
{:else}
  <div class="panel" style="max-width:740px;margin-bottom:16px">
    <div class="panel-h">
      <h2>{tr('upnp.upnpService', 'UPnP Service')}</h2>
      <span class="statechip {state.enabled ? 'st-ok' : 'st-sched'}">{state.enabled ? tr('common.active', 'Active') : tr('common.off', 'Off')}</span>
    </div>
    <div class="panel-b">
      <div class="form-row"><div class="lbl">{tr('upnp.allowAutomaticPortOpening', 'Allow automatic port opening')}<Help text={tr('upnp.letsConsolesAndAppsRequest', 'Lets consoles and apps request inbound ports on demand.')} /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={state.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
      {#if state.enabled}
        <div class="form-row"><div class="lbl">{tr('upnp.secureMode', 'Secure mode')}<Help text={tr('upnp.aDeviceMayOnlyOpen', 'A device may only open ports to itself, not other devices. Keep on.')} /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={state.secure} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
      {/if}
      {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={apply} disabled={busy}>{busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}</button></div>{/if}
    </div>
  </div>

  {#if state.enabled}
    <div class="panel" style="max-width:740px">
      <div class="panel-h"><h2>{tr('upnp.activeUpnpPortMappings', 'Active UPnP Port Mappings')}</h2><span class="statechip {state.leases.length ? 'st-ok' : 'st-sched'}">{tr('upnp.active', '{count} active', { count: state.leases.length })}</span></div>
      <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
        <thead><tr><th>{tr('upnp.appDescription', 'App / Description')}</th><th>{tr('upnp.external', 'External')}</th><th>{tr('upnp.internal', 'Internal')}</th><th>{tr('upnp.proto', 'Proto')}</th></tr></thead>
        <tbody>
          {#each state.leases as l, ki (ki)}
            <tr style="cursor:default">
              <td><b>{l.desc || tr('upnp.appMapping', 'App mapping')}</b></td>
              <td class="mono">:{l.extPort}</td>
              <td class="mono">{l.intIp}:{l.intPort}</td>
              <td class="mono">{l.proto}</td>
            </tr>
          {/each}
          {#if !state.leases.length}
            <tr><td colspan="4" style="color:var(--muted);padding:18px">{tr('upnp.noActiveUpnpPortMappings', 'No active UPnP port mappings right now.')}</td></tr>
          {/if}
        </tbody>
      </table></div>
      <div class="mcard-list">
        {#each state.leases as l, ki (ki)}
          <div class="mcard">
            <div class="mcard-h">
              <b>{l.desc || tr('upnp.appMapping', 'App mapping')}</b>
              <span class="chip mono">{l.proto}</span>
            </div>
            <div class="mcard-meta mono">
              <span>:{l.extPort} → {l.intIp}:{l.intPort}</span>
            </div>
          </div>
        {/each}
        {#if !state.leases.length}
          <div class="mcard-empty">{tr('upnp.noActiveUpnpPortMappings', 'No active UPnP port mappings right now.')}</div>
        {/if}
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="740px" rows={[
    { what: 'Automatic UPnP port mapping, secure mode & active leases', luci: 'Services → UPnP IGD & PCP', config: '/etc/config/upnpd' }
  ]} />
{/if}
