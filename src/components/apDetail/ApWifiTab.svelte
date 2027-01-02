<script lang="ts">
  import { tabStrip } from '../../lib/tabStrip';
  import { tr } from '../../lib/i18n';
  import ApWifiGuest from './ApWifiGuest.svelte';
  import ApWifiIot from './ApWifiIot.svelte';
  import ApSharedSsids from './ApSharedSsids.svelte';
  import ApRadioPanel from './ApRadioPanel.svelte';
  // Beacon detail → Wi-Fi / Radio Tuning tab: radios and SSIDs, plus Guest and IoT Wi-Fi on a Monitored AP.
  import { untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import WifiQrModal from '../WifiQrModal.svelte';
  import { loadNetworkRangeMap, type NetworkRangeSummary } from '../../lib/net';
  import { loadGuestState, type GuestState } from '../../lib/guest';
  import { loadIot, type IotSnapshot } from '../../lib/iot';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { session, goSub, subPath } from '../../lib/stores';
  import { mainPositions } from '../../lib/wifiOwner';
  import { bandSlugs, pickTab, ssidIndex, ssidPart } from '../../lib/subTabs';
  import { loadWireless, loadCountryList, type WifiRadio } from '../../lib/wireless';
  import type { UbusClient } from '../../lib/ubus';
  import Notice from '../Notice.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    isMonitored: boolean;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
    reloadToken: number;
    /** Adopted AP: the parent's "Sync Wi-Fi from Gateway" action and its busy flag. */
    syncingWifi: boolean;
    doSyncWifi: () => void;
  }

  let { client, beaconLabel, isMonitored, syncBackAfterMutation, reloadToken, syncingWifi, doSyncWifi }: Props =
    $props();

  let radios = $state<WifiRadio[]>([]);

  /** The node's own interfaces and DHCP pools (for the "IP & DHCP range" row, as on Main Wi-Fi). */
  let netRanges = $state<Record<string, NetworkRangeSummary>>({});

  let radioOrigs = $state<string[]>([]);

  let countries: { code: string; name: string }[] = $state([]);

  // Address: #beacons/<router>/wi-fi/<main-wi-fi|guest-wi-fi|iot-wi-fi>/<band>/<ssid>. Without a band, a Monitored AP with 2+ radios
  // opens on Unified Wi-Fi.
  const wifiSubTab = $derived(isMonitored ? pickTab($subPath[2], ['main-wi-fi', 'guest-wi-fi', 'iot-wi-fi']) : 'main-wi-fi');
  const slugs = $derived(bandSlugs(radios.map((r) => r.bandLabel)));
  const mainBandMode = $derived.by((): number | 'all' => {
    const i = slugs.indexOf($subPath[3] ?? '');
    return i >= 0 ? i : isMonitored && radios.length > 1 ? 'all' : 0;
  });
  const selectedRadio = $derived(mainBandMode === 'all' ? 0 : mainBandMode);
  const mine = $derived(mainPositions(radios[selectedRadio]));
  const selectedSsid = $derived(mine[ssidIndex($subPath[4], mine.length)] ?? -1);
  const openWifi = (...parts: string[]) => goSub([...$subPath.slice(0, 2), ...parts]);
  $effect(() => {
    void mainBandMode;
    showAddPerBand = false;
  });
  let loadingWifi = $state(false);
  let savingWifi = $state(false);
  let guestState = $state<GuestState | null>(null);
  let loadingGuest = $state(false);
  let iotSnap = $state<IotSnapshot | null>(null);
  let loadingIot = $state(false);
  let iotAllowWan = $state(true);
  let iotAllowLanToIot = $state(true);

  async function loadWifiTab() {
    loadingWifi = true;
    try {
      const c = client();
      const [loaded, ranges] = await Promise.all([
        loadWireless(c),
        loadNetworkRangeMap(c).catch(() => ({}) as Record<string, NetworkRangeSummary>)
      ]);
      netRanges = ranges;
      radios = loaded;
      radioOrigs = loaded.map((r) => JSON.stringify(r));
      if (loaded[0]?.id) {
        countries = await loadCountryList(loaded[0].id, c).catch(() => []);
      }
      if (isMonitored) await Promise.all([loadGuestTab(), loadIotTab()]);
    } catch (e) {
      toast(errorText(e, tr('apWifiTab.couldNotLoadBeaconWi', 'Could not load beacon Wi-Fi')), 'error');
    } finally {
      loadingWifi = false;
    }
  }

  async function loadGuestTab() {
    if (!isMonitored) return;
    loadingGuest = true;
    try {
      guestState = await loadGuestState(client());
    } catch (e) {
      toast(errorText(e, tr('apWifiTab.couldNotLoadBeaconGuest', 'Could not load beacon Guest Wi-Fi')), 'error');
    } finally {
      loadingGuest = false;
    }
  }

  async function loadIotTab() {
    if (!isMonitored) return;
    loadingIot = true;
    try {
      const snap = await loadIot(client());
      iotSnap = snap;
      iotAllowWan = snap.policy.allowWan;
      iotAllowLanToIot = snap.policy.allowLanToIot;
    } catch (e) {
      toast(errorText(e, tr('apWifiTab.couldNotLoadBeaconIot', 'Could not load beacon IoT Wi-Fi')), 'error');
    } finally {
      loadingIot = false;
    }
  }

  function refreshActiveWifiSubTab() {
    if (!isMonitored || wifiSubTab === 'main-wi-fi') void loadWifiTab();
    else if (wifiSubTab === 'guest-wi-fi') void loadGuestTab();
    else void loadIotTab();
  }

  /** Wi-Fi network shown in the "Share QR" dialog (same dialog as Main Wi-Fi). */
  let showAddPerBand = $state(false);
  let qrSsid = $state<WifiRadio['ssids'][number] | null>(null);

  // Loads when the tab opens, and again whenever the page bumps reloadToken.
  $effect(() => {
    void reloadToken;
    untrack(() => void loadWifiTab());
  });
