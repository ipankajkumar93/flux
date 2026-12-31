<script lang="ts">
  import PrivateNumbers from '../components/PrivateNumbers.svelte';
  import Facts from '../components/Facts.svelte';
  import { tr } from '../lib/i18n';
  import { copyText } from '../lib/clipboard';
  import { EXAMPLE } from '../lib/defaults';
  import NotInstalled from '../components/NotInstalled.svelte';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Notice from '../components/Notice.svelte';
  import { errorText } from '../lib/errors';
  import { loadTailscale, setTailscaleOptions, tailscaleUp, tailscaleDown, type TsStatus } from '../lib/tailscale';
  import { getWan, isCgnatIp } from '../lib/net';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let st: TsStatus = $state({ installed: false, reason: '', state: 'unknown', selfIp: '', selfName: '', tailnet: '', peers: [], authUrl: null });
  let loading = $state(true);
  let busy = $state(false);
  let authUrl = $state('');
  let advertiseSubnet = $state('');
  let exitNode = $state(false);
  /** The address of the internet line when it is in the range Tailscale uses for its own devices (TS-02). */
  let sameRange = $state('');

  async function load() {
    loading = true;
    try { st = await loadTailscale(); authUrl = st.authUrl ?? ''; }
    finally { loading = false; }
  }
  onMount(() => {
    void load();
    void getWan().then(
      (w) => (sameRange = isCgnatIp(w.ipv4) ? (w.ipv4 ?? '') : ''),
      () => undefined // no answer, no remark
    );
  });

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
      await setTailscaleOptions(advertiseSubnet, exitNode);
      advertiseSubnet = ''; exitNode = false;
      toast(tr('tailscale.tailscaleOptionsUpdated', 'Tailscale options updated'));
      return true;
    } catch (e) { toast.error(errorText(e, tr('tailscale.couldNotApplyOptions', 'Could not apply the Tailscale options'))); return false; }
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
  <h1>{$pageMeta.title}</h1>
  <p>{tr('tailscale.aPrivateMeshVpnReach', 'A private mesh VPN. Reach your home devices from anywhere with no port forwarding.')}</p>
</div></div>

