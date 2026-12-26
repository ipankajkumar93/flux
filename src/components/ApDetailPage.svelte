<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import ApDetailHeader from './apDetail/ApDetailHeader.svelte';
  import ApOverviewTab from './apDetail/ApOverviewTab.svelte';
  import ApLoginForm from './apDetail/ApLoginForm.svelte';
  import ApWifiTab from './apDetail/ApWifiTab.svelte';
  import ApModeSwitch from './apDetail/ApModeSwitch.svelte';
  import ApSoftwareTab from './apDetail/ApSoftwareTab.svelte';
  import ApDiagTab from './apDetail/ApDiagTab.svelte';
  import ApAdminTab from './apDetail/ApAdminTab.svelte';
  import ApVpnTab from './apDetail/ApVpnTab.svelte';
  import ApFirewallTab from './apDetail/ApFirewallTab.svelte';
  import ApNetworkTab from './apDetail/ApNetworkTab.svelte';
  import ApClientsTab from './apDetail/ApClientsTab.svelte';
  import { nodeNameOf } from '../lib/nodeNames';
  import { AP_TAB_LUCI, tabForMode, type DetailTab } from '../lib/apDetailTabs';
  import { onMount, untrack } from 'svelte';
  import LuciMap from './LuciMap.svelte';
  import { getBoard, getHardwareTelemetry, type BoardInfo, type HardwareTelemetry } from '../lib/net';
  import { syncSingleAdoptedBeacon, type ManagedBeacon } from '../lib/meshSync';
  import { toast } from '../lib/toast';
  import { errorText } from '../lib/errors';
  import { SystemInfo, callChecked } from '../lib/schemas';
  import { autoAuthenticateBeacons, beaconAuthStates, getBeaconClient, getBeaconAuthState } from '../lib/beaconSession';
  import { bumpDeviceConfig, session } from '../lib/stores';

  
  interface Props {
    beacon: ManagedBeacon;
    gatewayIp?: string;
    gatewayProfileRev?: string;
    onClose: () => void;
    /** Label of the back button: "Back" when it returns to the page that asked for a sign-in. */
    backLabel?: string;
    onRefreshBeacons?: () => void | Promise<void>;
    onOpenHealth?: ((ip: string) => void) | null;
    onAuthSuccess?: ((ip: string) => void) | null;
    onRemoveBeacon?: (() => void) | null;
  }

  let {
    beacon = $bindable(),
    gatewayIp = '',
    gatewayProfileRev = '',
    onClose,
    backLabel = 'Beacons',
    onRefreshBeacons = () => {},
    onOpenHealth = null,
    onAuthSuccess = null,
    onRemoveBeacon = null
  }: Props = $props();

  let tab = $state<DetailTab>('overview');
  /** Tab components load their own data when they open; bumping this makes the open one load again. */
  let reloadToken = $state(0);
  let modeSwitch = $state<ReturnType<typeof ApModeSwitch>>();
  /** After a switch to Adopted AP: tabs that only a Monitored AP has are gone. */
  function onAdopted() {
    tab = tabForMode(tab, false);
  }
  let loginUser = $state('root');

  let loadingOverview = $state(false);
  let board = $state<BoardInfo | null>(null);
  let hw = $state<HardwareTelemetry | null>(null);
  let uptimeSec = $state(0);
  let cpuUsedPct = $state<number | null>(null);
  let memUsedPct = $state(0);

  let lastLoadedIp = $state('');

  /** After a successful sign-in on the login form. */
  async function onSignedIn() {
    onAuthSuccess?.(beacon.ip);
    await loadTabData(tab);
  }

  let syncingWifi = $state(false);

  function client() {
    return getBeaconClient(beacon.ip);
  }

  function luciUrl(): string {
    const scheme = auth.scheme || 'http';
    return `${scheme}://${beacon.ip}/cgi-bin/luci`;
  }

  async function loadOverview() {
    loadingOverview = true;
    try {
      const c = client();
      const [b, h, sys] = await Promise.all([
        getBoard(c),
        getHardwareTelemetry(c),
        callChecked(SystemInfo, 'system', 'info', {}, {}, c).catch(() => null)
      ]);
      board = b;
      hw = h;
      uptimeSec = sys?.uptime ?? 0;
      const totMem = sys?.memory.total ?? 0;
      const availMem = sys?.memory.available ?? sys?.memory.free ?? 0;
      memUsedPct = totMem > 0 ? Math.round(((totMem - availMem) / totMem) * 100) : 0;
      const loadArr = sys?.load ?? [];
      cpuUsedPct = loadArr.length ? Math.min(100, Math.round(((loadArr[0] ?? 0) / 65536) * 25)) : null;
    } catch (e) {
      toast(errorText(e, tr('apDetailPage.couldNotLoadBeaconStatus', 'Could not load beacon status')), 'error');
    } finally {
      loadingOverview = false;
    }
  }

  async function syncBackAfterMutation(reloadCurrent = true) {
    await client().call('flux.mesh', 'status', {}, { retries: 0 }).catch(() => {});
    await Promise.resolve(onRefreshBeacons());
    bumpDeviceConfig();
    if (reloadCurrent) {
      await loadOverview();
      if (tab !== 'overview') reloadToken++;
    }
  }

  async function loadTabData(t: DetailTab) {
    if (!auth.authenticated) return;
    if (t === 'overview') await loadOverview();
  }

  async function ensureAutoAuthAndLoad() {
    if (!auth.authenticated && beacon.ip) {
      await autoAuthenticateBeacons([beacon.ip]).catch(() => {});
    }
    if (getBeaconAuthState(beacon.ip).authenticated) {
      await loadTabData(tab);
    }
  }

  function selectTab(next: DetailTab) {
    if (next === tab && auth.authenticated) reloadToken++;
    tab = next;
    if (auth.authenticated) void loadTabData(next);
  }

  onMount(() => {
    void ensureAutoAuthAndLoad();
  });

  async function doSyncWifi() {
    if ($session.readOnly || isMonitored || syncingWifi) return;
    if (!auth.authenticated) {
      toast(tr('apDetailPage.signInToThisBeacon', 'Sign in to this beacon first to sync Wi-Fi.'), 'info');
      return;
    }
    syncingWifi = true;
    try {
      const res = await syncSingleAdoptedBeacon(beacon.ip);
      if (!res.ok) {
        toast(res.error || 'Wi-Fi sync failed', 'error');
        return;
      }
      beacon = { ...beacon, profile_rev: res.profileRev || gatewayProfileRev };
      toast(tr('apDetailPage.syncedGatewayWiFiTo', 'Synced Gateway Wi-Fi to {beaconLabel}', { beaconLabel }), 'success');
      await syncBackAfterMutation(true);
    } finally {
      syncingWifi = false;
    }
  }

  // Shared live name (renames from anywhere show here at once); IP as the last resort.
  let beaconLabel = $derived($nodeNameOf(beacon.ip, beacon.name) || beacon.ip);
  let isMonitored = $derived(beacon.mode === 'monitor');
  let authMap = $derived($beaconAuthStates);
  let auth = $derived(authMap[beacon.ip] || getBeaconAuthState(beacon.ip));
  let isOutOfSync = $derived(Boolean(!isMonitored && gatewayProfileRev && beacon.profile_rev && beacon.profile_rev !== gatewayProfileRev));
  // Reload when a different beacon is shown; only beacon.ip is a dependency (the rest is read untracked).
  $effect.pre(() => {
    const ip = beacon.ip;
    untrack(() => {
      if (!ip || ip === lastLoadedIp) return;
      lastLoadedIp = ip;
      tab = tabForMode(tab, isMonitored);
      if (auth.authenticated) void loadTabData(tab);
      else {
        board = null;
        hw = null;
        void ensureAutoAuthAndLoad();
      }
    });
  });
