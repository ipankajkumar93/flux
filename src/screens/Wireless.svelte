<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { pageMeta, goSub, subPath } from '../lib/stores';
  import { mainPositions } from '../lib/wifiOwner';
  import { bandSlugs, ssidIndex, ssidPart } from '../lib/subTabs';
  import { onMount, onDestroy, untrack } from 'svelte';
  import MeshMembershipBanner from '../components/MeshMembershipBanner.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import WifiAllBands from '../components/wireless/WifiAllBands.svelte';
  import WifiAddSsid from '../components/wireless/WifiAddSsid.svelte';
  import WifiBandPanel from '../components/wireless/WifiBandPanel.svelte';
  import WifiConfirmModal from '../components/wireless/WifiConfirmModal.svelte';
  import WifiDeleteModal from '../components/wireless/WifiDeleteModal.svelte';
  import WifiQrModal from '../components/wireless/WifiQrModal.svelte';
  import { loadApLimits, loadWireless, saveWireless, loadCountryList, type WifiRadio } from '../lib/wireless';
  import { loadNetworkRangeMap, type NetworkRangeSummary } from '../lib/net';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { deviceConfigTick, session } from '../lib/stores';
  import { call, defaultUbusClient } from '../lib/ubus';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';
  import {
    LUCI_ROWS_ALL,
    LUCI_ROWS_BAND,
    bandSsidProblem,
    isManagedByGateway,
    uplinkWarning as uplinkWarningText
  } from '../lib/wirelessView';
  import { autoSyncGatewayMesh, followRenames, verifyBroadcast, wirelessPreflight } from '../lib/wirelessRun';
  import Notice from '../components/Notice.svelte';

  let radios = $state<WifiRadio[]>([]);
  let originals = $state<string[]>([]);
  let netRanges = $state<Record<string, NetworkRangeSummary>>({});
  let countries = $state<{ code: string; name: string }[]>([]);
  const slugs = $derived(bandSlugs(radios.map((x) => x.bandLabel)));
  /** Open band, from the address; Unified Wi-Fi when it names none, or the only radio there is. */
  const tab = $derived.by((): number | 'all' => {
    const i = slugs.indexOf($subPath[0] ?? '');
    return i >= 0 ? i : radios.length === 1 ? 0 : 'all';
  });
  /** The main networks of the open band; guests, IoT devices and segments have their own pages. */
  const mine = $derived(mainPositions(radios[typeof tab === 'number' ? tab : 0]));
  const ssidSel = $derived(mine[ssidIndex($subPath[1], mine.length)] ?? -1);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let managedByGateway = $state(false);
  /** This router is the mesh Gateway: deleting its last main network empties the Adopted APs too. */
  let meshGateway = $state(false);

  let qrOpen = $state(false);
  let wifiConfirmOpen = $state(false);
  let wifiConfirmWarnings = $state<string[]>([]);
  /** Bumped when a band is reverted, so the MAC filter input clears. */
  let revertTick = $state(0);
  let allBands = $state<WifiAllBands>();
  let addSsid = $state<WifiAddSsid>();
  let deleteSsidModal = $state<WifiDeleteModal>();

  async function load(opts: { selectSsidName?: string | undefined } = {}) {
    if (!radios.length) loading = true;
    try {
      const [next, limits, ranges, meshSt] = await Promise.all([
        loadWireless(),
        loadApLimits(),
        loadNetworkRangeMap().catch(() => ({}) as Record<string, NetworkRangeSummary>),
        call<{ role?: string; mode?: string }>('flux.mesh', 'status', {}, { retries: 0 }).catch(() => null)
      ]);
      managedByGateway = isManagedByGateway(meshSt);
      meshGateway = meshSt?.role === 'controller';
      for (const x of next) {
        const max = limits[x.phy ?? ''];
        if (max) x.apLimit = max;
      }
      radios = next;
      netRanges = ranges;
      if (!countries.length) {
        const countryDev = next[0]?.ssids?.[0]?.ifname || next[0]?.id || '';
        countries = await loadCountryList(countryDev);
      }
      originals = next.map((x) => JSON.stringify(x));
      if (opts.selectSsidName && typeof tab === 'number') {
        const idx = mainPositions(next[tab]).findIndex((i) => next[tab]?.ssids[i]?.ssid === opts.selectSsidName);
        goSub([slugs[tab] ?? '', ...ssidPart(idx)], { replace: true });
      }
      error = next.length ? '' : tr('wireless.noWiFiRadiosFound', 'No Wi-Fi radios found on this device.');
    } catch {
      error = tr('wireless.couldNotReadTheWireless', 'Could not read the wireless configuration.');
    } finally {
      loading = false;
    }
  }
  let wifiMounted = false;
  let seenTick = $deviceConfigTick;
  onMount(() => {
    wifiMounted = true;
    seenTick = $deviceConfigTick;
    void load();
  });
  // A device control changed elsewhere (drawer, Devices): re-read.
  $effect(() => {
    const tick = $deviceConfigTick;
    untrack(() => {
      if (!wifiMounted || tick === seenTick) return;
      seenTick = tick;
      void load();
    });
  });

  const sel = $derived(typeof tab === 'number' ? tab : 0);
  const r = $derived(typeof tab === 'number' ? radios[sel] : undefined);
  const s = $derived(r?.ssids[ssidSel]);
  const selectedNetInfo = $derived(s ? netRanges[s.network || 'lan'] : undefined);
  const origRadio = $derived(
    typeof tab === 'number' && originals[sel] ? (JSON.parse(originals[sel]) as WifiRadio) : undefined
  );
  const dirty = $derived(
    typeof tab === 'number' && radios[sel] && originals[sel] ? JSON.stringify(radios[sel]) !== originals[sel] : false
  );
  const bandInvalid = $derived(!managedByGateway && r ? Boolean(bandSsidProblem(r, origRadio)) : false);
  const uplinkWarning = $derived(uplinkWarningText(radios, r, tab === 'all'));

  /** The networks as saved before a change; schedules of renamed ones follow once it is kept. */
  const savedRadios = () => originals.map((o) => JSON.parse(o) as WifiRadio);
  async function afterKeep(before: WifiRadio[], selectSsidName?: string) {
    await load({ selectSsidName });
    if (managedByGateway) return;
    const after = savedRadios();
    await autoSyncGatewayMesh();
    await followRenames(before, after);
  }

  /** After an SSID add/delete or an all-bands change: re-read, then rollback confirm (keep → re-read + mesh sync). */
  async function afterChange(label: string, verify: 'all' | string[] | null, selectSsidName?: string) {
    const before = savedRadios();
    await load({ selectSsidName });
    if (verify) verifyBroadcast(verify === 'all' ? radios.map((x) => x.id) : verify);
    startRollbackConfirm(label, {
      onKeep: () => {
        void afterKeep(before);
      },
      onRevert: () => {
        void load();
      }
    });
  }

  async function executeApplyWireless(warnings: string[] = []): Promise<boolean> {
    if (!r || busy) return false;
    const radio = r;
    const appliedRadioId = radio.id;
    const before = savedRadios();
    busy = true;
    try {
      await saveWireless(radio, origRadio, defaultUbusClient, { radioOnly: managedByGateway });
      const keepName = s?.ssid;
      wifiConfirmOpen = false;
      await load({ selectSsidName: keepName });
      startRollbackConfirm('Wireless settings for ' + radio.bandLabel, {
        warnings,
        onKeep: () => {
          void afterKeep(before, keepName);
        },
        onRevert: () => {
          void load();
        }
      });
      verifyBroadcast([appliedRadioId]);
      return true;
    } catch (e: unknown) {
      toast((e instanceof Error && e.message) || 'Could not apply changes', 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  async function apply(skipPrompt = false): Promise<boolean> {
    if (!r) return false;
    const { error: err, warnings } = await wirelessPreflight(r, origRadio, skipPrompt, radios);
    if (err) {
      toast(err, 'error');
      return false;
    }
    if (warnings.length) {
      wifiConfirmWarnings = warnings;
      wifiConfirmOpen = true;
      return false;
    }
    return executeApplyWireless(warnings);
  }
  function restoreBandSnapshot(bandIdx: number) {
    const saved = originals[bandIdx];
    if (!saved) return;
    radios[bandIdx] = JSON.parse(saved) as WifiRadio;
    revertTick++;
  }
  function revert() {
    if (!originals[sel]) return;
    restoreBandSnapshot(sel);
    toast(tr('wireless.changesReverted', 'Changes reverted'), 'info');
  }

  const wirelessGuard: UnsavedGuard = {
    tabs: true,
    get label() {
      if (tab === 'all') return 'Unified Wi-Fi';
      const band = radios[sel]?.bandLabel;
      return band ? `${band} Wi-Fi settings` : 'Wireless settings';
    },
    isDirty: () => {
      if ($session.readOnly) return false;
      if (tab === 'all') return Boolean(allBands?.isDirty());
      return Boolean(radios[sel] && originals[sel] && JSON.stringify(radios[sel]) !== originals[sel]);
    },
    save: () => (tab === 'all' ? (allBands?.createShared() ?? Promise.resolve(false)) : apply(true)),
    discard: () => {
      if (tab === 'all') allBands?.resetCreateShared();
      else restoreBandSnapshot(sel);
    }
  };
  onDestroy(registerUnsavedGuard(wirelessGuard));

  function openAddSsid() {
    guardNavigation(() => addSsid?.show(), [wirelessGuard]);
  }

  function selectBandTab(i: number, ssid = 0) {
    if (tab !== i) goSub([slugs[i] ?? '', ...ssidPart(mainPositions(radios[i]).indexOf(ssid))]);
  }
  function selectAllBandsTab() {
    goSub([]);
  }
  function selectSsidTab(si: number) {
    if (typeof tab === 'number') goSub([slugs[tab] ?? '', ...ssidPart(mine.indexOf(si))]);
  }
</script>

<div class="page-head">
  <div>
    <h1>
      {$pageMeta.title}
      {#if managedByGateway}
        <span class="statechip st-ok u-va-middle u-ml-8">{tr('common.managedByGateway', 'Managed by Gateway')}</span>
      {/if}
    </h1>
    <p>{tr('wireless.configureYourWiFiNetworks', 'Configure your Wi-Fi networks, channels, and sharing QR code.')}</p>
  </div>
</div>

{#if managedByGateway}
  <MeshMembershipBanner onLeft={() => void load()} />
  <Notice>
    <b>{tr('wireless.managedByGateway', 'Managed by Gateway:')}</b> {tr('wireless.thisAdoptedApSyncsWi', 'This Adopted AP syncs Wi-Fi names, passwords, security, and Country / region from the Gateway. Only')} <b>{tr('wireless.radioOnOff', 'Radio On/Off')}</b>, <b>{tr('common.mode', 'Mode')}</b>, <b>{tr('common.channel', 'Channel')}</b>, <b>{tr('common.width', 'Width')}</b>{tr('wireless.and', ', and')} <b>{tr('wireless.transmitPower', 'Transmit power')}</b> {tr('wireless.areEditableHere', 'are editable here.')}
  </Notice>
{/if}

{#if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12">
      <div class="skel u-h-40"></div>
      <div class="skel u-h-180"></div>
    </div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-c-crit-text u-m-0-0-14">{error}</p>
      <button class="btn primary" onclick={() => void load()}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <div class="seg" use:tabStrip role="tablist">
    <!-- Unified Wi-Fi first and opened by default: the unified network is the simple choice (2026-12-23). -->
    {#if radios.length > 1}
      <button class:active={tab === 'all'} onclick={selectAllBandsTab}>{tr('wireless.unifiedWiFi', 'Unified Wi-Fi')}</button>
    {/if}
    {#each radios as rr, i (rr.id)}
      <button class:active={tab === i} onclick={() => selectBandTab(i)}>{rr.bandLabel}</button>
    {/each}
  </div>

  {#if uplinkWarning}
    <Notice role="status">{uplinkWarning}</Notice>
  {/if}

  {#key tab}
    <div class="page-enter">
      {#if tab === 'all'}
        <WifiAllBands
          bind:this={allBands}
          {radios}
          {countries}
          {managedByGateway}
          {meshGateway}
          bind:busy
          onApplied={(label, verify) => afterChange(label, verify ? 'all' : null)}
          onOpenBand={selectBandTab}
        />
      {:else if r}
        <WifiBandPanel
          bind:radios
          {sel}
          {ssidSel}
          {countries}
          netInfo={selectedNetInfo}
          {managedByGateway}
          {revertTick}
          {dirty}
          {busy}
          {bandInvalid}
          onSelectSsid={selectSsidTab}
          onAddSsid={openAddSsid}
          onShareQr={() => (qrOpen = true)}
          onDelete={(id) => deleteSsidModal?.ask(id)}
          onRevert={revert}
          onApply={() => void apply()}
        />
      {/if}
    </div>
  {/key}

  <LuciMap maxWidth="900px" rows={tab === 'all' ? LUCI_ROWS_ALL : LUCI_ROWS_BAND} />
{/if}

{#if r}
  <WifiAddSsid
    bind:this={addSsid}
    radio={r}
    {radios}
    bind:busy
    onApplied={(name, radio) => afterChange('New Wi-Fi network on ' + radio.bandLabel, [radio.id], name)}
  />
{/if}

<WifiQrModal open={qrOpen} ssid={s} onClose={() => (qrOpen = false)} />

<WifiDeleteModal
  bind:this={deleteSsidModal}
  {radios}
  {meshGateway}
  bind:busy
  onDeleted={() => {
    if (typeof tab === 'number') goSub([slugs[tab] ?? ''], { replace: true });
    return afterChange('Removed Wi-Fi network', null);
  }}
/>

<WifiConfirmModal
  open={wifiConfirmOpen}
  warnings={wifiConfirmWarnings}
  {busy}
  onConfirm={() => void executeApplyWireless(wifiConfirmWarnings)}
  onCancel={() => (wifiConfirmOpen = false)}
/>
