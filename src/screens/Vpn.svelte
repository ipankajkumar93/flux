<script lang="ts">
  import { WG_DEFAULT_PEER_IP, WG_DEFAULT_SUBNET } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import QrCode from '../components/QrCode.svelte';
  import TagInput from '../components/TagInput.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    loadVpn, createWgServer, generatePeerConfig, setWgEnabled, addPeer, deletePeer, nextFreePeerIp,
    setOvpnEnabled, deleteOvpn, addOvpnClient, addWgClient, deleteWgClient,
    addPbrPolicy, deletePbrPolicy, type VpnState, type WgIface
  } from '../lib/vpn';
  import { generateWgKeypair } from '../lib/wgKeys';
  import { getWan, getClients, formatBytes, type Client } from '../lib/net';
  import { loadInterfaces, type NetInterfaceStatus } from '../lib/lan';
  import { isIpv4, isIntIn } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { go, session } from '../lib/stores';

  let state: VpnState = { wg: [], ovpn: [], pbrInstalled: false, pbrPolicies: [] };
  let clients: Client[] = [];
  let ifaces: NetInterfaceStatus[] = [];
  let wanIp = '';
  let loading = true;
  let error = '';
  let busy = false;

  let section: 'server' | 'client' | 'routing' = 'server';
  let serverProto: 'wireguard' | 'openvpn' = 'wireguard';

  // WireGuard server wizard
  let srvSubnet = WG_DEFAULT_SUBNET;
  let srvPort = '51820';

  // Add WireGuard peer (with auto keygen + QR export)
  let addingFor = '';
  let pName = '', pKey = '', pIp = '';
  let generatedPriv = '';
  let qrConfig = '';

  // Add client connection
  let cName = '';
  let cType: 'ovpn' | 'wg' = 'ovpn';
  let cConfig = '';

  // Policy routing draft
  let pbrName = '', pbrSrc = '', pbrIf = 'wan';

  async function load() {
    loading = true;
    try {
      const [v, w, cl, ifs] = await Promise.all([
        loadVpn(),
        getWan().catch(() => ({ ipv4: '' }) as any),
        getClients().catch(() => []),
        loadInterfaces().catch(() => [] as NetInterfaceStatus[])
      ]);
      state = v; wanIp = w?.ipv4 || ''; clients = cl; ifaces = ifs; error = '';
    } catch { error = 'Could not read the VPN configuration.'; }
    finally { loading = false; }
  }
  onMount(load);

  $: serverWg = state.wg.filter((w) => w.role !== 'client');
  $: serverOvpn = state.ovpn.filter((o) => o.role !== 'client');
  $: clientWg = state.wg.filter((w) => w.role === 'client');
  $: clientOvpn = state.ovpn.filter((o) => o.role === 'client');
  $: otherPbrIfaces = ifaces.filter(
    (i) => i.name && i.name !== 'loopback' && i.name !== 'lan' && i.name !== 'wan' && !clientWg.some((w) => w.name === i.name)
  );

  // Returns whether the action succeeded, so callers never show a QR or clear a form after a failure (C-63).
  async function wrap(fn: () => Promise<void>, ok: string): Promise<boolean> {
    busy = true;
    try { await fn(); toast(ok); await load(); return true; }
    catch (e) { toast((e instanceof Error && e.message) || 'Could not complete the change.', 'error'); return false; }
    finally { busy = false; }
  }

  async function setupWgServer() {
    if (!isIntIn(srvPort, 1, 65535)) { toast('Port must be 1–65535', 'error'); return; }
    await wrap(async () => { await createWgServer(srvSubnet.trim(), srvPort.trim()); }, 'WireGuard server created');
  }

  function startAddPeer(w: WgIface) {
    addingFor = w.id;
    pName = '';
    pIp = nextFreePeerIp(w.addresses[0] || WG_DEFAULT_SUBNET, w.peers); // never a live peer's address (C-65)
    const kp = generateWgKeypair();
    generatedPriv = kp.privateKey;
    pKey = kp.publicKey;
  }

  async function addWgPeer(w: WgIface) {
    if (!pKey) { toast('Generate or paste a public key', 'error'); return; }
    const conf = generatedPriv && w.publicKey
      ? generatePeerConfig({
          clientPrivateKey: generatedPriv,
          clientIp: pIp || WG_DEFAULT_PEER_IP,
          serverPublicKey: w.publicKey,
          endpointHost: wanIp || 'your-router-ip-or-ddns',
          listenPort: w.listenPort || '51820'
        })
      : '';
    if (!(await wrap(() => addPeer(w.name, pName || 'Device', pKey, pIp || WG_DEFAULT_PEER_IP), 'Device added'))) return;
    if (conf) qrConfig = conf;
    addingFor = ''; pName = pKey = pIp = generatedPriv = '';
  }

  async function addClient() {
    if (!cConfig.trim()) { toast('Paste or import a config', 'error'); return; }
    const name = cName || 'VPN connection';
    if (!(await wrap(() => (cType === 'ovpn' ? addOvpnClient(name, cConfig) : addWgClient(name, cConfig)), 'Connection added'))) return;
    cName = ''; cConfig = '';
  }

  function onFile(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => { cConfig = String(r.result ?? ''); if (!cName) cName = f.name.replace(/\.(ovpn|conf)$/i, ''); };
    r.readAsText(f);
  }

  function downloadConf(text: string) {
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'wireguard-client.conf'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function fmtHandshake(ts?: number): string {
    if (!ts) return 'no handshake';
    const age = Math.max(0, Math.floor(Date.now() / 1000) - ts);
    return age < 60 ? `${age}s ago` : age < 3600 ? `${Math.floor(age / 60)}m ago` : `${Math.floor(age / 3600)}h ago`;
  }

  async function savePbr() {
    if (!pbrSrc.trim() || !isIpv4(pbrSrc.split('/')[0]!)) { toast('Choose a valid device IP', 'error'); return; }
    await wrap(() => addPbrPolicy(pbrName.trim() || pbrSrc, pbrSrc.trim(), pbrIf), 'Routing rule saved');
    pbrName = ''; pbrSrc = '';
  }
</script>

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Host a WireGuard server with QR code sharing, connect out to a VPN provider, or route specific devices.</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:40px"></div><div class="skel" style="height:140px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <div class="seg">
    <button class:active={section === 'server'} on:click={() => (section = 'server')}>Server · let devices in</button>
    <button class:active={section === 'client'} on:click={() => (section = 'client')}>Client · connect out</button>
    <button class:active={section === 'routing'} on:click={() => (section = 'routing')}>VPN Routing</button>
  </div>

  {#if section === 'server'}
    <div class="seg" style="margin-bottom:16px">
      <button class:active={serverProto === 'wireguard'} on:click={() => (serverProto = 'wireguard')}>WireGuard</button>
      <button class:active={serverProto === 'openvpn'} on:click={() => (serverProto = 'openvpn')}>OpenVPN</button>
    </div>

    {#if serverProto === 'wireguard'}
      {#if !serverWg.length && !$session.readOnly}
        <div class="panel" style="max-width:780px">
          <div class="panel-h"><h2>Create WireGuard Server</h2></div>
          <div class="panel-b">
            <p class="hint" style="margin:0 0 12px">Sets up a private <span class="mono">wg0</span> tunnel, generates keys in your browser, and opens the UDP port on the firewall.</p>
            <div class="form-row"><div class="lbl">VPN Subnet</div><div class="ctl"><input type="text" class="mono" bind:value={srvSubnet} /></div></div>
            <div class="form-row"><div class="lbl">Listen port (UDP)</div><div class="ctl"><input type="text" class="mono" bind:value={srvPort} style="width:110px" /></div></div>
            <div class="form-actions"><button class="btn primary" on:click={setupWgServer} disabled={busy}>{busy ? 'Creating…' : 'Create WireGuard server'}</button></div>
          </div>
        </div>
      {/if}
      {#each serverWg as w}
        <div class="panel" style="max-width:780px;margin-bottom:16px">
          <div class="panel-h">
            <h2>{w.name}</h2>
            <span class="statechip {w.disabled ? 'st-paused' : 'st-ok'}">{w.disabled ? 'Disabled' : 'Active'}</span>
            <span class="sub">{w.addresses.join(', ') || 'no address'} · udp/{w.listenPort || '?'}</span>
          </div>
          <div class="panel-b">
            <div class="form-row"><div class="lbl">Enabled</div><div class="ctl"><label class="toggle"><input type="checkbox" checked={!w.disabled} disabled={$session.readOnly} on:change={(e) => wrap(() => setWgEnabled(w.id, e.currentTarget.checked), 'Saved')} /><span class="track"></span><span class="knob"></span></label></div></div>
            {#each w.peers as p}
              <div class="devrow2" style="cursor:default">
                <span class="ic"><Icon name="d-phone" size={18} /></span>
                <span class="dn">
                  <b>{p.description || 'Device'}</b>
                  <small>{p.allowedIps.join(', ')} · {fmtHandshake(p.lastHandshake)}{p.rxBytes != null ? ` · ↓${formatBytes(p.rxBytes)} ↑${formatBytes(p.txBytes ?? 0)}` : ''}</small>
                </span>
                {#if !$session.readOnly}
                  <button class="btn sm" on:click={() => wrap(() => deletePeer(p.id), 'Removed')} disabled={busy}>Remove</button>
                {/if}
              </div>
            {/each}
            {#if !w.peers.length}<p class="hint" style="padding:4px 0">No devices yet.</p>{/if}
            {#if addingFor === w.id}
              <div style="border-top:1px solid var(--line-soft);margin-top:12px;padding-top:14px">
                <div class="form-row"><div class="lbl">Device name</div><div class="ctl"><input type="text" bind:value={pName} placeholder="My phone" /></div></div>
                <div class="form-row"><div class="lbl">Client public key<Help text="Auto-generated in your browser so we can build a ready-to-scan QR code, or paste your own." /></div><div class="ctl"><input type="text" class="mono" bind:value={pKey} style="width:min(360px,100%);min-width:0" /></div></div>
                <div class="form-row"><div class="lbl">Allowed address<Help text="One or more IPv4/IPv6 CIDR subnets routed to this device." /></div><div class="ctl"><TagInput bind:value={pIp} sep=", " placeholder={WG_DEFAULT_PEER_IP} /></div></div>
                <div class="form-actions"><button class="btn" on:click={() => (addingFor = '')}>Cancel</button><button class="btn primary" on:click={() => addWgPeer(w)} disabled={busy}>Add device &amp; get QR</button></div>
              </div>
            {:else if !$session.readOnly}
              <div class="form-actions"><button class="btn primary" on:click={() => startAddPeer(w)}>+ Add device</button></div>
            {/if}
          </div>
        </div>
      {/each}
    {:else}
      {#if !serverOvpn.length}
        <div class="panel"><div class="panel-b"><p class="hint" style="margin:0">No OpenVPN server instance found in <span class="mono">/etc/config/openvpn</span>.</p></div></div>
      {/if}
      {#each serverOvpn as o}
        <div class="panel" style="max-width:780px;margin-bottom:16px"><div class="panel-b" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
          <div class="devicon"><Icon name="i-vpn" size={22} /></div>
          <div style="flex:1;min-width:160px"><b>{o.name}</b> <span class="statechip {o.enabled ? 'st-ok' : 'st-sched'}" style="margin-left:6px">{o.enabled ? 'Active' : 'Off'}</span><div class="hint">OpenVPN · {o.role}</div></div>
          <label class="toggle"><input type="checkbox" checked={o.enabled} disabled={$session.readOnly} on:change={(e) => wrap(() => setOvpnEnabled(o.id, e.currentTarget.checked), 'Saved')} /><span class="track"></span><span class="knob"></span></label>
          {#if !$session.readOnly}<button class="btn sm" on:click={() => wrap(() => deleteOvpn(o.id), 'Removed')} disabled={busy}>Remove</button>{/if}
        </div></div>
      {/each}
    {/if}
  {:else if section === 'client'}
    {#each [...clientWg.map((w) => ({ kind: 'wg', id: w.id, name: w.name, sub: 'WireGuard · ' + (w.disabled ? 'off' : 'on'), enabled: !w.disabled })), ...clientOvpn.map((o) => ({ kind: 'ovpn', id: o.id, name: o.name, sub: 'OpenVPN · ' + (o.enabled ? 'on' : 'off'), enabled: o.enabled }))] as c}
      <div class="devrow2" style="cursor:default;max-width:780px">
        <span class="ic"><Icon name="i-vpn" size={18} /></span>
        <span class="dn"><b>{c.name} <span class="statechip {c.enabled ? 'st-ok' : 'st-sched'}" style="margin-left:6px">{c.enabled ? 'Connected' : 'Off'}</span></b><small>{c.sub}</small></span>
        <label class="toggle"><input type="checkbox" checked={c.enabled} disabled={$session.readOnly || busy}
          on:change={(e) => wrap(() => c.kind === 'wg' ? setWgEnabled(c.id, e.currentTarget.checked) : setOvpnEnabled(c.id, e.currentTarget.checked), e.currentTarget.checked ? 'Connected' : 'Disconnected')} /><span class="track"></span><span class="knob"></span></label>
        {#if !$session.readOnly}
          <button class="btn sm" style="margin-left:4px" on:click={() => wrap(() => c.kind === 'wg' ? deleteWgClient(c.id) : deleteOvpn(c.id), 'Removed')} disabled={busy}>Remove</button>
        {/if}
      </div>
    {/each}
    {#if !$session.readOnly}
      <div class="panel" style="max-width:780px;margin-top:16px">
        <div class="panel-h"><h2>Add a connection</h2></div>
        <div class="panel-b">
          <div class="form-row"><div class="lbl">Name</div><div class="ctl"><input type="text" bind:value={cName} placeholder="e.g. Office VPN" /></div></div>
          <div class="form-row"><div class="lbl">Type</div><div class="ctl"><select bind:value={cType}><option value="ovpn">OpenVPN (.ovpn)</option><option value="wg">WireGuard config</option></select></div></div>
          <div class="form-row"><div class="lbl">Config</div>
            <div class="ctl"><label class="btn" style="cursor:pointer">Import file<input type="file" accept=".ovpn,.conf,.txt" on:change={onFile} style="display:none" /></label><span class="hint">or paste below</span></div></div>
          <textarea bind:value={cConfig} rows="5" placeholder={cType === 'ovpn' ? 'client\ndev tun\nremote vpn.example.com 1194\n…' : '[Interface]\nPrivateKey = …\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = …\nEndpoint = vpn.example.com:51820\nAllowedIPs = 0.0.0.0/0'}></textarea>
          <div class="form-actions"><button class="btn primary" on:click={addClient} disabled={busy}>Add connection</button></div>
        </div>
      </div>
    {/if}
  {:else}
    {#if !state.pbrInstalled}
      <div class="panel" style="max-width:780px"><div class="panel-b">
        <p style="margin:0 0 8px"><b>Per-Device VPN Routing (VPN Director)</b></p>
        <p class="hint" style="margin:0 0 14px">Install the <span class="mono">pbr</span> package to choose which devices route through a VPN tunnel vs. your direct ISP connection.</p>
        <button class="btn primary" on:click={() => go('software')}>Open Software to install pbr ›</button>
      </div></div>
    {:else}
      <div class="panel" style="max-width:780px">
        <div class="panel-h"><h2>Device Routing Policies</h2><span class="sub">pbr</span></div>
        <div class="panel-b">
          {#each state.pbrPolicies as p}
            <div class="devrow2" style="cursor:default">
              <span class="ic"><Icon name="i-vpn" size={18} /></span>
              <span class="dn"><b>{p.name}</b><small class="mono">{p.srcAddr} → {p.iface}</small></span>
              {#if !$session.readOnly}<button class="btn sm ghost" on:click={() => wrap(() => deletePbrPolicy(p.id), 'Removed')}>Remove</button>{/if}
            </div>
          {/each}
          {#if !$session.readOnly}
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
              <select bind:value={pbrSrc} style="flex:1 1 160px;min-width:0"><option value="">Choose device…</option>{#each clients as c}<option value={c.ip}>{c.name} ({c.ip})</option>{/each}</select>
              <input type="text" class="mono" bind:value={pbrSrc} placeholder="or IP (192.168.1.50)" style="flex:1 1 140px;min-width:0" />
              <select bind:value={pbrIf} style="flex:1 1 150px;min-width:0">
                <option value="wan">Direct ISP (wan)</option>
                {#each clientWg as w}<option value={w.name}>VPN: {w.name}</option>{/each}
                {#each otherPbrIfaces as iface}<option value={iface.name}>{iface.name} ({iface.proto || 'interface'})</option>{/each}
              </select>
              <button class="btn primary" on:click={savePbr} disabled={busy}>Add rule</button>
            </div>
          {/if}
        </div>
      </div>
    {/if}
  {/if}

  <LuciMap maxWidth="780px" rows={section === 'server'
    ? (serverProto === 'wireguard'
      ? [
          { what: 'WireGuard server interface, listen port & client peers', luci: 'Network → Interfaces → wg0 → Edit (Peers tab)', config: '/etc/config/network' },
          { what: 'VPN firewall zone & UDP port rule', luci: 'Network → Firewall → General Settings (Zones) / Traffic Rules', config: '/etc/config/firewall' }
        ]
      : [
          { what: 'OpenVPN server instances & toggles', luci: 'VPN → OpenVPN', config: '/etc/config/openvpn' }
        ])
    : section === 'client'
    ? [
        { what: 'WireGuard client tunnel interfaces & peers', luci: 'Network → Interfaces → [WireGuard iface] → Edit', config: '/etc/config/network' },
        { what: 'OpenVPN client profiles & toggles', luci: 'VPN → OpenVPN', config: '/etc/config/openvpn · /etc/openvpn/*.ovpn' }
      ]
    : [
        { what: 'Per-device VPN policy routing (VPN Director)', luci: 'Services → Policy Routing', config: '/etc/config/pbr' }
      ]} />
{/if}

<Modal open={!!qrConfig} title="Scan WireGuard Client Config" confirmLabel="Done" onConfirm={() => { qrConfig = ''; }} onCancel={() => { qrConfig = ''; }}>
  <div style="display:grid;justify-items:center;gap:12px;padding:6px 0">
    <QrCode value={qrConfig} size={200} label="WireGuard client QR code" />
    <button class="btn sm" type="button" on:click={() => downloadConf(qrConfig)}>Download .conf file</button>
    <div class="hint">Scan in the WireGuard mobile app. The private key is shown only once.</div>
  </div>
</Modal>
