<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import ApModeCards from '../components/accessPoint/ApModeCards.svelte';
  import ApWiredPanel from '../components/accessPoint/ApWiredPanel.svelte';
  import ApWirelessPanel from '../components/accessPoint/ApWirelessPanel.svelte';
  import ApGatewayPanel from '../components/accessPoint/ApGatewayPanel.svelte';
  import { loadApState, defaultRouterRestoreIp, type ApState } from '../lib/apMode';
  import {
    apFormFromState,
    apLuciRows,
    cardForMode,
    wiredSnapshot,
    type ApCard,
    type ApLanForm,
    type WirelessType
  } from '../lib/accessPointView';
  import { submitRouter, submitWired, submitWireless } from '../lib/accessPointRun';
  import { AP_SUGGESTED_IP, DEFAULT_NETMASK, OPENWRT_LAN_IP } from '../lib/defaults';
  import { scan, type ScanResult } from '../lib/repeater';
  import { toast } from '../lib/toast';

  let st = $state<ApState | null>(null);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let disableApConfirm = $state(false);

  let card = $state<ApCard>('wired');
  let wirelessType = $state<WirelessType>('wds');

  // Wired AP & WDS LAN settings
  let form = $state<ApLanForm>({
    lanProto: 'static',
    lanIp: AP_SUGGESTED_IP,
    lanNetmask: DEFAULT_NETMASK,
    lanGateway: OPENWRT_LAN_IP,
    lanDns: OPENWRT_LAN_IP,
    includeWanPort: true,
    disableServices: true
  });

  // Wireless scan state
  let results = $state<ScanResult[]>([]);
  let scanning = $state(false);
  let scanErr = $state('');
  let chosen = $state<ScanResult | null>(null);
  let uplinkKey = $state('');

  // Restore router mode LAN IP
  let restoreIp = $state(OPENWRT_LAN_IP);
  let restoreMask = $state(DEFAULT_NETMASK);
  let wiredOrig = $state('');

  const wiredDirty = $derived(wiredOrig !== '' && wiredSnapshot(form) !== wiredOrig);

  async function load() {
    loading = true;
    error = '';
    try {
      const s = await loadApState();
      st = s;
      card = cardForMode(s.currentMode);
      wirelessType = s.currentMode === 'wireless_repeater' ? 'repeater' : 'wds';
      form = apFormFromState(s);
      restoreIp = defaultRouterRestoreIp(s);
      restoreMask = s.lanNetmask;
      wiredOrig = wiredSnapshot(form);
    } catch (e) {
      error = (e instanceof Error && e.message) || 'Could not inspect router operation mode.';
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void load();
  });

  async function doScan() {
    scanning = true;
    scanErr = '';
    try {
      results = await scan();
    } catch {
      scanErr = 'Could not scan nearby Wi-Fi networks on this radio.';
    } finally {
      scanning = false;
    }
  }

  async function withBusy(run: () => Promise<void>) {
    busy = true;
    try {
      await run();
    } finally {
      busy = false;
    }
  }

  function doSubmitWired() {
    if (!st) return;
    const s = st;
    void withBusy(() => submitWired(s, $state.snapshot(form), load));
  }

  function doSubmitWireless() {
    if (!st || !chosen) {
      toast(tr('accessPoint.scanAndPickAMain', 'Scan and pick a main Wi-Fi network first.'), 'error');
      return;
    }
    const s = st;
    const c = $state.snapshot(chosen);
    void withBusy(() => submitWireless(s, c, uplinkKey, wirelessType, $state.snapshot(form), load));
  }

  function doSubmitRouter() {
    if (!st) return;
    const s = st;
    void withBusy(() => submitRouter(s, restoreIp, restoreMask, load));
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>
      {tr('accessPoint.runThisRouterAsYour', 'Run this router as your primary router, a wired Ethernet Access Point ("Dumb AP"), or a wireless bridge/extender.')}
    </p>
  </div>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:80px"></div>
      <div class="skel" style="height:180px"></div>
    </div>
  </div>
{:else if error || !st}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
      <button class="btn primary" onclick={() => void load()}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  {#if st.currentMode === 'wireless_repeater' && !st.lanDhcpOff}
    <div class="caution" style="max-width:760px;margin:0 auto 16px">
      <Icon name="i-wifi" size={18} />
      <div>
        {tr('accessPoint.thisRouterIsCurrentlyUsing', 'This router is currently using')} <b>{tr('accessPoint.wiFi', 'Wi-Fi ({v})', { v: st.staUplink?.ssid || st.staUplink?.network || 'wwan' })}</b> {tr('accessPoint.asItsUpstreamInternetConnection', 'as its upstream internet connection while running DHCP and NAT on LAN (set up via')} <b>{tr('accessPoint.extendWiFi', 'Extend Wi-Fi')}</b> {tr('accessPoint.repeaterIfItIsYour', '/ Repeater). If it is your primary router, keep it here — or click')} <b>{tr('common.gateway', 'Gateway')}</b> {tr('accessPoint.ifYouSwitchBackTo', 'if you switch back to a wired Ethernet WAN cable.')}
      </div>
    </div>
  {/if}

  <ApModeCards bind:card currentMode={st.currentMode} />

  {#key card}
    <div class="page-enter">
      {#if card === 'wired'}
        <ApWiredPanel
          {st}
          bind:form
          {busy}
          dirty={wiredDirty}
          onSubmit={doSubmitWired}
          onDisable={() => (disableApConfirm = true)}
        />
      {:else if card === 'wireless'}
        <ApWirelessPanel
          {st}
          bind:form
          bind:wirelessType
          {results}
          {scanning}
          {scanErr}
          bind:chosen
          bind:uplinkKey
          {busy}
          onScan={() => void doScan()}
          onSubmit={doSubmitWireless}
          onDisable={() => (disableApConfirm = true)}
        />
      {:else}
        <ApGatewayPanel {st} bind:restoreIp bind:restoreMask {busy} onSubmit={doSubmitRouter} />
      {/if}
    </div>
  {/key}

  <LuciMap maxWidth="760px" rows={apLuciRows(card, wirelessType)} />
{/if}

<Modal
  open={disableApConfirm}
  title={tr('accessPoint.disableAccessPointMode', 'Disable Access Point mode?')}
  confirmLabel={tr('accessPoint.disableSwitchToGateway', 'Disable & switch to Gateway')}
  danger={true}
  {busy}
  onCancel={() => (disableApConfirm = false)}
  onConfirm={() => {
    disableApConfirm = false;
    doSubmitRouter();
  }}
>
  <p style="margin:0 0 8px">
    {tr('accessPoint.thisRestores', 'This restores')} <b>{tr('accessPoint.gatewayMode', 'Gateway mode')}</b> {tr('accessPoint.on', 'on')} <b class="mono">{restoreIp}</b>{tr('accessPoint.turnsOnLanDhcpWan', ': turns on LAN DHCP, WAN/WAN6, and the firewall, and removes any wireless bridge uplink.')}
  </p>
  <p class="hint" style="margin:0">
    {tr('accessPoint.ifThisDeviceStaysPlugged', 'If this device stays plugged LAN-to-LAN into another router, its DHCP server can conflict with your main network unless unplugged or moved to another subnet.')}
  </p>
</Modal>