</script>

{#if !isMonitored}
  <Notice>
    {tr('apWifiTab.mainLanWiFiSsids', 'Main LAN Wi-Fi SSIDs, security, passwords, and Country are')} <b>{tr('common.managedByGateway', 'Managed by Gateway')}</b>{tr('apWifiTab.onlyModeChannelWidthTransmit', '. Only Mode, Channel, Width, Transmit power, and Radio On/Off can be tuned locally on an Adopted AP.')}
    {#snippet action()}
      <div class="u-flex u-gap-8 u-flex-wrap">
        <button class="btn sm" type="button" disabled={loadingWifi} onclick={loadWifiTab}>
          <span class="spin-ic" class:spinning={loadingWifi}><Icon name="i-refresh" size={14} /></span> {tr('common.refresh', 'Refresh')}
        </button>
        <button class="btn sm" type="button" disabled={syncingWifi || $session.readOnly} onclick={doSyncWifi}>
          {syncingWifi ? tr('common.syncing', 'Syncing…') : tr('apWifiTab.syncWiFi', 'Sync Wi-Fi')}
        </button>
      </div>
    {/snippet}
  </Notice>
{:else}
  <div class="u-flex u-items-center u-justify-space-between u-gap-10 u-mb-14 u-flex-wrap">
    <div class="seg" use:tabStrip role="tablist" aria-label={tr('apWifiTab.beaconWiFiCategories', 'Beacon Wi-Fi categories')}>
      <button type="button" class:active={wifiSubTab === 'main-wi-fi'} onclick={() => openWifi()}>
        {tr('apWifiTab.mainWiFi', 'Main Wi-Fi')}
      </button>
      <button
        type="button"
        class:active={wifiSubTab === 'guest-wi-fi'}
        onclick={() => {
          openWifi('guest-wi-fi');
          if (!guestState) void loadGuestTab();
        }}
      >
        {tr('common.guestWiFi', 'Guest Wi-Fi')} {#if guestState?.guests.length}<span class="cnt-pill u-ml-6">
            {guestState.guests.length}
          </span>{/if}
      </button>
      <button
        type="button"
        class:active={wifiSubTab === 'iot-wi-fi'}
        onclick={() => {
          openWifi('iot-wi-fi');
          if (!iotSnap) void loadIotTab();
        }}
      >
        {tr('common.iotWiFi', 'IoT Wi-Fi')} {#if iotSnap?.nets.length}<span class="cnt-pill u-ml-6">
            {iotSnap.nets.length}
          </span>{/if}
      </button>
    </div>
    <button
      class="btn sm"
      type="button"
      disabled={loadingWifi || loadingGuest || loadingIot}
      onclick={refreshActiveWifiSubTab}
    >
      <span class="spin-ic" class:spinning={loadingWifi || loadingGuest || loadingIot}>
        <Icon name="i-refresh" size={14} />
      </span> {tr('common.refresh', 'Refresh')}
    </button>
  </div>
{/if}

{#if isMonitored && wifiSubTab === 'guest-wi-fi'}
  <ApWifiGuest {client} {beaconLabel} {guestState} {loadingGuest} {syncBackAfterMutation} />
{:else if isMonitored && wifiSubTab === 'iot-wi-fi'}
  <ApWifiIot
    {client}
    {beaconLabel}
    {iotSnap}
    {loadingIot}
    bind:iotAllowWan
    bind:iotAllowLanToIot
    {syncBackAfterMutation}
  />
{:else if loadingWifi}
  <Loading at="ap-wi-fi" />
{:else if !radios.length}
  <p class="hint">{tr('apWifiTab.noWirelessRadiosReportedBy', 'No wireless radios reported by this beacon.')}</p>
{:else}
  <div class="seg u-mb-16" use:tabStrip role="tablist" aria-label={tr('apWifiTab.wirelessBands', 'Wireless bands')}>
    <!-- Unified Wi-Fi first and opened by default on a Monitored AP (2026-12-23). -->
    {#if isMonitored && radios.length > 1}
      <button
        type="button"
        class:active={mainBandMode === 'all'}
        onclick={() => openWifi()}
      >
        {tr('wireless.unifiedWiFi', 'Unified Wi-Fi')}
      </button>
    {/if}
    {#each radios as rr, idx (rr.id)}
      <button
        type="button"
        class:active={mainBandMode !== 'all' && selectedRadio === idx}
        onclick={() => mainBandMode !== idx && openWifi('main-wi-fi', slugs[idx] ?? '')}
      >
        {rr.bandLabel}
      </button>
    {/each}
  </div>

  {#if isMonitored && mainBandMode === 'all'}
    <ApSharedSsids {client} {beaconLabel} {isMonitored} {radios} {countries} bind:savingWifi {syncBackAfterMutation} />
  {:else}
    <ApRadioPanel
      {client}
      {beaconLabel}
      {isMonitored}
      bind:radios
      bind:radioOrigs
      {selectedRadio}
      bind:selectedSsid={() => selectedSsid, (i) => openWifi('main-wi-fi', slugs[selectedRadio] ?? '', ...ssidPart(mine.indexOf(i)))}
      {countries}
      {netRanges}
      bind:savingWifi
      bind:qrSsid
      {syncBackAfterMutation}
      bind:showAddPerBand
    />
  {/if}
{/if}
<WifiQrModal bind:network={qrSsid} />
