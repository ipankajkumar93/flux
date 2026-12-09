<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Modal from '../components/Modal.svelte';
  import { applyWiredAp, finalizeApServices, loadApState, type ApState } from '../lib/apMode';
  import { startRollbackConfirm } from '../lib/confirm';
  import { go, session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { call } from '../lib/ubus';
  import { isIpv4 } from '../lib/validate';

  interface MeshStatus {
    role?: string;
    backhaul?: string;
    roaming?: boolean;
    mode?: string;
    join_code?: string;
  }

  interface MeshInfo {
    monitor_join?: boolean;
    engine?: string;
    usteer?: boolean;
    dawn?: boolean;
  }

  interface MeshNode {
    name?: string;
    ip?: string;
    role?: string;
    mode?: string;
    backhaul?: string;
    signal?: string | number;
    self?: boolean;
  }

  let loading = true;
  let refreshingNodes = false;
  let joining = false;
  let promoting = false;
  let meshInstalled = false;
  let meshStatus: MeshStatus | null = null;
  let meshInfo: MeshInfo = {};
  let meshNodes: MeshNode[] = [];
  let apState: ApState | null = null;
  let joinCodeEl: HTMLInputElement | null = null;

  let joinCodeInput = '';
  let joinModalOpen = false;
  let joinStep: 'choose' | 'adopt' = 'choose';
  let apProto: 'static' | 'dhcp' = 'static';
  let apIp = '192.168.1.2';
  let apGw = '192.168.1.1';

  $: addedRouters = meshNodes.filter((n) => !n.self);

  function suggestSatIp(ip?: string): string {
    const p = String(ip || '').split('.');
    if (p.length === 4) {
      if (p[3] !== '1') return p.join('.');
      p[3] = '2';
      return p.join('.');
    }
    return '192.168.1.2';
  }

  function suggestGw(ip: string): string {
    const p = String(ip || '').split('.');
    if (p.length === 4) {
      p[3] = '1';
      return p.join('.');
    }
    return '192.168.1.1';
  }

  function routerModeLabel(n: MeshNode): string {
    if (n.mode === 'monitor') return 'Monitor';
    if (n.role === 'controller') return 'Main router';
    return 'Adopted AP';
  }

  async function load(forceRefresh = false) {
    if (forceRefresh) {
      refreshingNodes = true;
    } else {
      loading = true;
    }
    try {
      const res = await call<MeshStatus>('flux.mesh', 'status', {}, { retries: 0 });
      meshInstalled = true;
      meshStatus = res ?? {};
      const [infoRes, nodesRes, apRes] = await Promise.all([
        call<MeshInfo>('flux.mesh', 'info', {}, { retries: 0 }).catch(() => ({})),
        call<{ nodes?: MeshNode[] }>('flux.mesh', 'nodes', forceRefresh ? { refresh: true } : {}, { retries: 0 }).catch(() => ({ nodes: [] })),
        loadApState().catch(() => null)
      ]);
      meshInfo = infoRes ?? {};
      meshNodes = Array.isArray(nodesRes?.nodes) ? nodesRes.nodes : [];
      apState = apRes;
      if (apState && !forceRefresh) {
        apProto = apState.lanProto === 'dhcp' ? 'dhcp' : 'static';
        apIp = suggestSatIp(apState.lanIp);
        apGw = apState.lanGateway || suggestGw(apIp);
      }
    } catch {
      meshInstalled = false;
      meshStatus = null;
      meshInfo = {};
      meshNodes = [];
      apState = null;
    } finally {
      loading = false;
      refreshingNodes = false;
    }
  }

  onMount(() => { void load(false); });

  async function copyJoinCode() {
    const code = (meshStatus?.join_code ?? '').trim();
    if (!code) {
      toast('No join code yet', 'info');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        toast('Join code copied', 'success');
        return;
      }
    } catch {
      // Fallback below for non-HTTPS contexts
    }
    if (joinCodeEl) {
      joinCodeEl.focus();
      joinCodeEl.select();
    }
    try {
      if (typeof document !== 'undefined' && document.execCommand?.('copy')) {
        toast('Join code copied', 'success');
        return;
      }
    } catch {
      // Fall through to manual copy prompt
    }
    toast('Select and copy the code', 'info');
  }

  async function makeMainRouter() {
    if ($session.readOnly || promoting || joining) return;
    promoting = true;
    try {
      await call('flux.mesh', 'set_role', { role: 'controller', backhaul: 'wired' }, { retries: 0 });
      toast('This router is now the mesh main', 'success');
      await load();
    } catch (err: any) {
      toast(err?.message || 'Could not change mesh role', 'error');
    } finally {
      promoting = false;
    }
  }

  function openJoinModal() {
    if ($session.readOnly || joining || promoting) return;
    if (!joinCodeInput.trim()) {
      toast('Paste the join code first', 'error');
      return;
    }
    if (apState) {
      apProto = apState.lanProto === 'dhcp' ? 'dhcp' : 'static';
      apIp = suggestSatIp(apState.lanIp);
      apGw = apState.lanGateway || suggestGw(apIp);
    }
    joinStep = 'choose';
    joinModalOpen = true;
  }

  function cancelJoinModal() {
    if (joining) return;
    if (joinStep === 'adopt') {
      joinStep = 'choose';
      return;
    }
    joinModalOpen = false;
  }

  async function runMonitorJoin() {
    if ($session.readOnly || joining) return;
    const codeVal = joinCodeInput.trim();
    if (!codeVal) {
      toast('Paste the join code first', 'error');
      return;
    }
    if (!meshInfo?.monitor_join) {
      toast('Update flux-mesh on this router before using Monitor mode so Wi-Fi settings stay unchanged.', 'error');
      return;
    }

    joining = true;
    try {
      const r = await call<{ ok?: boolean; message?: string }>(
        'flux.mesh',
        'join',
        { code: codeVal, monitor: true },
        { retries: 0 }
      );
      if (!r || !r.ok) {
        toast(r?.message || "That join code isn't valid", 'error');
        return;
      }
      joinModalOpen = false;
      joinCodeInput = '';
      toast(r.message || 'Added to network in Monitor mode', 'success');
      await load();
    } catch (err: any) {
      toast(err?.message || 'Could not add router in Monitor mode', 'error');
    } finally {
      joining = false;
    }
  }

  async function runAdoptJoin() {
    if ($session.readOnly || joining) return;
    const codeVal = joinCodeInput.trim();
    if (!codeVal) {
      toast('Paste the join code first', 'error');
      return;
    }

    const alreadyAp = apState?.currentMode === 'wired_ap';
    const doSwitchAp = Boolean(apState && !alreadyAp);
    const cleanIp = apIp.trim();
    const cleanGw = apGw.trim();

    if (doSwitchAp && apProto === 'static') {
      if (!isIpv4(cleanIp)) {
        toast('Enter a valid AP IP address (e.g. 192.168.1.2)', 'error');
        return;
      }
      if (cleanGw && !isIpv4(cleanGw)) {
        toast('Enter a valid main router gateway IP', 'error');
        return;
      }
    }

    joining = true;
    try {
      const r = await call<{ ok?: boolean; ssid?: string; message?: string }>(
        'flux.mesh',
        'join',
        { code: codeVal, monitor: false },
        { retries: 0 }
      );
      if (!r || !r.ok) {
        toast(r?.message || "That join code isn't valid", 'error');
        return;
      }
      joinModalOpen = false;
      joinCodeInput = '';
      toast(r.message || 'Joined the mesh', 'success');

      if (doSwitchAp && apState) {
        await applyWiredAp({
          state: apState,
          lanProto: apProto,
          lanIp: cleanIp,
          lanNetmask: apState.lanNetmask || '255.255.255.0',
          lanGateway: cleanGw,
          lanDns: cleanGw || apState.lanDns || '192.168.1.1',
          includeWanPort: Boolean(apState.canBridgeWanPort),
          disableServices: true,
          syncWifi: false,
          wifiSsid: r.ssid || '',
          wifiEncryption: 'sae-mixed',
          wifiKey: '',
          fastRoaming: true
        });
        const newIp = apProto === 'static' && cleanIp !== apState.lanIp ? cleanIp : undefined;
        startRollbackConfirm('Wired Access Point & Mesh Join', {
          timeout: 90,
          newIp,
          onKeep: async () => {
            await finalizeApServices(true);
            await load();
          },
          onRevert: load
        });
        return;
      }

      await load();
    } catch (err: any) {
      toast(err?.message || 'Could not adopt router into mesh', 'error');
    } finally {
      joining = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Network</div>
    <h1>Beacons</h1>
    <p>Centralized management, adoption, and health monitoring for all access points across your network.</p>
  </div>
</div>

{#if loading}
  <div class="panel" style="max-width:780px;margin-bottom:16px">
    <div class="panel-h"><h2>Add another router</h2><span class="sub">extend coverage</span></div>
    <div class="panel-b"><div class="skel" style="height:108px"></div></div>
  </div>
{:else if !meshInstalled}
  <div class="panel" style="max-width:780px;margin-bottom:16px">
    <div class="panel-h"><h2>Add another router</h2><span class="sub">extend coverage</span></div>
    <div class="panel-b">
      <p style="margin:0 0 6px"><b>Mesh isn't set up on this router yet.</b></p>
      <p class="hint" style="margin:0 0 14px">
        Install the <span class="mono">flux-mesh</span> package (<span class="mono">apk add flux-mesh</span>) to add satellite routers or join an existing mesh.
      </p>
      <button class="btn primary" type="button" on:click={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
    </div>
  </div>
{:else if meshStatus?.role === 'controller'}
  <div class="panel" style="max-width:780px;margin-bottom:16px">
    <div class="panel-h">
      <h2>Add another router</h2>
      <span class="sub">extend coverage</span>
    </div>
    <div class="panel-b">
      <ol style="margin:0 0 8px;padding-left:20px;line-height:1.9">
        <li>Install Flux + <span class="mono">flux-mesh</span> on the second router.</li>
        <li>Open Beacons → <b>Join an existing mesh</b> on the second router and paste this code (we’ll sync Wi-Fi &amp; switch it to Wired Access Point mode).</li>
        <li>Connect an Ethernet cable from any LAN port on this router to the second router.</li>
      </ol>
      <div class="form-row" style="border:0;padding-bottom:0">
        <label class="lbl" for="beacon-join-code">Join code</label>
        <div class="ctl" style="flex-wrap:nowrap">
          <input
            id="beacon-join-code"
            bind:this={joinCodeEl}
            type="text"
            class="mono"
            readonly
            value={meshStatus?.join_code || ''}
            style="flex:1 1 0;min-width:0"
          />
          <button class="btn" type="button" style="min-width:96px;flex:0 0 auto" on:click={copyJoinCode}>Copy</button>
        </div>
      </div>
    </div>
  </div>
{:else if meshStatus?.role === 'agent'}
  <div class="panel" style="max-width:780px;margin-bottom:16px">
    <div class="panel-h">
      <h2>Joined to mesh</h2>
      <span class="sub">Mesh point</span>
    </div>
    <div class="panel-b">
      <p style="margin:0 0 6px"><b>This router is already part of a mesh network.</b></p>
      <p class="hint" style="margin:0 0 14px">
        Manage roaming settings, inspect mesh routers, or leave this mesh from Mesh Wi-Fi.
      </p>
      <button class="btn primary" type="button" on:click={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
    </div>
  </div>
{:else}
  <div class="panel" style="max-width:780px;margin-bottom:16px">
    <div class="panel-h">
      <h2>Add another router</h2>
      <span class="sub">extend coverage</span>
    </div>
    <div class="panel-b">
      <p style="margin:0 0 6px"><b>This router is currently standalone.</b></p>
      <p class="hint" style="margin:0 0 14px">
        Make this router the main mesh controller to generate a Join code for adding satellite routers.
      </p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button
          class="btn primary"
          type="button"
          disabled={promoting || joining || $session.readOnly}
          on:click={makeMainRouter}
        >{promoting ? 'Setting up…' : 'Make this the main router'}</button>
        <button class="btn" type="button" on:click={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
      </div>
    </div>
  </div>

  <div class="panel" style="max-width:780px;margin-bottom:16px">
    <div class="panel-h">
      <h2>Join an existing mesh</h2>
      <span class="sub">for a satellite router</span>
    </div>
    <div class="panel-b">
      <div class="form-row" style="border:0;padding-bottom:8px">
        <label class="lbl" for="beacon-join-input">Join code<small>from the main router’s Beacons page</small></label>
        <div class="ctl" style="flex-wrap:nowrap">
          <input
            id="beacon-join-input"
            type="text"
            class="mono"
            bind:value={joinCodeInput}
            placeholder="paste code"
            disabled={joining || promoting || $session.readOnly}
            style="flex:1 1 0;min-width:0"
          />
          <button
            class="btn primary"
            type="button"
            style="min-width:96px;flex:0 0 auto"
            disabled={joining || promoting || $session.readOnly || !joinCodeInput.trim()}
            on:click={openJoinModal}
          >{joining ? 'Working…' : 'Join'}</button>
        </div>
      </div>

      <div class="hint" style="margin-top:4px">
        Clicking <b>Join</b> lets you <b>Adopt</b> (Wired Access Point + Wi-Fi sync) or <b>Monitor</b> (add to network without changing settings).
      </div>
    </div>
  </div>
{/if}

{#if !loading && meshInstalled}
  <div class="panel" style="max-width:780px;margin-bottom:16px">
    <div class="panel-h">
      <h2>Added routers</h2>
      <span class="sub">{addedRouters.length}</span>
      <button
        class="btn sm ghost"
        type="button"
        style="min-width:auto;height:30px;padding:0 10px"
        disabled={refreshingNodes}
        on:click={() => load(true)}
      >{refreshingNodes ? 'Refreshing…' : 'Refresh'}</button>
    </div>
    {#if !addedRouters.length}
      <div class="panel-b">
        <p class="hint" style="margin:0">No added routers discovered yet.</p>
      </div>
    {:else}
      <div class="tbl-desktop" style="overflow-x:auto">
        <table class="clients">
          <thead>
            <tr><th>Router</th><th>Mode</th><th>Link</th><th style="text-align:right">Actions</th></tr>
          </thead>
          <tbody>
            {#each addedRouters as node}
              <tr>
                <td>
                  <div class="cname">
                    <span class="mi"><Icon name="d-router" size={17} /></span>
                    <span><b>{node.name || node.ip || 'Router'}</b><small class="mono">{node.ip || '—'}</small></span>
                  </div>
                </td>
                <td><span class="statechip {node.mode === 'monitor' ? 'st-sched' : 'st-ok'}">{routerModeLabel(node)}</span></td>
                <td>
                  {#if node.signal != null && node.signal !== ''}
                    <span class="mono">{node.signal} dBm</span>
                  {:else}
                    <span class="chip" style="margin:0">{node.backhaul === 'wireless' ? 'Wireless' : 'Wired'}</span>
                  {/if}
                </td>
                <td style="text-align:right">
                  <div style="display:inline-flex;gap:8px;align-items:center">
                    <button
                      class="btn sm"
                      type="button"
                      style="min-width:auto;height:30px;padding:0 11px"
                      disabled={$session.readOnly}
                      on:click={() => toast('Manage router action will be wired next.', 'info')}
                    >Manage</button>
                    <button
                      class="btn sm danger"
                      type="button"
                      style="min-width:auto;height:30px;padding:0 11px"
                      disabled={$session.readOnly}
                      on:click={() => toast('Remove router action will be wired next.', 'info')}
                    >Remove</button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <div class="mcard-list">
        {#each addedRouters as node}
          <div class="mcard">
            <div class="mcard-h">
              <div class="cname" style="min-width:0">
                <span class="mi"><Icon name="d-router" size={17} /></span>
                <span><b>{node.name || node.ip || 'Router'}</b><small class="mono">{node.ip || '—'}</small></span>
              </div>
              <span class="statechip {node.mode === 'monitor' ? 'st-sched' : 'st-ok'}">{routerModeLabel(node)}</span>
            </div>
            <div class="mcard-meta">
              <span>Link: {node.signal != null && node.signal !== '' ? `${node.signal} dBm` : (node.backhaul === 'wireless' ? 'Wireless' : 'Wired')}</span>
            </div>
            <div class="mcard-actions">
              <button
                class="btn sm"
                type="button"
                disabled={$session.readOnly}
                on:click={() => toast('Manage router action will be wired next.', 'info')}
              >Manage</button>
              <button
                class="btn sm danger"
                type="button"
                disabled={$session.readOnly}
                on:click={() => toast('Remove router action will be wired next.', 'info')}
              >Remove</button>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<Modal
  open={joinModalOpen}
  title={joinStep === 'adopt' ? 'Adopt router (Wired Access Point)' : 'Add router to mesh'}
  busy={joining}
  onConfirm={() => { if (joinStep === 'adopt') void runAdoptJoin(); }}
  onCancel={cancelJoinModal}
>
  {#if joinStep === 'choose'}
    <p style="margin:0 0 12px">Choose how this router should join the network:</p>
    <div class="ro-box" style="width:100%;margin-bottom:6px">
      <div class="ro-row">
        <span class="ro-tag">Adopt</span>
        <span class="ro-sub">Syncs main router’s Wi-Fi &amp; 802.11r roaming and converts this router into Wired Access Point mode.</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Monitor</span>
        <span class="ro-sub">Adds this router to the network in monitor mode without changing its Wi-Fi, LAN, WAN, or firewall settings.</span>
      </div>
    </div>
  {:else}
    {@const alreadyAp = apState?.currentMode === 'wired_ap'}
    {#if apState && !alreadyAp}
      <p style="margin:0 0 8px">
        This will switch the router into <b>Wired Access Point mode</b> (turn off DHCPv4, IPv6 RA/DHCPv6, WAN, and firewall) and sync your main router’s Wi-Fi name, password, security, and 802.11r fast roaming.
      </p>
      <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
        <label class="lbl" for="beacon-ap-proto">Access Point IP</label>
        <select id="beacon-ap-proto" bind:value={apProto} disabled={joining} style="width:100%">
          <option value="static">Fixed IP (Recommended)</option>
          <option value="dhcp">Automatic (DHCP from main router)</option>
        </select>
      </div>
      {#if apProto === 'static'}
        <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
          <label class="lbl" for="beacon-ap-ip">AP IP address</label>
          <input id="beacon-ap-ip" type="text" class="mono" bind:value={apIp} disabled={joining} style="width:100%" />
        </div>
        <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0;border:0">
          <label class="lbl" for="beacon-ap-gw">Main router gateway</label>
          <input id="beacon-ap-gw" type="text" class="mono" bind:value={apGw} disabled={joining} style="width:100%" />
        </div>
      {/if}
    {:else if alreadyAp}
      <p style="margin:0 0 8px">
        This router is already in <b>Wired Access Point mode</b>. Adopting it will sync your main router’s Wi-Fi name, password, security, and 802.11r fast roaming across every radio.
      </p>
    {:else}
      <p style="margin:0 0 8px">
        Adopting will sync your main router’s Wi-Fi name, password, security, and 802.11r fast roaming across every radio.
      </p>
    {/if}
  {/if}

  <div slot="actions" style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;width:100%">
    {#if joinStep === 'choose'}
      <button class="btn" type="button" disabled={joining} on:click={cancelJoinModal}>Cancel</button>
      <button class="btn" type="button" disabled={joining} on:click={runMonitorJoin}>
        {joining ? 'Adding…' : 'Monitor'}
      </button>
      <button class="btn primary" type="button" disabled={joining} on:click={() => { joinStep = 'adopt'; }}>Adopt</button>
    {:else}
      <button class="btn" type="button" disabled={joining} on:click={cancelJoinModal}>Cancel</button>
      <button class="btn primary" type="button" disabled={joining} on:click={runAdoptJoin}>
        {joining ? 'Adding…' : 'Add to Mesh'}
      </button>
    {/if}
  </div>
</Modal>

<div class="panel" style="max-width:780px">
  <div class="panel-h">
    <div style="display:flex;align-items:center;gap:10px">
      <span class="hcard-ic tone-cyan" style="width:32px;height:32px;border-radius:9px" aria-hidden="true">
        <Icon name="i-beacon" size={17} />
      </span>
      <h2>Access Point Fleet Control</h2>
    </div>
    <span class="statechip st-sched">Planned</span>
  </div>
  <div class="panel-b">
    <p style="margin:0 0 14px;color:var(--ink-dim);line-height:1.55">
      This hub will provide a single control plane for every wired and wireless access point on your LAN — adopting new nodes, syncing SSIDs and channels, and tracking per-AP client load and roaming health.
    </p>

    <div class="ro-box" style="width:100%;margin-bottom:18px">
      <div class="ro-row">
        <span class="ro-tag">Discovery</span>
        <span class="ro-val">Automatic detection of OpenWrt APs and mesh satellites on your local network</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Sync</span>
        <span class="ro-val">Push shared Wi-Fi networks, VLANs, and fast-roaming settings fleet-wide</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Telemetry</span>
        <span class="ro-val">Per-beacon link speed, channel utilization, firmware version, and connected clients</span>
      </div>
    </div>

    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn primary" type="button" on:click={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
      <button class="btn" type="button" on:click={() => go('hub-wifi', 'apmode')}>Open Operation Mode ›</button>
    </div>
  </div>
</div>

<LuciMap
  maxWidth="780px"
  rows={[
    { what: 'Add another router / Join an existing mesh', luci: 'Network → Wireless (flux-mesh rpcd)', config: 'flux.mesh status / join' },
    { what: 'Wired Access Point conversion', luci: 'Network → Interfaces / DHCP and DNS', config: '/etc/config/network / dhcp' },
    { what: 'Mesh Wi-Fi & AP Operation Mode', luci: 'Network → Wireless / Interfaces', config: '/etc/config/wireless' }
  ]}
/>
