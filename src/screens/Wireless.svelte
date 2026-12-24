<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy, untrack } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import MeshMembershipBanner from '../components/MeshMembershipBanner.svelte';
  import QrCode from '../components/QrCode.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import WifiAllBands from '../components/wireless/WifiAllBands.svelte';
  import WifiAddSsid from '../components/wireless/WifiAddSsid.svelte';
  import WifiBandPanel from '../components/wireless/WifiBandPanel.svelte';
  import { loadWireless, saveWireless, deleteSsid, loadCountryList, type WifiRadio } from '../lib/wireless';
  import { loadNetworkRangeMap, type NetworkRangeSummary } from '../lib/net';
  import { wifiQrPayload } from '../lib/qr';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { deviceConfigTick, session } from '../lib/stores';
  import { call, defaultUbusClient } from '../lib/ubus';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';
  import {
    LUCI_ROWS_ALL,
    LUCI_ROWS_BAND,
    bandSsidProblem,
    deletesLastMainNetwork,
    isManagedByGateway,
    uplinkWarning as uplinkWarningText
  } from '../lib/wirelessView';
  import { autoSyncGatewayMesh, verifyBroadcast, wirelessPreflight } from '../lib/wirelessRun';

  let radios = $state<WifiRadio[]>([]);
  let originals = $state<string[]>([]);
  let netRanges = $state<Record<string, NetworkRangeSummary>>({});
  let countries = $state<{ code: string; name: string }[]>([]);
  let tab = $state<number | 'all'>('all'); // falls back to band 0 when there is only one radio
  let ssidSel = $state(0);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let managedByGateway = $state(false);
  /** This router is the mesh Gateway: deleting its last main network empties the Adopted APs too. */
  let meshGateway = $state(false);

  let qrOpen = $state(false);
  let deleteTarget = $state('');
  let wifiConfirmOpen = $state(false);
  let wifiConfirmWarnings = $state<string[]>([]);
  /** Bumped when a band is reverted, so the MAC filter input clears. */
  let revertTick = $state(0);
  let allBands = $state<WifiAllBands>();
  let addSsid = $state<WifiAddSsid>();

  async function load(opts: { selectSsidName?: string | undefined } = {}) {
    if (!radios.length) loading = true;
    try {
      const [next, ranges, meshSt] = await Promise.all([
        loadWireless(),
        loadNetworkRangeMap().catch(() => ({}) as Record<string, NetworkRangeSummary>),
        call<{ role?: string; mode?: string }>('flux.mesh', 'status', {}, { retries: 0 }).catch(() => null)
      ]);
      managedByGateway = isManagedByGateway(meshSt);
      meshGateway = meshSt?.role === 'controller';
      radios = next;
      netRanges = ranges;
      if (!countries.length) {
        const countryDev = next[0]?.ssids?.[0]?.ifname || next[0]?.id || '';
        countries = await loadCountryList(countryDev);
      }
      originals = next.map((x) => JSON.stringify(x));
      if (typeof tab === 'number' && tab >= next.length) tab = 0;
      if (tab === 'all' && next.length <= 1) tab = 0;
      const band = next[typeof tab === 'number' ? tab : 0];
      if (opts.selectSsidName && band) {
        const idx = band.ssids.findIndex((x) => x.ssid === opts.selectSsidName);
        ssidSel = idx >= 0 ? idx : 0;
      } else if (band && ssidSel >= band.ssids.length) {
        ssidSel = 0;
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

  /** After an SSID add/delete or an all-bands change: re-read, then rollback confirm (keep → re-read + mesh sync). */
  async function afterChange(label: string, verify: 'all' | string[] | null, selectSsidName?: string) {
    await load({ selectSsidName });
    if (verify) verifyBroadcast(verify === 'all' ? radios.map((x) => x.id) : verify);
    startRollbackConfirm(label, {
      onKeep: () => {
        void load();
        void autoSyncGatewayMesh();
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
    busy = true;
    try {
      await saveWireless(radio, origRadio, defaultUbusClient, { radioOnly: managedByGateway });
      const keepName = s?.ssid;
      wifiConfirmOpen = false;
      await load({ selectSsidName: keepName });
      startRollbackConfirm('Wireless settings for ' + radio.bandLabel, {
        warnings,
        onKeep: () => {
          void load({ selectSsidName: keepName });
          if (!managedByGateway) void autoSyncGatewayMesh();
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
    const { error: err, warnings } = await wirelessPreflight(r, origRadio, skipPrompt);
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
    get label() {
      if (tab === 'all') return 'All Bands Wi-Fi';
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

  async function confirmDeleteSsid() {
    if (!deleteTarget || busy) return;
    busy = true;
    try {
      await deleteSsid(deleteTarget);
      deleteTarget = '';
      ssidSel = 0;
      await afterChange('Removed Wi-Fi network', null);
    } catch {
      toast(tr('wireless.couldNotRemoveWiFi', 'Could not remove Wi-Fi network'), 'error');
    } finally {
      busy = false;
    }
  }

  function selectBandTab(i: number) {
    if (tab === i) return;
    guardNavigation(() => {
      tab = i;
      ssidSel = 0;
    }, [wirelessGuard]);
  }
  function selectAllBandsTab() {
    if (tab === 'all') return;
    guardNavigation(() => {
      tab = 'all';
    }, [wirelessGuard]);
  }
  function selectSsidTab(si: number) {
    if (ssidSel === si) return;
    guardNavigation(() => {
      ssidSel = si;
    }, [wirelessGuard]);
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>
      {$pageMeta.title}
      {#if managedByGateway}
        <span class="statechip st-ok" style="vertical-align:middle;margin-left:8px">{tr('common.managedByGateway', 'Managed by Gateway')}</span>
      {/if}
    </h1>
    <p>{tr('wireless.configureYourWiFiNetworks', 'Configure your Wi-Fi networks, channels, and sharing QR code.')}</p>
  </div>
</div>

{#if managedByGateway}
  <MeshMembershipBanner onLeft={() => void load()} />
  <div
    class="caution"
    style="margin-bottom:14px;background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 30%,transparent);color:var(--ink)"
  >
    <Icon name="i-wifi" size={18} />
    <span>
      <b>{tr('wireless.managedByGateway', 'Managed by Gateway:')}</b> {tr('wireless.thisAdoptedApSyncsWi', 'This Adopted AP syncs Wi-Fi names, passwords, security, and Country / region from the Gateway. Only')} <b>{tr('wireless.radioOnOff', 'Radio On/Off')}</b>, <b>{tr('common.mode', 'Mode')}</b>, <b>{tr('common.channel', 'Channel')}</b>, <b>{tr('common.width', 'Width')}</b>{tr('wireless.and', ', and')} <b>{tr('wireless.transmitPower', 'Transmit power')}</b> {tr('wireless.areEditableHere', 'are editable here.')}
    </span>
  </div>
{/if}

{#if loading}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:40px"></div>
      <div class="skel" style="height:180px"></div>
    </div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
      <button class="btn primary" onclick={() => void load()}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <div class="seg" use:tabStrip role="tablist">
    <!-- All Bands first and opened by default: the unified network is the simple choice (2026-12-23). -->
    {#if radios.length > 1}
      <button class:active={tab === 'all'} onclick={selectAllBandsTab}>{tr('wireless.allBands', 'All Bands')}</button>
    {/if}
    {#each radios as rr, i (rr.id)}
      <button class:active={tab === i} onclick={() => selectBandTab(i)}>{rr.bandLabel}</button>
    {/each}
  </div>

  {#if uplinkWarning}
    <div class="top-banner banner-warn" role="status" style="margin:0 0 14px">
      <span>{uplinkWarning}</span>
    </div>
  {/if}

  {#key tab}
    <div class="page-enter">
      {#if tab === 'all'}
        <WifiAllBands
          bind:this={allBands}
          {radios}
          {managedByGateway}
          {meshGateway}
          bind:busy
          onApplied={(label, verify) => afterChange(label, verify ? 'all' : null)}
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
          onDelete={(id) => (deleteTarget = id)}
          onRevert={revert}
          onApply={() => void apply()}
        />
      {/if}
    </div>
  {/key}

  <LuciMap maxWidth="900px" rows={tab === 'all' ? LUCI_ROWS_ALL : LUCI_ROWS_BAND} />
{/if}

<Modal
  open={qrOpen}
  title={tr('wireless.joinWiFiViaQr', 'Join Wi-Fi via QR Code')}
  confirmLabel={tr('common.done', 'Done')}
  onConfirm={() => {
    qrOpen = false;
  }}
  onCancel={() => (qrOpen = false)}
>
  {#if s}
    <div style="display:grid;justify-items:center;gap:12px;padding:6px 0 10px">
      <QrCode value={wifiQrPayload(s.ssid, s.key, s.encryption, s.hidden)} label={`Wi-Fi QR code for ${s.ssid}`} />
      <div class="mono" style="font-size:13px;font-weight:700">{s.ssid}</div>
      <div class="hint">{tr('wireless.pointAPhoneCameraAt', 'Point a phone camera at this code to connect automatically.')}</div>
    </div>
  {/if}
</Modal>

{#if r}
  <WifiAddSsid
    bind:this={addSsid}
    radio={r}
    bind:busy
    onApplied={(name, radio) => afterChange('New Wi-Fi network on ' + radio.bandLabel, [radio.id], name)}
  />
{/if}

<Modal
  open={!!deleteTarget}
  title={tr('wireless.deleteWiFiNetwork', 'Delete Wi-Fi network?')}
  message={tr('wireless.devicesCurrentlyUsingThisSsid', 'Devices currently using this SSID will disconnect.') +
    (meshGateway && deletesLastMainNetwork(radios, (x) => x.ifaceId === deleteTarget)
      ? ' ' + tr('wireless.lastMainNetworkAdopted', 'This is the last main Wi-Fi network, so Adopted APs stop broadcasting main Wi-Fi too.')
      : '')}
  confirmLabel={tr('common.deleteSsid', 'Delete SSID')}
  danger={true}
  {busy}
  onConfirm={confirmDeleteSsid}
  onCancel={() => (deleteTarget = '')}
/>

<Modal
  open={wifiConfirmOpen}
  title={tr('wireless.confirmWirelessChange', 'Confirm wireless change')}
  confirmLabel={tr('wireless.applyWithRollbackTimer', 'Apply with rollback timer')}
  danger={true}
  {busy}
  onConfirm={async () => {
    await executeApplyWireless(wifiConfirmWarnings);
  }}
  onCancel={() => (wifiConfirmOpen = false)}
>
  <ul style="margin:0 0 8px;padding-left:18px;display:grid;gap:6px;font-size:13px;line-height:1.45">
    {#each wifiConfirmWarnings as w, i (i)}<li>{w}</li>{/each}
  </ul>
  <p class="hint" style="margin:0">
    {tr('wireless.ifYourDeviceLosesWi', 'If your device loses Wi-Fi reachability, the router will automatically roll back these changes.')}
  </p>
</Modal>
