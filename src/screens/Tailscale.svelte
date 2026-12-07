<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadTailscale, tailscaleUp, tailscaleDown, type TsStatus } from '../lib/tailscale';
  import { call } from '../lib/ubus';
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
      if (r.authUrl) { authUrl = r.authUrl; toast('Open the login link to finish connecting'); }
      else { toast('Tailscale connecting…'); }
      await load();
    } catch { toast('Could not start Tailscale', 'error'); }
    finally { busy = false; }
  }
  async function disconnect() {
    busy = true;
    try { await tailscaleDown(); toast('Tailscale disconnected', 'info'); await load(); }
    catch { toast('Could not stop Tailscale', 'error'); }
    finally { busy = false; }
  }
  async function applyOptions(): Promise<boolean> {
    busy = true;
    try {
      const params = ['set', '--accept-routes'];
      if (advertiseSubnet.trim()) params.push(`--advertise-routes=${advertiseSubnet.trim()}`);
      if (exitNode) params.push('--advertise-exit-node');
      else params.push('--advertise-exit-node=false');
      await call('file', 'exec', { command: '/usr/sbin/tailscale', params }, { retries: 0 }).catch(() =>
        call('file', 'exec', { command: '/usr/bin/tailscale', params }, { retries: 0 })
      );
      advertiseSubnet = ''; exitNode = false;
      toast('Tailscale options updated');
      return true;
    } catch { toast('Could not apply Tailscale options (check ACL for tailscale set)', 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Tailscale options',
    isDirty: () => !$session.readOnly && st.state === 'running' && Boolean(advertiseSubnet.trim() || exitNode),
    save: applyOptions,
    discard: () => { advertiseSubnet = ''; exitNode = false; }
  }));
  function copy(text: string) {
    navigator.clipboard?.writeText(text).then(() => toast('Copied'), () => {});
  }

  const stateLabel: Record<TsStatus['state'], string> = {
    running: 'Connected', stopped: 'Disconnected', needslogin: 'Needs login', unknown: 'Unknown'
  };
  const stateClass: Record<TsStatus['state'], string> = {
    running: 'ok', stopped: 'off', needslogin: 'warn', unknown: 'off'
  };
</script>

<div class="page-head"><div>
  <div class="breadcrumb">VPN</div>
  <h1>Tailscale</h1>
  <p>A private mesh VPN. Reach your home devices from anywhere with no port forwarding.</p>
</div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:80px"></div></div></div>
{:else if !st.installed}
  <div class="panel"><div class="panel-b">
    <div class="caution"><Icon name="i-vpn" size={20} /><span>Tailscale isn't available on this router. Install the <span class="mono">tailscale</span> package from Software.</span></div>
    {#if st.reason}<div class="hint mono" style="margin-top:10px;white-space:pre-wrap">{st.reason}</div>{/if}
  </div></div>
{:else}
  <div class="panel" style="margin-bottom:18px"><div class="panel-b" style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
    <div class="devicon" style="width:52px;height:52px"><Icon name="i-vpn" size={24} /></div>
    <div style="flex:1;min-width:200px">
      <div style="font-size:15px;font-weight:700;display:flex;align-items:center;gap:10px">
        Tailscale <span class="statechip {stateClass[st.state]}">{stateLabel[st.state]}</span>
      </div>
      <div class="hint mono">{st.selfIp || '—'}{#if st.tailnet} · {st.tailnet}{/if}</div>
    </div>
    {#if !$session.readOnly}
      {#if st.state === 'running'}
        <button class="btn" on:click={disconnect} disabled={busy}>Disconnect</button>
      {:else}
        <button class="btn primary" on:click={connect} disabled={busy}>Connect</button>
      {/if}
    {/if}
  </div></div>

  {#if authUrl}
    <div class="panel" style="margin-bottom:18px"><div class="panel-b">
      <div class="form-row"><div class="lbl">Finish login<Help text="Open this link in any browser and sign in to authorise this router." /></div>
        <div class="ctl" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <a href={authUrl} target="_blank" rel="noopener" class="mono" style="word-break:break-all">{authUrl}</a>
          <button class="btn sm" on:click={() => copy(authUrl)}>Copy</button>
        </div>
      </div>
    </div></div>
  {/if}

  {#if st.state === 'running' && !$session.readOnly}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>Subnet Router &amp; Exit Node</h2></div>
      <div class="panel-b">
        <div class="form-row"><div class="lbl">Advertise LAN subnet<Help text="Expose your home LAN (e.g. 192.168.1.0/24) to your Tailscale devices." /></div>
          <div class="ctl"><input type="text" class="mono" bind:value={advertiseSubnet} placeholder="192.168.1.0/24" /></div></div>
        <div class="form-row"><div class="lbl">Act as Exit Node<Help text="Let remote Tailscale devices route all their internet traffic through your home router." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={exitNode} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-actions"><button class="btn primary" on:click={applyOptions} disabled={busy}>Apply options</button></div>
      </div>
    </div>
  {/if}

  <div class="panel">
    <div class="panel-h"><h2>Machines</h2><span class="sub">{st.peers.length}</span></div>
    <div style="overflow-x:auto"><table class="clients">
      <thead><tr><th>Machine</th><th>Tailscale IP</th><th>OS</th><th style="text-align:right">Status</th></tr></thead>
      <tbody>
        {#each st.peers as p}
          <tr style="cursor:default">
            <td><b style="font-weight:600">{p.name}</b>{#if p.self}<span class="appbadge">this router</span>{/if}</td>
            <td class="mono">{p.ip || '—'}</td>
            <td>{p.os || '—'}</td>
            <td style="text-align:right"><span class="statechip {p.online ? 'ok' : 'off'}">{p.online ? 'online' : 'offline'}</span></td>
          </tr>
        {/each}
        {#if !st.peers.length}<tr><td colspan="4" style="color:var(--muted);padding:22px">No machines yet.</td></tr>{/if}
      </tbody>
    </table></div>
  </div>

  <LuciMap maxWidth="none" rows={[
    { what: 'Tailscale daemon status, subnet router, exit node & tailnet peers', luci: 'System → Startup (tailscale) & Status → Overview (tailscale0 interface)', config: '/etc/config/tailscale · tailscale CLI' }
  ]} />
{/if}

<style>
  .statechip { font-size: 12px; font-weight: 700; padding: 3px 10px; border-radius: 999px; }
  .statechip.ok { background: rgba(23,178,106,.15); color: #0f7a4a; }
  .statechip.warn { background: rgba(247,144,9,.16); color: #b45309; }
  .statechip.off { background: var(--panel-2); color: var(--muted); }
  .appbadge { margin-left: 7px; font-size: 11px; font-weight: 700; letter-spacing: .3px; text-transform: uppercase; color: var(--accent-deep); background: var(--accent-soft); padding: 2px 7px; border-radius: 999px; }
  :root[data-theme="dark"] .appbadge { color: #60a5fa; }
  :root[data-theme="dark"] .statechip.ok { color: var(--good); }
  :root[data-theme="dark"] .statechip.warn { color: var(--warn); }
</style>