{#if loading}
  <div class="panel"><div class="panel-b u-grid u-gap-12"><div class="skel u-h-80"></div></div></div>
{:else if !st.installed}
  <NotInstalled feature={tr('tailscale.tailscale', 'Tailscale')} pkg="tailscale" then={tr('tailscale.thenComeBackHereTo', 'then come back here to sign in.')} detail={st.reason || ''} />
{:else}
  {#if sameRange}
    <Notice>
      <b>{tr('tailscale.sameRange', 'Your provider uses the same address range as Tailscale.')}</b>
      {tr('tailscale.sameRangeWhy', 'The internet line has the address {ip}, and 100.64.0.0/10 is also the range of Tailscale devices. If the internet or name lookups fail while Tailscale is connected, this is a likely reason.', { ip: sameRange })}
    </Notice>
  {/if}
  <div class="panel u-mb-18"><div class="panel-b u-flex u-items-center u-gap-16 u-flex-wrap">
    <div class="devicon u-w-52 u-h-52"><Icon name="i-vpn" size={24} /></div>
    <div class="u-flex-1 u-min-w-200">
      <div class="u-fs-15 u-fw-700 u-flex u-items-center u-gap-10 u-flex-wrap">
        {tr('tailscale.tailscale', 'Tailscale')} <span class="statechip {stateClass[st.state]}">{stateLabel[st.state]}</span>
      </div>
      <Facts class="u-mt-10">
        <dt>{tr('tailscale.tailscaleIp', 'Tailscale IP')}</dt><dd>{st.selfIp || '—'}</dd>
        <dt>{tr('tailscale.tailnet', 'Tailnet')}</dt><dd>{st.tailnet || '—'}</dd>
      </Facts>
    </div>
    {#if !$session.readOnly}
      {#if st.state === 'running'}
        <button class="btn" onclick={disconnect} disabled={busy}>{tr('tailscale.disconnect', 'Disconnect')}</button>
      {:else}
        <button class="btn primary" onclick={connect} disabled={busy}>{tr('common.connect', 'Connect')}</button>
      {/if}
    {/if}
  </div></div>

  {#if authUrl}
    <div class="panel u-mb-18"><div class="panel-b">
      <div class="form-row"><div class="lbl">{tr('tailscale.finishLogin', 'Finish login')}<Help text={tr('tailscale.openThisLinkInAny', 'Open this link in any browser and sign in to authorise this router.')} /></div>
        <div class="ctl u-flex u-gap-8 u-items-center u-flex-wrap">
          <a href={authUrl} target="_blank" rel="noopener" class="mono u-break-break-all">{authUrl}</a>
          <button class="btn sm" onclick={() => copy(authUrl)}>{tr('common.copy', 'Copy')}</button>
        </div>
      </div>
    </div></div>
  {/if}

  {#if st.state === 'running' && !$session.readOnly}
    <div class="panel u-mb-18">
      <div class="panel-h"><h2>{tr('tailscale.subnetRouterExitNode', 'Subnet Router & Exit Node')}</h2></div>
      <div class="panel-b">
        <div class="form-row"><div class="lbl">{tr('tailscale.advertiseLanSubnet', 'Advertise LAN subnet')}<Help text={tr('tailscale.exposeYourHomeLanE', 'Expose your home LAN (e.g. 192.168.1.0/24) to your Tailscale devices.')} /></div>
          <div class="ctl"><input type="text" class="mono" bind:value={advertiseSubnet} placeholder={EXAMPLE.lanSubnet} /></div></div>
        <div class="form-row"><div class="lbl">{tr('tailscale.actAsExitNode', 'Act as Exit Node')}<Help text={tr('tailscale.letRemoteTailscaleDevicesRoute', 'Let remote Tailscale devices route all their internet traffic through your home router.')} /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={exitNode} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-actions"><button class="btn primary" onclick={applyOptions} disabled={busy}>{tr('tailscale.applyOptions', 'Apply options')}</button></div>
      </div>
    </div>
  {/if}

  <div class="panel">
    <div class="panel-h"><h2>{tr('tailscale.machines', 'Machines')}</h2><span class="sub"><PrivateNumbers text={st.peers.length} /></span></div>
    <div class="u-ox-auto"><table class="clients">
      <thead><tr><th>{tr('tailscale.machine', 'Machine')}</th><th>{tr('tailscale.tailscaleIp', 'Tailscale IP')}</th><th>OS</th><th class="u-text-right">{tr('common.status', 'Status')}</th></tr></thead>
      <tbody>
        {#each st.peers as p, ki (ki)}
          <tr class="u-cursor-default">
            <td><b class="u-fw-600">{p.name}</b>{#if p.self}<span class="statechip st-ok u-ml-8 u-p-1-7 u-fs-11">{tr('tailscale.thisRouter', 'This router')}</span>{/if}</td>
            <td class="mono">{p.ip || '—'}</td>
            <td>{p.os || '—'}</td>
            <td class="u-text-right"><span class="statechip {p.online ? 'st-ok' : 'st-paused'}">{p.online ? tr('common.online', 'Online') : tr('common.offline', 'Offline')}</span></td>
          </tr>
        {/each}
        {#if !st.peers.length}<tr><td colspan="4" class="u-c-muted u-p-22">{tr('tailscale.noMachinesYet', 'No machines yet.')}</td></tr>{/if}
      </tbody>
    </table></div>
  </div>

  <LuciMap maxWidth="none" rows={[
    { what: 'Tailscale daemon status, subnet router, exit node & tailnet peers', luci: 'Services → Tailscale (luci-app-tailscale-community) · System → Startup (tailscale)', config: '/etc/config/tailscale · tailscale CLI' }
  ]} />
{/if}
