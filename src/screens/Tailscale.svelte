<script lang="ts">
  import { tr } from '../lib/i18n';
  import { copyText } from '../lib/clipboard';
  import { EXAMPLE } from '../lib/defaults';
  import NotInstalled from '../components/NotInstalled.svelte';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadTailscale, tailscaleUp, tailscaleDown, type TsStatus } from '../lib/tailscale';
  import { execOk } from '../lib/exec';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let st: TsStatus = { installed: false, reason: '', state: 'unknown', selfIp: '', selfName: '', tailnet: '', peers: [], authUrl: null };
  let loading = true;
  let busy = false;
  let authUrl = '';
  let advertiseSubnet = '';
  let exitNode = false;

  async function load() {
    loading = true;
    try { st = await loadTailscale(); authUrl = st.authUrl ?? ''; }
    finally { loading = false; }
  }
  onMount(load);

  async function connect() {
    busy = true;
    try {
      const r = await tailscaleUp();
      if (r.authUrl) { authUrl = r.authUrl; toast(tr('tailscale.openTheLoginLinkTo', 'Open the login link to finish connecting')); }
      else { toast(tr('tailscale.tailscaleConnecting', 'Tailscale connecting…')); }
      await load();
    } catch { toast(tr('tailscale.couldNotStartTailscale', 'Could not start Tailscale'), 'error'); }
    finally { busy = false; }
  }
  async function disconnect() {
    busy = true;
    try { await tailscaleDown(); toast(tr('tailscale.tailscaleDisconnected', 'Tailscale disconnected'), 'info'); await load(); }
    catch { toast(tr('tailscale.couldNotStopTailscale', 'Could not stop Tailscale'), 'error'); }
    finally { busy = false; }
  }
  async function applyOptions(): Promise<boolean> {
    busy = true;
    try {
      const params = ['set', '--accept-routes'];
      if (advertiseSubnet.trim()) params.push(`--advertise-routes=${advertiseSubnet.trim()}`);
      if (exitNode) params.push('--advertise-exit-node');
      else params.push('--advertise-exit-node=false');
      // A non-zero exit is a failure too (was ignored).
      await execOk('/usr/sbin/tailscale', params, { retries: 0 }).catch(() => execOk('/usr/bin/tailscale', params, { retries: 0 }));
      advertiseSubnet = ''; exitNode = false;
      toast(tr('tailscale.tailscaleOptionsUpdated', 'Tailscale options updated'));
      return true;
    } catch { toast(tr('tailscale.couldNotApplyTailscaleOptions', 'Could not apply Tailscale options (check ACL for tailscale set)'), 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Tailscale options',
    isDirty: () => !$session.readOnly && st.state === 'running' && Boolean(advertiseSubnet.trim() || exitNode),
    save: applyOptions,
    discard: () => { advertiseSubnet = ''; exitNode = false; }
  }));
  async function copy(text: string) {
    if (await copyText(text)) toast(tr('tailscale.copied', 'Copied'));
    else toast(tr('tailscale.copyIsBlockedByThe', 'Copy is blocked by the browser. Select the text and copy it manually.'), 'info');
  }

  const stateLabel: Record<TsStatus['state'], string> = {
    running: 'Connected', stopped: 'Disconnected', needslogin: 'Needs login', unknown: 'Unknown'
  };
  const stateClass: Record<TsStatus['state'], string> = {
    running: 'st-ok', stopped: 'st-paused', needslogin: 'st-sched', unknown: 'st-sched'
  };
</script>

<div class="page-head"><div>
  <div class="breadcrumb">{$pageMeta.crumb}</div>
  <h1>{$pageMeta.title}</h1>
  <p>{tr('tailscale.aPrivateMeshVpnReach', 'A private mesh VPN. Reach your home devices from anywhere with no port forwarding.')}</p>