</script>

<div class="panel u-mb-18">
  <ApDetailHeader {client} {beacon} {beaconLabel} {isMonitored} {isOutOfSync} {auth} {backLabel} {syncingWifi} luciHref={luciUrl()} {onClose} {doSyncWifi} {onRemoveBeacon} />

  {#if !auth.authenticated}
    {#key beacon.ip}
      <ApLoginForm {beacon} {beaconLabel} {auth} bind:loginUser {onClose} {onSignedIn} />
    {/key}
  {:else}
    <div class="panel-b ap-body u-pt-12">
      <div class="seg ap-tabs u-mb-16" use:tabStrip role="tablist" aria-label={tr('apDetailPage.beaconManagementTabs', 'Beacon management tabs')}>
        <button class:active={tab === 'overview'} type="button" onclick={() => selectTab('overview')}>{tr('apDetailPage.overview', 'Overview')}</button>
        <button class:active={tab === 'clients'} type="button" onclick={() => selectTab('clients')}>{tr('apDetailPage.clients', 'Clients')}</button>
        <button class:active={tab === 'wifi'} type="button" onclick={() => selectTab('wifi')}>
          {isMonitored ? tr('common.wiFi', 'Wi-Fi') : tr('apDetailPage.radioTuning', 'Radio Tuning')}
        </button>
        {#if isMonitored}
          <button class:active={tab === 'network'} type="button" onclick={() => selectTab('network')}>{tr('apDetailPage.lanWan', 'LAN & WAN')}</button>
          <button class:active={tab === 'firewall'} type="button" onclick={() => selectTab('firewall')}>{tr('apDetailPage.firewall', 'Firewall')}</button>
          <button class:active={tab === 'vpn'} type="button" onclick={() => selectTab('vpn')}>VPN</button>
        {/if}
        <button class:active={tab === 'software'} type="button" onclick={() => selectTab('software')}>{tr('apDetailPage.software', 'Software')}</button>
        <button class:active={tab === 'admin'} type="button" onclick={() => selectTab('admin')}>{tr('apDetailPage.admin', 'Admin')}</button>
        <button class:active={tab === 'diag'} type="button" onclick={() => selectTab('diag')}>{tr('apDetailPage.logsClock', 'Logs & Clock')}</button>
      </div>

      <!-- A different beacon, or the same one after a mode switch, starts every tab fresh. -->
      {#key `${beacon.ip}|${beacon.mode}`}
      {#if tab === 'overview'}
        <ApOverviewTab beaconIp={beacon.ip} {client} loading={loadingOverview} {board} {hw} {uptimeSec} {cpuUsedPct} {memUsedPct} {isMonitored} onOpenMode={() => modeSwitch?.openModeModal()} {onOpenHealth} />

      {:else if tab === 'clients'}
        <ApClientsTab {client} {gatewayIp} {reloadToken} />

      {:else if tab === 'wifi'}
        <ApWifiTab {client} {beaconLabel} {isMonitored} {syncBackAfterMutation} {reloadToken} {syncingWifi} {doSyncWifi} />

      {:else if tab === 'network' && isMonitored}
        <ApNetworkTab {client} beaconIp={beacon.ip} {beaconLabel} {syncBackAfterMutation} onMoved={(ip) => (beacon = { ...beacon, ip })} {reloadToken} />

      {:else if tab === 'firewall' && isMonitored}
        <ApFirewallTab {client} {beaconLabel} {reloadToken} />

      {:else if tab === 'vpn' && isMonitored}
        <ApVpnTab {client} {reloadToken} />

      {:else if tab === 'software'}
        <ApSoftwareTab {client} {beaconLabel} {board} {isMonitored} {gatewayIp} {reloadToken} />

      {:else if tab === 'admin'}
        <ApAdminTab {client} {beacon} {beaconLabel} {syncBackAfterMutation} {loginUser} {reloadToken} />

      {:else if tab === 'diag'}
        <ApDiagTab {client} {gatewayIp} {reloadToken} />
      {/if}
      {/key}
    </div>
  {/if}
</div>

<LuciMap
  maxWidth="none"
  rows={[
    { what: `LuCI on ${beaconLabel} (open it there to verify)`, luci: `${luciUrl()}` },
    ...AP_TAB_LUCI[tab],
    { what: 'Beacon mesh role & profile revision', luci: 'Flux → Beacons · flux.ap relay', config: '/etc/config/flux' }
  ]}
/>

<ApModeSwitch bind:this={modeSwitch} {client} bind:beacon {beaconLabel} {isMonitored} {gatewayIp} {syncBackAfterMutation} {onAdopted} />

<style>
  /* This column is narrow beside the beacon list (tablets, small laptops), so rows follow its own
     width, not the screen's: label over control, as .form-row does on phones. */
  .ap-body {
    container-type: inline-size;
  }
  @container (max-width: 620px) {
    .ap-body :global(.form-row) {
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
  }
  .ap-tabs {
    width: 100%;
    flex-wrap: nowrap;
    justify-content: space-between;
    overflow-x: auto;
    gap: 4px;
    max-width: 100%;
    scrollbar-width: none;
  }
  .ap-tabs button {
    padding: 8px 14px;
    font-size: 13.5px;
    white-space: nowrap;
    /* Never narrower than its label: on touch screens min-width is 44px, so shrinking overlaps the text. */
    flex: 1 0 auto;
    text-align: center;
  }
</style>
