<script lang="ts">
  import { tr } from '../lib/i18n';
  import { WG_DEFAULT_PEER_IP, WG_DEFAULT_SUBNET } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import Modal from '../components/Modal.svelte';
  import QrCode from '../components/QrCode.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import VpnServerWg from '../components/vpn/VpnServerWg.svelte';
  import VpnServerOvpn from '../components/vpn/VpnServerOvpn.svelte';
  import VpnClients from '../components/vpn/VpnClients.svelte';
  import VpnRouting from '../components/vpn/VpnRouting.svelte';
  import {
    loadVpn,
    createWgServer,
    addPeer,
    nextFreePeerIp,
    addOvpnClient,
    addWgClient,
    addPbrPolicy,
    type VpnState,
    type WgIface
  } from '../lib/vpn';
  import { generateWgKeypair } from '../lib/wgKeys';
  import { getWan, getClients, type Client } from '../lib/net';
  import { loadInterfaces, type NetInterfaceStatus } from '../lib/lan';
  import { isIntIn } from '../lib/validate';
  import { toast } from '../lib/toast';
  import {
    clientRows,
    configNameFromFile,
    otherPbrIfaces,
    pbrSourceProblem,
    peerConfigFor,
    vpnLuciRows,
    type ServerProto,
    type VpnSection
  } from '../lib/vpnView';

  let vpn = $state<VpnState>({ wg: [], ovpn: [], pbrInstalled: false, pbrPolicies: [] });
  let clients = $state<Client[]>([]);
  let ifaces = $state<NetInterfaceStatus[]>([]);
  let wanIp = $state('');
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);

  let section = $state<VpnSection>('server');
  let serverProto = $state<ServerProto>('wireguard');

  // WireGuard server wizard
  let srvSubnet = $state(WG_DEFAULT_SUBNET);
  let srvPort = $state('51820');

  // Add WireGuard peer (with auto keygen + QR export)
  let addingFor = $state('');
  let pName = $state('');
  let pKey = $state('');
  let pIp = $state('');
  let generatedPriv = '';
  let qrConfig = $state('');

  // Add client connection
  let cName = $state('');
  let cType = $state<'ovpn' | 'wg'>('ovpn');
  let cConfig = $state('');

  // Policy routing draft
  let pbrName = $state('');
  let pbrSrc = $state('');
  let pbrIf = $state('wan');

  async function load() {
    loading = true;
    try {
      const [v, w, cl, ifs] = await Promise.all([
        loadVpn(),
        getWan().catch(() => ({ ipv4: '' })),
        getClients().catch(() => []),
        loadInterfaces().catch(() => [] as NetInterfaceStatus[])
      ]);
      vpn = v;
      wanIp = w?.ipv4 || '';
      clients = cl;
      ifaces = ifs;
      error = '';
    } catch {
      error = tr('vpn.couldNotReadTheVpn', 'Could not read the VPN configuration.');
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void load();
  });

  const serverWg = $derived(vpn.wg.filter((w) => w.role !== 'client'));
  const serverOvpn = $derived(vpn.ovpn.filter((o) => o.role !== 'client'));
  const clientWg = $derived(vpn.wg.filter((w) => w.role === 'client'));
  const clientOvpn = $derived(vpn.ovpn.filter((o) => o.role === 'client'));

  // Returns whether the action succeeded, so callers never show a QR or clear a form after a failure (C-63).
  async function wrap(fn: () => Promise<void>, ok: string): Promise<boolean> {
    busy = true;
    try {
      await fn();
      toast(ok);
      await load();
      return true;
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not complete the change.', 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  async function setupWgServer() {
    if (!isIntIn(srvPort, 1, 65535)) {
      toast(tr('vpn.portMustBe165535', 'Port must be 1–65535'), 'error');
      return;
    }
    await wrap(async () => {
      await createWgServer(srvSubnet.trim(), srvPort.trim());
    }, 'WireGuard server created');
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
    if (!pKey) {
      toast(tr('vpn.generateOrPasteAPublic', 'Generate or paste a public key'), 'error');
      return;
    }
    const conf = peerConfigFor(w, generatedPriv, pIp, wanIp);
    if (!(await wrap(() => addPeer(w.name, pName || 'Device', pKey, pIp || WG_DEFAULT_PEER_IP), 'Device added')))
      return;
    if (conf) qrConfig = conf;
    addingFor = '';
    pName = pKey = pIp = generatedPriv = '';
  }

  async function addClient() {
    if (!cConfig.trim()) {
      toast(tr('vpn.pasteOrImportAConfig', 'Paste or import a config'), 'error');
      return;
    }
    const name = cName || 'VPN connection';
    if (
      !(await wrap(
        () => (cType === 'ovpn' ? addOvpnClient(name, cConfig) : addWgClient(name, cConfig)),
        'Connection added'
      ))
    )
      return;
    cName = '';
    cConfig = '';
  }

  function onFile(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      cConfig = String(r.result ?? '');
      if (!cName) cName = configNameFromFile(f.name);
    };
    r.readAsText(f);
  }

  function downloadConf(text: string) {
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'wireguard-client.conf';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function savePbr() {
    const bad = pbrSourceProblem(pbrSrc);
    if (bad) {
      toast(bad, 'error');
      return;
    }
    // Keep the draft after a failure, like the other forms (C-63).
    if (!(await wrap(() => addPbrPolicy(pbrName.trim() || pbrSrc, pbrSrc.trim(), pbrIf), 'Routing rule saved'))) return;
    pbrName = '';
    pbrSrc = '';
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('vpn.hostAWireguardServerWith', 'Host a WireGuard server with QR code sharing, connect out to a VPN provider, or route specific devices.')}</p>
  </div>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:40px"></div>
      <div class="skel" style="height:140px"></div>
    </div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <div class="seg">
    <button class:active={section === 'server'} onclick={() => (section = 'server')}>{tr('vpn.serverLetDevicesIn', 'Server · let devices in')}</button>
    <button class:active={section === 'client'} onclick={() => (section = 'client')}>{tr('vpn.clientConnectOut', 'Client · connect out')}</button>
    <button class:active={section === 'routing'} onclick={() => (section = 'routing')}>{tr('vpn.vpnRouting', 'VPN Routing')}</button>
  </div>

  {#if section === 'server'}
    <div class="seg" style="margin-bottom:16px">
      <button class:active={serverProto === 'wireguard'} onclick={() => (serverProto = 'wireguard')}>{tr('vpn.wireguard', 'WireGuard')}</button>
      <button class:active={serverProto === 'openvpn'} onclick={() => (serverProto = 'openvpn')}>{tr('vpn.openvpn', 'OpenVPN')}</button>
    </div>

    {#if serverProto === 'wireguard'}
      <VpnServerWg
        {serverWg}
        {busy}
        bind:srvSubnet
        bind:srvPort
        bind:addingFor
        bind:pName
        bind:pKey
        bind:pIp
        run={wrap}
        onCreate={() => void setupWgServer()}
        onStartAdd={startAddPeer}
        onAddPeer={(w) => void addWgPeer(w)}
      />
    {:else}
      <VpnServerOvpn {serverOvpn} {busy} run={wrap} />
    {/if}
  {:else if section === 'client'}
    <VpnClients
      rows={clientRows(clientWg, clientOvpn)}
      {busy}
      bind:cName
      bind:cType
      bind:cConfig
      run={wrap}
      {onFile}
      onAdd={() => void addClient()}
    />
  {:else}
    <VpnRouting
      pbrInstalled={vpn.pbrInstalled}
      policies={vpn.pbrPolicies}
      {clients}
      {clientWg}
      otherIfaces={otherPbrIfaces(ifaces, clientWg)}
      bind:pbrSrc
      bind:pbrIf
      {busy}
      run={wrap}
      onSave={() => void savePbr()}
    />
  {/if}

  <LuciMap maxWidth="780px" rows={vpnLuciRows(section, serverProto)} />
{/if}

<Modal
  open={!!qrConfig}
  title={tr('vpn.scanWireguardClientConfig', 'Scan WireGuard Client Config')}
  confirmLabel={tr('common.done', 'Done')}
  onConfirm={() => {
    qrConfig = '';
  }}
  onCancel={() => {
    qrConfig = '';
  }}
>
  <div style="display:grid;justify-items:center;gap:12px;padding:6px 0">
    <QrCode value={qrConfig} size={200} label={tr('vpn.wireguardClientQrCode', 'WireGuard client QR code')} />
    <button class="btn sm" type="button" onclick={() => downloadConf(qrConfig)}>{tr('vpn.downloadConfFile', 'Download .conf file')}</button>
    <div class="hint">{tr('vpn.scanInTheWireguardMobile', 'Scan in the WireGuard mobile app. The private key is shown only once.')}</div>
  </div>
</Modal>