</div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:80px"></div></div></div>
{:else if !st.installed}
  <NotInstalled feature={tr('tailscale.tailscale', 'Tailscale')} pkg="tailscale" then={tr('tailscale.thenComeBackHereTo', 'then come back here to sign in.')} detail={st.reason || ''} />
{:else}
  <div class="panel" style="margin-bottom:18px"><div class="panel-b" style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
    <div class="devicon" style="width:52px;height:52px"><Icon name="i-vpn" size={24} /></div>
    <div style="flex:1;min-width:200px">
      <div style="font-size:15px;font-weight:700;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        {tr('tailscale.tailscale', 'Tailscale')} <span class="statechip {stateClass[st.state]}">{stateLabel[st.state]}</span>
      </div>
      <div class="ro-box" style="margin-top:10px">
        <div class="ro-row"><span class="ro-tag">{tr('tailscale.tailscaleIp', 'Tailscale IP')}</span><span class="ro-val mono">{st.selfIp || '—'}</span></div>
        <div class="ro-row"><span class="ro-tag">{tr('tailscale.tailnet', 'Tailnet')}</span><span class="ro-val mono">{st.tailnet || '—'}</span></div>
      </div>
    </div>
    {#if !$session.readOnly}
      {#if st.state === 'running'}
        <button class="btn" on:click={disconnect} disabled={busy}>{tr('tailscale.disconnect', 'Disconnect')}</button>
      {:else}
        <button class="btn primary" on:click={connect} disabled={busy}>{tr('common.connect', 'Connect')}</button>
      {/if}
    {/if}
  </div></div>

  {#if authUrl}
    <div class="panel" style="margin-bottom:18px"><div class="panel-b">
      <div class="form-row"><div class="lbl">{tr('tailscale.finishLogin', 'Finish login')}<Help text={tr('tailscale.openThisLinkInAny', 'Open this link in any browser and sign in to authorise this router.')} /></div>
        <div class="ctl" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <a href={authUrl} target="_blank" rel="noopener" class="mono" style="word-break:break-all">{authUrl}</a>
          <button class="btn sm" on:click={() => copy(authUrl)}>{tr('common.copy', 'Copy')}</button>
        </div>
      </div>
    </div></div>
  {/if}

  {#if st.state === 'running' && !$session.readOnly}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>{tr('tailscale.subnetRouterExitNode', 'Subnet Router & Exit Node')}</h2></div>
      <div class="panel-b">
        <div class="form-row"><div class="lbl">{tr('tailscale.advertiseLanSubnet', 'Advertise LAN subnet')}<Help text={tr('tailscale.exposeYourHomeLanE', 'Expose your home LAN (e.g. 192.168.1.0/24) to your Tailscale devices.')} /></div>
          <div class="ctl"><input type="text" class="mono" bind:value={advertiseSubnet} placeholder={EXAMPLE.lanSubnet} /></div></div>
        <div class="form-row"><div class="lbl">{tr('tailscale.actAsExitNode', 'Act as Exit Node')}<Help text={tr('tailscale.letRemoteTailscaleDevicesRoute', 'Let remote Tailscale devices route all their internet traffic through your home router.')} /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={exitNode} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-actions"><button class="btn primary" on:click={applyOptions} disabled={busy}>{tr('tailscale.applyOptions', 'Apply options')}</button></div>
      </div>
    </div>
  {/if}

  <div class="panel">
    <div class="panel-h"><h2>{tr('tailscale.machines', 'Machines')}</h2><span class="sub">{st.peers.length}</span></div>
    <div style="overflow-x:auto"><table class="clients">
      <thead><tr><th>{tr('tailscale.machine', 'Machine')}</th><th>{tr('tailscale.tailscaleIp', 'Tailscale IP')}</th><th>OS</th><th style="text-align:right">{tr('common.status', 'Status')}</th></tr></thead>
      <tbody>
        {#each st.peers as p, ki (ki)}
          <tr style="cursor:default">
            <td><b style="font-weight:600">{p.name}</b>{#if p.self}<span class="statechip st-ok" style="margin-left:8px;padding:1px 7px;font-size:11px">{tr('tailscale.thisRouter', 'This router')}</span>{/if}</td>
            <td class="mono">{p.ip || '—'}</td>
            <td>{p.os || '—'}</td>
            <td style="text-align:right"><span class="statechip {p.online ? 'st-ok' : 'st-paused'}">{p.online ? tr('common.online', 'Online') : tr('common.offline', 'Offline')}</span></td>
          </tr>
        {/each}
        {#if !st.peers.length}<tr><td colspan="4" style="color:var(--muted);padding:22px">{tr('tailscale.noMachinesYet', 'No machines yet.')}</td></tr>{/if}
      </tbody>
    </table></div>
  </div>

  <LuciMap maxWidth="none" rows={[
    { what: 'Tailscale daemon status, subnet router, exit node & tailnet peers', luci: 'Services → Tailscale (luci-app-tailscale-community) · System → Startup (tailscale)', config: '/etc/config/tailscale · tailscale CLI' }
  ]} />
{/if}
