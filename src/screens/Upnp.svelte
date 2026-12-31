<script lang="ts">
  import { tr } from '../lib/i18n';
  import NotInstalled from '../components/NotInstalled.svelte';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Notice from '../components/Notice.svelte';
  import { getWan, isCgnatIp, isPrivateIp } from '../lib/net';
  import { loadUpnp, saveUpnp, type UpnpState } from '../lib/upnp';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let data = $state<UpnpState | null>(null);
  let orig = '';
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let wanIp = $state<string | null>(null);

  async function load() {
    loading = true;
    try {
      data = await loadUpnp();
      orig = data ? JSON.stringify({ enabled: data.enabled, secure: data.secure }) : '';
      error = '';
    }
    catch { error = tr('upnp.couldNotReadTheUpnp', 'Could not read the UPnP configuration.'); }
    finally { loading = false; }
  }
  onMount(() => {
    void load();
    getWan().then((w) => (wanIp = w.ipv4), () => {});
  });

  async function apply(): Promise<boolean> {
    if (!data) return false;
    busy = true;
    try { await saveUpnp(data); toast(data.enabled ? 'UPnP turned on' : 'UPnP turned off'); await load(); return true; }
    catch { toast(tr('upnp.couldNotApplyUpnpSettings', 'Could not apply UPnP settings'), 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'UPnP settings',
    isDirty: () => !$session.readOnly && Boolean(data?.installed && orig && JSON.stringify({ enabled: data.enabled, secure: data.secure }) !== orig),
    save: apply,
    discard: () => {
      if (data && orig) {
        const s = JSON.parse(orig);
        data.enabled = s.enabled;
        data.secure = s.secure;
      }
    }
  }));
</script>

<div class="page-head"><div><h1>{$pageMeta.title}</h1><p>{tr('upnp.letGamesAndAppsOpen', 'Let games and apps open ports automatically, and inspect active leases.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b u-grid u-gap-12"><div class="skel u-h-80"></div></div></div>
{:else if error || !data}
  <div class="panel"><div class="panel-b u-text-center u-p-40"><p class="u-c-crit-text u-m-0-0-14">{error}</p><button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else if !data.installed}
  <NotInstalled feature={tr('upnp.upnp', 'UPnP')} pkg="miniupnpd-nftables" then={tr('upnp.thenComeBackHereTo', 'then come back here to turn on automatic port opening.')} />
{:else}
  {#if data.enabled && isPrivateIp(wanIp)}
    <Notice class="u-max-w-740">
      {#if isCgnatIp(wanIp)}
        <b>{tr('upnp.behindProvider', 'Your provider shares one internet address between customers.')}</b>
        {tr('upnp.behindProviderWhy', 'Ports that apps open here cannot be reached from the internet.')}
      {:else}
        <b>{tr('upnp.behindRouter', 'This router is behind another router (double NAT).')}</b>
        {tr('upnp.behindRouterWhy', 'Apps may not be able to open ports, and an opened port is reachable from the internet only if the other router forwards it too.')}
      {/if}
    </Notice>
  {/if}
  <div class="panel u-max-w-740 u-mb-16">
    <div class="panel-h">
      <h2>{tr('upnp.upnpService', 'UPnP Service')}</h2>
      <span class="statechip {data.enabled ? 'st-ok' : 'st-sched'}">{data.enabled ? tr('common.active', 'Active') : tr('common.off', 'Off')}</span>
    </div>
    <div class="panel-b">
      <div class="form-row"><div class="lbl">{tr('upnp.allowAutomaticPortOpening', 'Allow automatic port opening')}<Help text={tr('upnp.letsConsolesAndAppsRequest', 'Lets consoles and apps request inbound ports on demand.')} /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={data.enabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
      {#if data.enabled}
        <div class="form-row"><div class="lbl">{tr('upnp.secureMode', 'Secure mode')}<Help text={tr('upnp.aDeviceMayOnlyOpen', 'A device may only open ports to itself, not other devices. Keep on.')} /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={data.secure} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        {#if !data.secure}
          <Notice>{tr('upnp.insecure', 'Without secure mode every device can open ports for any other device, for example for your computer or a camera.')}</Notice>
        {/if}
      {/if}
      {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" onclick={apply} disabled={busy}>{busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}</button></div>{/if}
    </div>
  </div>

  {#if data.enabled}
    <div class="panel u-max-w-740">
      <div class="panel-h"><h2>{tr('upnp.activeUpnpPortMappings', 'Active UPnP Port Mappings')}</h2><span class="statechip {data.leases.length ? 'st-ok' : 'st-sched'}">{tr('upnp.active', '{count} active', { count: data.leases.length })}</span></div>
      <div class="tbl-desktop u-ox-auto"><table class="clients">
        <thead><tr><th>{tr('upnp.appDescription', 'App / Description')}</th><th>{tr('upnp.external', 'External')}</th><th>{tr('upnp.internal', 'Internal')}</th><th>{tr('upnp.proto', 'Proto')}</th></tr></thead>
        <tbody>
          {#each data.leases as l, ki (ki)}
            <tr class="u-cursor-default">
              <td><b>{l.desc || tr('upnp.appMapping', 'App mapping')}</b></td>
              <td class="mono">:{l.extPort}</td>
              <td class="mono">{l.intIp}:{l.intPort}</td>
              <td class="mono">{l.proto}</td>
            </tr>
          {/each}
          {#if !data.leases.length}
            <tr><td colspan="4" class="u-c-muted u-p-18">{tr('upnp.noActiveUpnpPortMappings', 'No active UPnP port mappings right now.')}</td></tr>
          {/if}
        </tbody>
      </table></div>
      <div class="mcard-list">
        {#each data.leases as l, ki (ki)}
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
        {#if !data.leases.length}
          <div class="mcard-empty">{tr('upnp.noActiveUpnpPortMappings', 'No active UPnP port mappings right now.')}</div>
        {/if}
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="740px" rows={[
    { what: 'Automatic UPnP port mapping, secure mode & active leases', luci: 'Services → UPnP IGD & PCP', config: '/etc/config/upnpd' }
  ]} />
{/if}
