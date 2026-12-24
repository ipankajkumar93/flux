<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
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
  import WgRestartNotice from '../components/vpn/WgRestartNotice.svelte';
  import {
    loadVpn,
    createWgServer,
    addPeer,
    nextFreePeerIp,
    addOvpnClient,
    addWgClient,
    addPbrPolicy,
    turnOnPbr,
    deleteWgServer,
    restartNetworkService,
    type VpnState,
    type WgIface
  } from '../lib/vpn';
  import { generateWgKeypair } from '../lib/wgKeys';
  import { getWan, getClients, type Client } from '../lib/net';
  import { loadInterfaces, type NetInterfaceStatus } from '../lib/lan';
  import { isIfname, isIntIn } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { carriesManagementPath } from '../lib/mgmtGuard';
  import {
    clientRows,
    configNameFromFile,
    otherPbrIfaces,
    pbrRouteChoices,
    pbrRouteDefault,
    pbrSourceProblem,
    peerConfigFor,
    vpnLuciRows,
    type ServerProto,
    type VpnSection
  } from '../lib/vpnView';

  let vpn = $state<VpnState>({ wg: [], ovpn: [], pbrInstalled: false, pbrPolicies: [], wgSupported: false, wgSupport: 'missing' });
  // HW-33: the server waiting for the Remove confirmation.
  let removeServer = $state<WgIface | null>(null);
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
  // HW-47: no hardcoded 'wan'; load() picks the live uplink (or the first choice).
  let pbrIf = $state('');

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
      pbrIf = pbrRouteDefault(pbrIf, pbrRouteChoices(v.uplinks ?? [], v.wg.filter((x) => x.role === 'client'), pbrOthers()));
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
  const pbrOthers = () => otherPbrIfaces(ifaces, vpn.wg.filter((x) => x.role === 'client'), vpn.uplinks ?? []);

  // Returns whether the action succeeded, so callers never show a QR or clear a form after a failure (C-63).
  async function wrap(fn: () => Promise<void>, ok: string | (() => string)): Promise<boolean> {
    busy = true;
    try {
      await fn();
      toast(typeof ok === 'function' ? ok() : ok);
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

  /** HW-34: one network-service restart so netifd loads WireGuard; the page waits for the router. */
  async function restartNetwork() {
    await wrap(async () => {
      if (!(await restartNetworkService())) {
        throw new Error(tr('vpn.networkRestartSlow', 'The router has not loaded WireGuard yet. Wait a minute and refresh this page.'));
      }
    }, tr('vpn.networkRestarted', 'Network service restarted: WireGuard is ready'));
  }

  /** HW-33: refuses when this page itself is reached through the tunnel (the browser's address is on it). */
  async function confirmRemoveServer() {
    const w = removeServer;
    removeServer = null;
    if (!w) return;
    const ipv4 = w.addresses.filter((a) => a.includes('.'));
    const ipv6 = w.addresses.filter((a) => a.includes(':'));
    if (carriesManagementPath({ ipv4, ipv6 }, location.hostname) === 'yes') {
      toast(tr('vpn.removeServerMgmt', 'This page is open through {name}; removing it would cut you off. Open Flux on the LAN address and remove it there.', { name: w.name }), 'error');
      return;
    }
    await wrap(() => deleteWgServer(w.id), tr('vpn.serverRemoved', 'WireGuard server removed'));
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
    const bad = pbrSourceProblem(pbrSrc) || (isIfname(pbrIf) ? '' : tr('vpn.chooseRouteThrough', 'Choose where to route it through'));
    if (bad) {
      toast(bad, 'error');
      return;
    }
    // HW-47: while pbr is off, a saved rule does nothing yet; say so.
    const ok = vpn.pbrEnabled
      ? tr('vpn.routingRuleSaved', 'Routing rule saved')
      : tr('vpn.ruleSavedPbrOff', 'Rule saved. Turn on policy routing for it to take effect.');
    // Keep the draft after a failure, like the other forms (C-63).
    if (!(await wrap(() => addPbrPolicy(pbrName.trim() || pbrSrc, pbrSrc.trim(), pbrIf), ok))) return;
    pbrName = '';
    pbrSrc = '';
  }

  // HW-47: "on" only after turnOnPbr re-read the config and found pbr's service (it throws otherwise).
  async function turnOnRouting() {
    let msg = tr('vpn.pbrOn', 'Policy routing is on');
    await wrap(async () => {
      const r = await turnOnPbr();
      if (r.uplinkSetTo) msg = tr('vpn.pbrOnUplink', 'Policy routing is on; its uplink is now {name}', { name: r.uplinkSetTo });
    }, () => msg);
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
  <div class="seg" use:tabStrip>
    <button class:active={section === 'server'} onclick={() => (section = 'server')}>{tr('vpn.serverLetDevicesIn', 'Server · let devices in')}</button>
    <button class:active={section === 'client'} onclick={() => (section = 'client')}>{tr('vpn.clientConnectOut', 'Client · connect out')}</button>
    <button class:active={section === 'routing'} onclick={() => (section = 'routing')}>{tr('vpn.vpnRouting', 'VPN Routing')}</button>
  </div>

  {#if section === 'server'}
    <div class="seg" use:tabStrip style="margin-bottom:16px">
      <button class:active={serverProto === 'wireguard'} onclick={() => (serverProto = 'wireguard')}>{tr('vpn.wireguard', 'WireGuard')}</button>
      <button class:active={serverProto === 'openvpn'} onclick={() => (serverProto = 'openvpn')}>{tr('vpn.openvpn', 'OpenVPN')}</button>
    </div>

    {#if serverProto === 'wireguard'}
      {#if vpn.wgSupport === 'needs-restart'}<WgRestartNotice {busy} onRestart={() => void restartNetwork()} />{/if}
      <VpnServerWg
        {serverWg}
        wgSupport={vpn.wgSupport}
        onRemoveServer={(w) => (removeServer = w)}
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
    {#if vpn.wgSupport === 'needs-restart'}<WgRestartNotice {busy} onRestart={() => void restartNetwork()} />{/if}
    <VpnClients
      rows={clientRows(clientWg, clientOvpn)}
      wgSupport={vpn.wgSupport}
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
      pbrEnabled={vpn.pbrEnabled ?? false}
      pbrUplink={vpn.pbrUplink ?? 'wan'}
      uplinks={vpn.uplinks ?? []}
      onTurnOn={turnOnRouting}
      policies={vpn.pbrPolicies}
      {clients}
      {clientWg}
      otherIfaces={pbrOthers()}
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
  open={!!removeServer}
  title={tr('vpn.removeServerTitle', 'Remove WireGuard server?')}
  message={tr('vpn.removeServerMsg', 'Removes {name}, its {count} device(s), its firewall zone entry and the rule that opens udp/{port}. Devices using it lose the connection. If this page loses the router, the change rolls back by itself.', { name: removeServer?.name ?? '', count: removeServer?.peers.length ?? 0, port: removeServer?.listenPort || '?' })}
  confirmLabel={tr('vpnServerWg.removeServer', 'Remove server')}
  danger={true}
  onCancel={() => (removeServer = null)}
  onConfirm={() => void confirmRemoveServer()}
/>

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
