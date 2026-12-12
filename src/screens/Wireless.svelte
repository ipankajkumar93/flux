<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import MeshMembershipBanner from '../components/MeshMembershipBanner.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import QrCode from '../components/QrCode.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    loadWireless, saveWireless, addSsidToRadio, deleteSsid,
    addSharedSsidAcrossRadios, updateSharedSsidAcrossRadios, deleteSharedSsidAcrossRadios, waitForRadiosHealthy,
    loadCountryList, ENC_OPTIONS, bandEncOptions, channelOptions, channelOptionLabel,
    supportedWifiModes, wifiModeFromHtmode, widthOptionsForMode, switchWifiMode,
    txpowerRangeHint, pwStrength, keyProblem, ssidProblem, checkWirelessRadioHealth,
    type WifiRadio, type WifiSsid, type WifiMode
  } from '../lib/wireless';
  import { loadNetworkRangeMap, type NetworkRangeSummary } from '../lib/net';
  import { isSsidValid, isMac } from '../lib/validate';
  import { wifiQrPayload } from '../lib/qr';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { deviceConfigTick, session } from '../lib/stores';
  import { call, defaultUbusClient } from '../lib/ubus';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';
  import { assessWirelessRisk, getAssociatedCountsByIfname } from '../lib/mgmtGuard';
  import { checkBeaconRadios, syncAdoptedBeacons } from '../lib/meshSync';
  import { getExternalConflictWarning } from '../lib/uciTx';

  let radios: WifiRadio[] = [];
  let originals: string[] = [];
  let netRanges: Record<string, NetworkRangeSummary> = {};
  let countries: { code: string; name: string }[] = [];
  let sel = 0;
  let tab: number | 'all' = 0;
  let ssidSel = 0;
  let loading = true;
  let error = '';
  let busy = false;
  let managedByGateway = false;

  let qrOpen = false;
  let addOpen = false;
  let newSsid = '';
  let newEnc = 'sae-mixed';
  let newKey = '';
  let newIso = false;

  // Create new all-band SSID form (always dedicated to creating, never overwrites existing SSIDs)
  let syncSsid = '';
  let syncEnc = 'sae-mixed';
  let syncKey = '';

  // Explicit edit / QR / delete for an already-shared all-band SSID
  let editSharedOrig = '';
  let editSharedSsid = '';
  let editSharedEnc = 'sae-mixed';
  let editSharedKey = '';
  let syncQrTarget: WifiSsid | null = null;
  let deleteSharedTarget = '';

  let newMac = '';
  let deleteTarget = '';
  let wifiConfirmOpen = false;
  let wifiConfirmWarnings: string[] = [];

  function getSharedSsids(list: WifiRadio[]): WifiSsid[] {
    if (list.length < 2) return [];
    const seen = new Set<string>();
    const out: WifiSsid[] = [];
    for (const candidate of list[0]?.ssids ?? []) {
      if (!candidate.ssid || seen.has(candidate.ssid)) continue;
      if (list.every((rr) => rr.ssids.some((x) => x.ssid === candidate.ssid))) {
        seen.add(candidate.ssid);
        out.push(candidate);
      }
    }
    return out;
  }

  function resetCreateShared() {
    syncSsid = '';
    syncEnc = 'sae-mixed';
    syncKey = '';
  }

  async function load(opts: { selectSsidName?: string } = {}) {
    if (!radios.length) loading = true;
    try {
      const [next, ranges, meshSt] = await Promise.all([
        loadWireless(),
        loadNetworkRangeMap().catch(() => ({} as Record<string, NetworkRangeSummary>)),
        call<{ role?: string; mode?: string }>('flux.mesh', 'status', {}, { retries: 0 }).catch(() => null)
      ]);
      managedByGateway = Boolean(meshSt && meshSt.role === 'agent' && meshSt.mode !== 'monitor');
      radios = next;
      netRanges = ranges;
      if (!countries.length) {
        const countryDev = next[0]?.ssids?.[0]?.ifname || next[0]?.id || 'radio0';
        countries = await loadCountryList(countryDev);
      }
      originals = next.map((x) => JSON.stringify(x));
      if (typeof tab === 'number' && tab >= next.length) tab = 0;
      if (tab === 'all' && next.length <= 1) tab = 0;
      sel = typeof tab === 'number' ? tab : 0;
      if (opts.selectSsidName && next[sel]) {
        const idx = next[sel].ssids.findIndex((x) => x.ssid === opts.selectSsidName);
        ssidSel = idx >= 0 ? idx : 0;
      } else if (next[sel] && ssidSel >= next[sel].ssids.length) {
        ssidSel = 0;
      }
      error = next.length ? '' : 'No Wi-Fi radios found on this device.';
    } catch {
      error = 'Could not read the wireless configuration.';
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
  $: if (wifiMounted && $deviceConfigTick !== seenTick) {
    seenTick = $deviceConfigTick;
    void load();
  }

  $: sel = typeof tab === 'number' ? tab : 0;
  $: r = typeof tab === 'number' ? radios[sel] : undefined;
  $: s = r?.ssids[ssidSel];
  $: selectedNetInfo = s ? netRanges[s.network || 'lan'] : undefined;
  $: origRadio = typeof tab === 'number' && originals[sel] ? (JSON.parse(originals[sel]) as WifiRadio) : undefined;
  $: dirty = typeof tab === 'number' && radios[sel] && originals[sel] ? (void s, JSON.stringify(radios[sel]) !== originals[sel]) : false;
  $: bandInvalid = managedByGateway
    ? false
    : r
      ? (void s, r.ssids.some((ap) => {
          const origAp = origRadio?.ssids.find((x) => x.ifaceId === ap.ifaceId);
          return Boolean(ssidProblem(ap, r.band, origAp));
        }))
      : false;
  $: addInvalid = !isSsidValid(newSsid.trim()) || Boolean(keyProblem(newEnc, newKey, r?.band ?? '?'));
  $: editSharedInvalid = !isSsidValid(editSharedSsid.trim()) || Boolean(keyProblem(editSharedEnc, editSharedKey));
  $: strength = s ? pwStrength(s.key) : { label: '', color: '' };
  $: bandEncs = r ? bandEncOptions(r.band, s?.encryption) : ENC_OPTIONS;
  $: addEncs = r ? bandEncOptions(r.band) : ENC_OPTIONS;
  $: selectedMode = r ? wifiModeFromHtmode(r.htmode) : ('AX' as WifiMode);
  $: modeChoices = r ? supportedWifiModes(r.supportedHwmodes, r.supportedHtmodes, r.band, r.htmode) : [];
  $: widthChoices = r ? widthOptionsForMode(selectedMode, r.band, r.supportedHtmodes, r.htmode) : [];
  function onModeChange(nextMode: WifiMode) {
    if (!radios[sel]) return;
    radios[sel].htmode = switchWifiMode(radios[sel].htmode, nextMode, radios[sel].band, radios[sel].supportedHtmodes);
    radios = radios;
  }

  $: sharedSsids = getSharedSsids(radios);
  $: has6Ghz = radios.some((rr) => rr.band === '6');
  $: syncStrength = pwStrength(syncKey);
  $: syncTrim = syncSsid.trim();
  $: collidingBands = syncTrim
    ? radios.filter((rr) => rr.ssids.some((x) => x.ssid === syncTrim)).map((rr) => rr.bandLabel)
    : [];
  $: syncCanCreate = isSsidValid(syncTrim) && !keyProblem(syncEnc, syncKey) && collidingBands.length === 0;

  // A Wi-Fi client uplink (e.g. the Gateway's internet over Wi-Fi) shares the radio: any change
  // that reloads that radio briefly disconnects it. Say so before the user applies anything.
  $: uplinkRadios = tab === 'all' ? radios.filter((x) => x.uplinks?.length) : (r?.uplinks?.length ? [r] : []);
  $: uplinkWarning = uplinkRadios.length
    ? `Your internet connection also uses ${uplinkRadios.map((x) => `${x.bandLabel} (Wi-Fi uplink "${x.uplinks.join('", "')}")`).join(' and ')}. Saving changes on ${uplinkRadios.length > 1 || tab === 'all' ? 'these bands' : 'this band'} restarts the radio and drops the internet for a few seconds.`
    : '';

  /** Report any radio on this router whose Wi-Fi networks did not come up after an apply. */
  function verifyBroadcast(radioIds: string[]) {
    void waitForRadiosHealthy(radioIds).then((warns) => {
      for (const w of warns) toast(w, 'error');
    });
  }

  async function autoSyncGatewayMesh() {
    try {
      const res = await syncAdoptedBeacons();
      if (res.attempted === 0) return;
      // "Synced" only means the Beacon accepted the profile; confirm its radios really broadcast.
      for (const ip of res.syncedIps) {
        void checkBeaconRadios(ip).then((warns) => {
          for (const w of warns) toast(`Adopted AP ${ip}: ${w}`, 'error');
        }).catch(() => {});
      }
      if (res.outOfSyncIps.length > 0) {
        toast(
          `${res.syncedIps.length}/${res.attempted} Adopted APs synced. ${res.outOfSyncIps.length} marked Out of sync (open Beacons to sync).`,
          'info'
        );
      } else if (res.syncedIps.length > 0) {
        toast(`Main Wi-Fi synced to ${res.syncedIps.length} Adopted AP${res.syncedIps.length === 1 ? '' : 's'}.`, 'success');
      }
    } catch { /* ignore when flux-mesh is not installed */ }
  }

  async function executeApplyWireless(warnings: string[] = []): Promise<boolean> {
    if (!r) return false;
    const appliedRadioId = r.id;
    busy = true;
    try {
      await saveWireless(r, origRadio, defaultUbusClient, { radioOnly: managedByGateway });
      const keepName = s?.ssid;
      wifiConfirmOpen = false;
      await load({ selectSsidName: keepName });
      startRollbackConfirm('Wireless settings for ' + r.bandLabel, {
        warnings,
        onKeep: () => {
          void load({ selectSsidName: keepName });
          if (!managedByGateway) void autoSyncGatewayMesh();
        },
        onRevert: () => { void load(); }
      });
      verifyBroadcast([appliedRadioId]);
      return true;
    } catch (e: any) {
      toast(e?.message || 'Could not apply changes', 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  async function apply(skipPrompt = false): Promise<boolean> {
    if (!r) return false;
    for (const ap of r.ssids) {
      const origAp = origRadio?.ssids.find((x) => x.ifaceId === ap.ifaceId);
      const err = ssidProblem(ap, r.band, origAp);
      if (err) { toast(err, 'error'); return false; }
    }
    const tp = r.txpower.trim();
    const maxTp = r.txpowerOptions.length ? r.txpowerOptions[r.txpowerOptions.length - 1].dbm : 30;
    if (tp && (!/^\d+$/.test(tp) || Number(tp) > maxTp)) {
      toast(`Transmit power must be 0–${maxTp} dBm (or Driver default)`, 'error');
      return false;
    }

    let warnings: string[] = [];
    if (!skipPrompt) {
      const [counts, extWarn] = await Promise.all([
        getAssociatedCountsByIfname(),
        getExternalConflictWarning(['wireless'])
      ]);
      const risk = assessWirelessRisk({
        bandLabel: r.bandLabel,
        radioDisabled: r.disabled,
        prevRadioDisabled: Boolean(origRadio?.disabled),
        ssids: r.ssids.map((ap) => {
          const origAp = origRadio?.ssids.find((x) => x.ifaceId === ap.ifaceId);
          return {
            ssid: ap.ssid,
            network: ap.network,
            disabled: ap.disabled,
            prevDisabled: Boolean(origAp?.disabled),
            connectedClients: ap.ifname ? counts[ap.ifname] : undefined
          };
        })
      });
      warnings = [...risk.warnings, ...(extWarn ? [extWarn] : [])];
      if (warnings.length) {
        wifiConfirmWarnings = warnings;
        wifiConfirmOpen = true;
        return false;
      }
    }
    return executeApplyWireless(warnings);
  }
  function restoreBandSnapshot(bandIdx: number) {
    if (!originals[bandIdx]) return;
    radios[bandIdx] = JSON.parse(originals[bandIdx]);
    radios = radios;
    newMac = '';
  }
  function revert() {
    if (!originals[sel]) return;
    restoreBandSnapshot(sel);
    toast('Changes reverted', 'info');
  }

  const wirelessGuard: UnsavedGuard = {
    get label() {
      if (tab === 'all') return 'All Bands Wi-Fi';
      const band = radios[sel]?.bandLabel;
      return band ? `${band} Wi-Fi settings` : 'Wireless settings';
    },
    isDirty: () => {
      if ($session.readOnly) return false;
      if (tab === 'all') return Boolean(syncSsid.trim() || syncKey);
      return Boolean(radios[sel] && originals[sel] && JSON.stringify(radios[sel]) !== originals[sel]);
    },
    save: () => (tab === 'all' ? createShared() : apply(true)),
    discard: () => {
      if (tab === 'all') resetCreateShared();
      else restoreBandSnapshot(sel);
    }
  };
  onDestroy(registerUnsavedGuard(wirelessGuard));

  function openAddSsid() {
    guardNavigation(() => {
      newSsid = '';
      newEnc = r?.band === '6' ? 'sae' : 'sae-mixed';
      newKey = '';
      newIso = false;
      addOpen = true;
    }, [wirelessGuard]);
  }
  async function createSsid() {
    if (!r) return;
    const trimmed = newSsid.trim();
    busy = true;
    try {
      await addSsidToRadio(r.id, trimmed, newEnc, newKey, newIso, 'lan', r.band);
      addOpen = false;
      newSsid = ''; newKey = ''; newIso = false;
      await load({ selectSsidName: trimmed });
      verifyBroadcast([r.id]);
      startRollbackConfirm('New Wi-Fi network on ' + r.bandLabel, {
        onKeep: () => { void load(); void autoSyncGatewayMesh(); },
        onRevert: () => { void load(); }
      });
    } catch (e: any) {
      toast(e?.message || 'Could not add Wi-Fi network', 'error');
    } finally { busy = false; }
  }

  async function confirmDeleteSsid() {
    if (!deleteTarget) return;
    busy = true;
    try {
      await deleteSsid(deleteTarget);
      deleteTarget = '';
      ssidSel = 0;
      await load();
      startRollbackConfirm('Removed Wi-Fi network', { onKeep: () => { void load(); void autoSyncGatewayMesh(); }, onRevert: () => { void load(); } });
    } catch { toast('Could not remove Wi-Fi network', 'error'); }
    finally { busy = false; }
  }

  function selectBandTab(i: number) {
    if (tab === i) return;
    guardNavigation(() => {
      tab = i;
      ssidSel = 0;
      newMac = '';
    }, [wirelessGuard]);
  }
  function selectAllBandsTab() {
    if (tab === 'all') return;
    guardNavigation(() => {
      tab = 'all';
      newMac = '';
    }, [wirelessGuard]);
  }
  function selectSsidTab(si: number) {
    if (ssidSel === si) return;
    guardNavigation(() => {
      ssidSel = si;
      newMac = '';
    }, [wirelessGuard]);
  }
  async function createShared(): Promise<boolean> {
    if (!isSsidValid(syncTrim)) { toast('Wi-Fi name must be 1–32 bytes', 'error'); return false; }
    const bad = keyProblem(syncEnc, syncKey);
    if (bad) { toast(bad, 'error'); return false; }
    busy = true;
    try {
      await addSharedSsidAcrossRadios(radios, syncTrim, syncEnc, syncKey);
      const createdName = syncTrim;
      resetCreateShared();
      await load();
      verifyBroadcast(radios.map((x) => x.id));
      startRollbackConfirm(`Created "${createdName}" on all bands`, { onKeep: () => { void load(); void autoSyncGatewayMesh(); }, onRevert: () => { void load(); } });
      return true;
    } catch (e: any) {
      toast(e?.message || 'Could not create Wi-Fi across all bands', 'error');
      return false;
    } finally { busy = false; }
  }
  function openEditShared(sh: WifiSsid) {
    editSharedOrig = sh.ssid;
    editSharedSsid = sh.ssid;
    editSharedEnc = sh.encryption || 'sae-mixed';
    editSharedKey = sh.key;
  }
  async function saveEditShared() {
    const nextName = editSharedSsid.trim();
    if (!isSsidValid(nextName)) { toast('Wi-Fi name must be 1–32 bytes', 'error'); return; }
    const bad = keyProblem(editSharedEnc, editSharedKey);
    if (bad) { toast(bad, 'error'); return; }
    busy = true;
    try {
      await updateSharedSsidAcrossRadios(radios, editSharedOrig, nextName, editSharedEnc, editSharedKey);
      editSharedOrig = '';
      await load();
      verifyBroadcast(radios.map((x) => x.id));
      startRollbackConfirm(`Updated "${nextName}" on all bands`, { onKeep: () => { void load(); void autoSyncGatewayMesh(); }, onRevert: () => { void load(); } });
    } catch (e: any) {
      toast(e?.message || 'Could not update shared Wi-Fi', 'error');
    } finally { busy = false; }
  }
  async function confirmDeleteShared() {
    if (!deleteSharedTarget) return;
    busy = true;
    try {
      await deleteSharedSsidAcrossRadios(radios, deleteSharedTarget);
      deleteSharedTarget = '';
      await load();
      startRollbackConfirm('Removed shared Wi-Fi from all bands', { onKeep: () => { void load(); void autoSyncGatewayMesh(); }, onRevert: () => { void load(); } });
    } catch {
      toast('Could not remove shared Wi-Fi network', 'error');
    } finally {
      busy = false;
    }
  }

  function addMacFilter() {
    if (!radios[sel]?.ssids[ssidSel]) return;
    const parts = newMac.trim().split(/[\s,;]+/).map((x) => x.toUpperCase()).filter(Boolean);
    if (!parts.length) return;
    const bad = parts.find((m) => !isMac(m));
    if (bad) { toast(`Invalid MAC "${bad}" — use AA:BB:CC:DD:EE:FF`, 'error'); return; }
    for (const m of parts) {
      if (!radios[sel].ssids[ssidSel].maclist.includes(m)) {
        radios[sel].ssids[ssidSel].maclist = [...radios[sel].ssids[ssidSel].maclist, m];
      }
    }
    radios = radios;
    newMac = '';
  }
  function removeMacFilter(m: string) {
    if (!radios[sel]?.ssids[ssidSel]) return;
    radios[sel].ssids[ssidSel].maclist = radios[sel].ssids[ssidSel].maclist.filter((x) => x !== m);
    radios = radios;
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>
      {$pageMeta.title}
      {#if managedByGateway}
        <span class="statechip st-ok" style="vertical-align:middle;margin-left:8px">Managed by Gateway</span>
      {/if}
    </h1>
    <p>Configure your Wi-Fi networks, channels, and sharing QR code.</p>
  </div>
</div>

{#if managedByGateway}
  <MeshMembershipBanner onLeft={() => { void load(); }} />
  <div class="caution" style="margin-bottom:14px;background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 30%,transparent);color:var(--ink)">
    <Icon name="i-wifi" size={18} />
    <span>
      <b>Managed by Gateway:</b> This Adopted AP syncs Wi-Fi names, passwords, security, and Country / region from the Gateway. Only <b>Radio On/Off</b>, <b>Mode</b>, <b>Channel</b>, <b>Width</b>, and <b>Transmit power</b> are editable here.
    </span>
  </div>
{/if}

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:40px"></div><div class="skel" style="height:180px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={() => { void load(); }}>Retry</button></div></div>
{:else}
  <div class="seg" role="tablist">
    {#each radios as rr, i}
      <button class:active={tab === i} on:click={() => selectBandTab(i)}>{rr.bandLabel}</button>
    {/each}
    {#if radios.length > 1}
      <button class:active={tab === 'all'} on:click={selectAllBandsTab}>All Bands</button>
    {/if}
  </div>

  {#if uplinkWarning}
    <div class="top-banner banner-warn" role="status" style="margin:0 0 14px">
      <span>{uplinkWarning}</span>
    </div>
  {/if}

  {#key tab}
    <div class="page-enter">
  {#if tab === 'all'}
    {#if !managedByGateway}
    <div class="panel" style="max-width:820px;margin-bottom:16px">
      <div class="panel-h">
        <h2>Add Unified Wi-Fi (All Bands)</h2>
        <span class="sub">{radios.map((rr) => rr.bandLabel).join(' + ')}</span>
      </div>
      <div class="panel-b">
        <p class="hint" style="margin:0 0 12px">
          Add a new Wi-Fi network broadcast simultaneously on {radios.map((rr) => rr.bandLabel).join(', ')}. Existing per-band SSIDs stay untouched.
        </p>

        <div class="form-row">
          <div class="lbl">Network name (SSID)<Help text="New shared Wi-Fi name broadcast on every band (1–32 bytes)." /></div>
          <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:6px">
            <input type="text" bind:value={syncSsid} placeholder="e.g. Home-WiFi" style="width:min(300px,100%);min-width:0" disabled={$session.readOnly} />
            {#if collidingBands.length}
              <span class="hint" style="color:var(--warn)">
                "{syncTrim}" already exists on {collidingBands.join(' &amp; ')} — choose another name or edit it below.
              </span>
            {/if}
          </div>
        </div>

        <div class="form-row">
          <div class="lbl">Security<Help text="WPA3 or WPA2/WPA3 is recommended. Modern devices on 6 GHz require WPA3." /></div>
          <div class="ctl">
            <select bind:value={syncEnc} disabled={$session.readOnly}>
              {#each ENC_OPTIONS as o}<option value={o.v}>{o.label}</option>{/each}
            </select>
            {#if has6Ghz && syncEnc !== 'sae' && syncEnc !== 'owe' && syncEnc !== 'none'}
              <span class="hint">6 GHz will use WPA3-SAE automatically.</span>
            {/if}
            {#if has6Ghz && syncEnc === 'none'}
              <span class="hint">6 GHz will use OWE (open network) automatically.</span>
            {/if}
          </div>
        </div>

        {#if syncEnc !== 'none' && syncEnc !== 'owe'}
          <div class="form-row">
            <div class="lbl">Password<Help text="Use at least 12 characters with uppercase, lowercase, number, and special character." /></div>
            <div class="ctl" style="align-items:flex-start">
              <PasswordInput bind:value={syncKey} policy={true} placeholder="Minimum 12 characters" style="width:min(300px,100%);min-width:0" disabled={$session.readOnly} />
              {#if syncKey}<span class="strength" style="color:{syncStrength.color};margin-top:10px">{syncStrength.label}</span>{/if}
            </div>
          </div>
        {/if}

        {#if !$session.readOnly}
          <div class="form-actions">
            <button class="btn" type="button" on:click={resetCreateShared} disabled={(!syncSsid && !syncKey) || busy}>Clear</button>
            <button class="btn primary" type="button" on:click={createShared} disabled={!syncCanCreate || busy}>
              {busy ? 'Creating…' : 'Create on all bands'}
            </button>
          </div>
        {/if}
      </div>
    </div>
    {/if}

    {#if sharedSsids.length}
      <div class="panel" style="max-width:820px">
        <div class="panel-h">
          <h2>Active on All Bands <span class="cnt-pill">{sharedSsids.length}</span></h2>
          {#if managedByGateway}<span class="statechip st-ok">Managed by Gateway</span>{/if}
        </div>
        <div class="panel-b">
          {#each sharedSsids as sh}
            <div class="shared-row">
              <div style="min-width:0">
                <b style="font-size:14px">{sh.ssid}</b>
                <div class="hint mono">{ENC_OPTIONS.find((e) => e.v === sh.encryption)?.label ?? sh.encryption}</div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn sm" type="button" on:click={() => (syncQrTarget = sh)}><Icon name="i-qr" size={14} /> Share QR</button>
                {#if !$session.readOnly && !managedByGateway}
                  <button class="btn sm" type="button" on:click={() => openEditShared(sh)}>Edit</button>
                  <button class="btn sm danger" type="button" on:click={() => (deleteSharedTarget = sh.ssid)}>Delete SSID</button>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  {:else if r}
    <div class="panel" style="max-width:820px">
      <div class="panel-h" style="flex-wrap:wrap">
        <div style="display:flex;align-items:center;gap:10px">
          <span class="hcard-ic tone-cyan" style="width:32px;height:32px;border-radius:9px" aria-hidden="true"><Icon name="i-wifi" size={17} /></span>
          <h2>{r.bandLabel} — Wireless Settings</h2>
        </div>
        <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
          <span class="statechip {r.disabled ? 'st-paused' : 'st-ok'}">{r.disabled ? 'Radio Off' : 'Radio On'}</span>
          <label class="toggle" aria-label="Enable {r.bandLabel} radio">
            <input type="checkbox" checked={!r.disabled} disabled={$session.readOnly} on:change={(e) => { radios[sel].disabled = !e.currentTarget.checked; radios = radios; }} />
            <span class="track"></span><span class="knob"></span>
          </label>
          <Help text="Switches this Wi-Fi band on or off. Turning it off disconnects every device using it." />
        </div>
      </div>

      <div class="panel-b">
        <div class="ssid-subtabs-wrap">
          {#if r.ssids.length}
            <div class="seg" role="tablist" aria-label="Wi-Fi networks (SSIDs)" style="margin:0">
              {#each r.ssids as ss, si}
                <button type="button" role="tab" aria-selected={si === ssidSel} class:active={si === ssidSel} on:click={() => selectSsidTab(si)}>
                  {ss.ssid || `Network ${si + 1}`}
                </button>
              {/each}
            </div>
          {/if}
          {#if !$session.readOnly && !managedByGateway}
            <button class="btn sm" type="button" on:click={openAddSsid}>+ Add SSID</button>
          {/if}
        </div>

        {#if !r.ssids.length}
          <p class="hint" style="margin:6px 0 14px;text-align:center">No Wi-Fi networks (SSIDs) on this band. Click <strong>+ Add SSID</strong> above to create one.</p>
          <div class="form-row">
            <div class="lbl">Operating frequency<Help text="Mode, channel (frequency), and channel width matching LuCI. Auto picks the clearest legal channel for your region." /></div>
            <div class="ctl freq-ctl">
              <label class="freq-field">
                <span class="hint">Mode</span>
                <select value={selectedMode} on:change={(e) => onModeChange(e.currentTarget.value as WifiMode)} disabled={$session.readOnly}>
                  {#each modeChoices as m}<option value={m}>{m}</option>{/each}
                </select>
              </label>
              <label class="freq-field">
                <span class="hint">Channel</span>
                <select bind:value={radios[sel].channel} disabled={$session.readOnly}>
                  {#each channelOptions(r.band, r.channel, r.legalChannels) as c}<option value={c.channel}>{channelOptionLabel(c)}</option>{/each}
                </select>
              </label>
              <label class="freq-field">
                <span class="hint">Width</span>
                <select bind:value={radios[sel].htmode} disabled={$session.readOnly}>
                  {#each widthChoices as w}<option value={w.value}>{w.label}</option>{/each}
                </select>
              </label>
            </div>
          </div>
          <details class="adv" style="margin-top:8px">
            <summary>Advanced radio &amp; access settings</summary>
            <div class="advb">
              <div class="form-row">
                <div class="lbl">Country / region<Help text="Sets legal channels and transmit power limits for your country." /></div>
                <div class="ctl" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <select bind:value={radios[sel].country} disabled={$session.readOnly || managedByGateway}>
                    <option value="">Driver default</option>
                    {#each countries as c}<option value={c.code}>{c.code} — {c.name}</option>{/each}
                  </select>
                  {#if managedByGateway}<span class="statechip st-ok">Managed by Gateway</span>{/if}
                </div>
              </div>
              <div class="form-row" style="border:0">
                <div class="lbl">Transmit power<Help text="Radio output power in dBm. Higher values extend range; lower values cut neighbor interference and overlap. Hardware & country regulations cap the maximum." /></div>
                <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:6px">
                  {#if r.txpowerOptions.length}
                    <select bind:value={radios[sel].txpower} disabled={$session.readOnly}>
                      <option value="">Driver default (auto / max)</option>
                      {#each r.txpowerOptions as tp}
                        <option value={String(tp.dbm)}>
                          {tp.dbm} dBm ({tp.mw} mW){tp.active ? ' · active' : ''}
                        </option>
                      {/each}
                      {#if r.txpower && !r.txpowerOptions.some((o) => String(o.dbm) === r.txpower)}
                        <option value={r.txpower}>{r.txpower} dBm (saved)</option>
                      {/if}
                    </select>
                  {:else}
                    <div style="display:flex;align-items:center;gap:8px">
                      <input type="number" min="0" max="30" step="1" bind:value={radios[sel].txpower} placeholder="Auto (max)" style="width:120px" disabled={$session.readOnly} />
                      <span class="hint">dBm (0–30)</span>
                    </div>
                  {/if}
                  <span class="hint">{txpowerRangeHint(r)}</span>
                </div>
              </div>
            </div>
          </details>
        {:else if s}
          {#key s.ifaceId || ssidSel}
            <div class="page-enter">
              <div class="form-row">
                <div class="lbl">
                  Network name (SSID)<Help text="The Wi-Fi name devices see when they scan. 1–32 bytes." />
                  {#if managedByGateway}<span class="statechip st-ok" style="margin-left:6px">Managed by Gateway</span>{/if}
                </div>
                <div class="ctl"><input type="text" bind:value={radios[sel].ssids[ssidSel].ssid} style="width:min(300px,100%);min-width:0" disabled={$session.readOnly || managedByGateway} /></div>
              </div>

              <div class="form-row">
                <div class="lbl">IP &amp; DHCP range<Help text="The router interface and IPv4 address pool assigned to devices connecting to this Wi-Fi network." /></div>
                <div class="ctl">
                  <div class="ro-box">
                    <div class="ro-row">
                      <span class="ro-tag mono">{s.network || 'lan'}</span>
                      {#if selectedNetInfo}
                        <span class="ro-val mono">{selectedNetInfo.ip}/{selectedNetInfo.prefix}</span>
                      {:else}
                        <span class="ro-sub">Interface address unavailable</span>
                      {/if}
                    </div>
                    {#if selectedNetInfo}
                      <div class="ro-row">
                        <span class="ro-tag">{selectedNetInfo.dhcpRange ? 'DHCP range' : 'Subnet'}</span>
                        <span class="ro-val mono">{selectedNetInfo.dhcpRange || selectedNetInfo.subnetRange}</span>
                      </div>
                    {/if}
                  </div>
                </div>
              </div>

              <div class="form-row">
                <div class="lbl">SSID status &amp; visibility</div>
                <div class="ctl ssid-toggles">
                  <div class="ssid-toggle-item">
                    <span>Enable this SSID</span>
                    <label class="toggle"><input type="checkbox" aria-label="Enable this SSID" checked={!s.disabled} disabled={$session.readOnly || managedByGateway} on:change={(e) => { radios[sel].ssids[ssidSel].disabled = !e.currentTarget.checked; radios = radios; }} /><span class="track"></span><span class="knob"></span></label>
                  </div>
                  <div class="ssid-toggle-item">
                    <span>Hide SSID <Help text="Stops the name being broadcast, so devices must type it to join. Minor privacy only — not real security." /></span>
                    <label class="toggle"><input type="checkbox" aria-label="Hide SSID" bind:checked={radios[sel].ssids[ssidSel].hidden} disabled={$session.readOnly || managedByGateway} /><span class="track"></span><span class="knob"></span></label>
                  </div>
                </div>
              </div>

              <div class="form-row">
                <div class="lbl">Security<Help text="WPA3 is strongest; WPA2/WPA3 keeps older devices working." /></div>
                <div class="ctl"><select bind:value={radios[sel].ssids[ssidSel].encryption} style="width:min(320px,100%);min-width:0" disabled={$session.readOnly || managedByGateway}>{#each bandEncs as o}<option value={o.v}>{o.label}</option>{/each}</select></div>
              </div>

              {#if s.encryption !== 'none' && s.encryption !== 'owe'}
                <div class="form-row">
                  <div class="lbl">Password<Help text="Use at least 12 characters for a strong network." /></div>
                  <div class="ctl" style="align-items:flex-start">
                    <PasswordInput bind:value={radios[sel].ssids[ssidSel].key} policy={true} style="width:min(300px,100%);min-width:0" disabled={$session.readOnly || managedByGateway} oninput={() => { radios = radios; }} />
                    <span class="strength" style="color:{strength.color};margin-top:10px">{strength.label}</span>
                  </div>
                </div>
              {/if}

              <div class="form-row">
                <div class="lbl">Operating frequency<Help text="Mode, channel (frequency), and channel width matching LuCI. Auto picks the clearest legal channel for your region." /></div>
                <div class="ctl freq-ctl">
                  <label class="freq-field">
                    <span class="hint">Mode</span>
                    <select value={selectedMode} on:change={(e) => onModeChange(e.currentTarget.value as WifiMode)} disabled={$session.readOnly}>
                      {#each modeChoices as m}<option value={m}>{m}</option>{/each}
                    </select>
                  </label>
                  <label class="freq-field">
                    <span class="hint">Channel</span>
                    <select bind:value={radios[sel].channel} disabled={$session.readOnly}>
                      {#each channelOptions(r.band, r.channel, r.legalChannels) as c}<option value={c.channel}>{channelOptionLabel(c)}</option>{/each}
                    </select>
                  </label>
                  <label class="freq-field">
                    <span class="hint">Width</span>
                    <select bind:value={radios[sel].htmode} disabled={$session.readOnly}>
                      {#each widthChoices as w}<option value={w.value}>{w.label}</option>{/each}
                    </select>
                  </label>
                </div>
              </div>

              <details class="adv" style="margin-top:8px">
                <summary>Advanced radio &amp; access settings</summary>
                <div class="advb">
                  <div class="form-row">
                    <div class="lbl">Country / region<Help text="Sets legal channels and transmit power limits for your country." /></div>
                    <div class="ctl" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                      <select bind:value={radios[sel].country} disabled={$session.readOnly || managedByGateway}>
                        <option value="">Driver default</option>
                        {#each countries as c}<option value={c.code}>{c.code} — {c.name}</option>{/each}
                      </select>
                      {#if managedByGateway}<span class="statechip st-ok">Managed by Gateway</span>{/if}
                    </div>
                  </div>
                  <div class="form-row">
                    <div class="lbl">Transmit power<Help text="Radio output power in dBm. Higher values extend range; lower values cut neighbor interference and overlap. Hardware & country regulations cap the maximum." /></div>
                    <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:6px">
                      {#if r.txpowerOptions.length}
                        <select bind:value={radios[sel].txpower} disabled={$session.readOnly}>
                          <option value="">Driver default (auto / max)</option>
                          {#each r.txpowerOptions as tp}
                            <option value={String(tp.dbm)}>
                              {tp.dbm} dBm ({tp.mw} mW){tp.active ? ' · active' : ''}
                            </option>
                          {/each}
                          {#if r.txpower && !r.txpowerOptions.some((o) => String(o.dbm) === r.txpower)}
                            <option value={r.txpower}>{r.txpower} dBm (saved)</option>
                          {/if}
                        </select>
                      {:else}
                        <div style="display:flex;align-items:center;gap:8px">
                          <input type="number" min="0" max="30" step="1" bind:value={radios[sel].txpower} placeholder="Auto (max)" style="width:120px" disabled={$session.readOnly} />
                          <span class="hint">dBm (0–30)</span>
                        </div>
                      {/if}
                      <span class="hint">{txpowerRangeHint(r)}</span>
                    </div>
                  </div>
                  <div class="form-row">
                    <div class="lbl">Fast roaming (802.11r)<Help text="Smoother handoff across multiple APs with the same SSID." /></div>
                    <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={radios[sel].ssids[ssidSel].roaming} disabled={$session.readOnly || managedByGateway} /><span class="track"></span><span class="knob"></span></label></div>
                  </div>
                  <div class="form-row">
                    <div class="lbl">WMM / Wi-Fi QoS<Help text="Required for 802.11n/ac/ax/be speeds." /></div>
                    <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={radios[sel].ssids[ssidSel].wmm} disabled={$session.readOnly || managedByGateway} /><span class="track"></span><span class="knob"></span></label></div>
                  </div>
                  <div class="form-row">
                    <div class="lbl">Client isolation<Help text="Blocks wireless devices on this SSID from reaching each other." /></div>
                    <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={radios[sel].ssids[ssidSel].isolate} disabled={$session.readOnly || managedByGateway} /><span class="track"></span><span class="knob"></span></label></div>
                  </div>
                  <div class="form-row" style="border:0;align-items:flex-start">
                    <div class="lbl">MAC filter<Help text="Allow only listed MACs, or block specific MACs from joining this SSID." /></div>
                    <div class="ctl" style="flex-direction:column;align-items:stretch;gap:8px;max-width:340px">
                      <select bind:value={radios[sel].ssids[ssidSel].macfilter} disabled={$session.readOnly || managedByGateway}>
                        <option value="">Off (any device with password)</option>
                        <option value="deny">Block listed MACs</option>
                        <option value="allow">Allow only listed MACs</option>
                      </select>
                      {#if s.macfilter}
                        {#if !managedByGateway}
                          <div style="display:flex;gap:6px">
                            <input type="text" class="mono" bind:value={newMac} placeholder="AA:BB:CC:DD:EE:FF" style="flex:1"
                              on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addMacFilter(); } }} />
                            <button class="btn sm" type="button" on:click={addMacFilter}>Add</button>
                          </div>
                          <span class="hint" style="font-size:11px">Add one or multiple MACs separated by comma or space</span>
                        {/if}
                        <div>
                          {#each s.maclist as m}
                            <span class="chip">{m} {#if !managedByGateway}<button type="button" class="chip-x" on:click={() => removeMacFilter(m)}>✕</button>{/if}</span>
                          {/each}
                        </div>
                      {/if}
                    </div>
                  </div>
                </div>
              </details>
            </div>
          {/key}
        {/if}

        {#if s || !$session.readOnly}
          <div class="form-actions wifi-foot">
            {#if s}
              <div class="wifi-foot-left">
                <button class="btn" type="button" on:click={() => (qrOpen = true)}><Icon name="i-qr" size={14} /> Share QR</button>
                {#if !$session.readOnly && !managedByGateway}
                  <button class="btn danger" type="button" on:click={() => (deleteTarget = s.ifaceId)}>Delete SSID</button>
                {/if}
              </div>
            {/if}
            {#if !$session.readOnly}
              <div class="wifi-foot-right">
                <button class="btn" type="button" on:click={revert} disabled={!dirty || busy}>Revert</button>
                <button class="btn primary" type="button" on:click={() => apply()} disabled={!dirty || busy || bandInvalid}>{busy ? 'Applying…' : 'Apply'}</button>
              </div>
            {/if}
          </div>
        {/if}
      </div>
    </div>
  {/if}
    </div>
  {/key}

  <LuciMap maxWidth="900px" rows={tab === 'all'
    ? [
        { what: 'Add, rename, toggle, change security/password, or delete a shared SSID across radios', luci: 'Network → Wireless → [Each Radio] → [SSID] → Edit', config: '/etc/config/wireless (wifi-iface)' }
      ]
    : [
        { what: 'Add, rename, toggle, change security/password, or delete this SSID (hidden SSID, 802.11r, WMM, client isolation & MAC filter)', luci: 'Network → Wireless → [Selected Radio] → [SSID] → Edit', config: '/etc/config/wireless (wifi-iface)' },
        { what: 'Radio enable/disable, channel, channel width, transmit power & country code', luci: 'Network → Wireless → [Selected Radio] → Edit → General Setup / Advanced Settings', config: '/etc/config/wireless (wifi-device)' }
      ]} />
{/if}

<Modal open={qrOpen} title="Join Wi-Fi via QR Code" confirmLabel="Done" onConfirm={() => { qrOpen = false; }} onCancel={() => { qrOpen = false; }}>
  {#if s}
    <div style="display:grid;justify-items:center;gap:12px;padding:6px 0 10px">
      <QrCode value={wifiQrPayload(s.ssid, s.key, s.encryption, s.hidden)} label={`Wi-Fi QR code for ${s.ssid}`} />
      <div class="mono" style="font-size:13px;font-weight:700">{s.ssid}</div>
      <div class="hint">Point a phone camera at this code to connect automatically.</div>
    </div>
  {/if}
</Modal>

<Modal open={addOpen} title="Add another Wi-Fi network (SSID)" confirmLabel="Create SSID" {busy} confirmDisabled={addInvalid} onConfirm={createSsid} onCancel={() => (addOpen = false)}>
  <div style="display:grid;gap:10px;margin-bottom:10px">
    <div><label class="hint" for="ns-ssid">Network name (SSID)</label><input id="ns-ssid" type="text" bind:value={newSsid} placeholder="e.g. Home-IoT" style="width:100%" /></div>
    <div><label class="hint" for="ns-enc">Security</label><select id="ns-enc" bind:value={newEnc} style="width:100%">{#each addEncs as o}<option value={o.v}>{o.label}</option>{/each}</select></div>
    {#if newEnc !== 'none' && newEnc !== 'owe'}
      <div><label class="hint" for="ns-key">Password</label><PasswordInput id="ns-key" bind:value={newKey} policy={true} placeholder="Minimum 12 characters" style="width:100%" /></div>
    {/if}
    <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" bind:checked={newIso} /> Isolate devices from each other</label>
  </div>
</Modal>

<Modal open={!!deleteTarget} title="Delete Wi-Fi network?" message="Devices currently using this SSID will disconnect." confirmLabel="Delete SSID" danger={true} {busy} onConfirm={confirmDeleteSsid} onCancel={() => (deleteTarget = '')} />

<Modal open={!!syncQrTarget} title="Join Shared Wi-Fi via QR Code" confirmLabel="Done" onConfirm={() => { syncQrTarget = null; }} onCancel={() => { syncQrTarget = null; }}>
  {#if syncQrTarget}
    <div style="display:grid;justify-items:center;gap:12px;padding:6px 0 10px">
      <QrCode value={wifiQrPayload(syncQrTarget.ssid, syncQrTarget.key, syncQrTarget.encryption, syncQrTarget.hidden)} label={`Wi-Fi QR code for ${syncQrTarget.ssid}`} />
      <div class="mono" style="font-size:13px;font-weight:700">{syncQrTarget.ssid}</div>
      <div class="hint">Point a phone camera at this code to connect automatically.</div>
    </div>
  {/if}
</Modal>

<Modal open={!!editSharedOrig} title="Edit '{editSharedOrig}' on all bands" confirmLabel="Save on all bands" {busy} confirmDisabled={editSharedInvalid} onConfirm={saveEditShared} onCancel={() => { editSharedOrig = ''; }}>
  <div style="display:grid;gap:10px;margin-bottom:10px">
    <div><label class="hint" for="es-ssid">Network name (SSID)</label><input id="es-ssid" type="text" bind:value={editSharedSsid} style="width:100%" /></div>
    <div><label class="hint" for="es-enc">Security</label><select id="es-enc" bind:value={editSharedEnc} style="width:100%">{#each ENC_OPTIONS as o}<option value={o.v}>{o.label}</option>{/each}</select></div>
    {#if editSharedEnc !== 'none' && editSharedEnc !== 'owe'}
      <div><label class="hint" for="es-key">Password</label><PasswordInput id="es-key" bind:value={editSharedKey} policy={true} style="width:100%" /></div>
    {/if}
  </div>
</Modal>

<Modal open={!!deleteSharedTarget} title="Delete shared Wi-Fi from all bands?" message="This removes {deleteSharedTarget} from every band while keeping your other Wi-Fi networks untouched." confirmLabel="Delete from all bands" danger={true} {busy} onConfirm={confirmDeleteShared} onCancel={() => (deleteSharedTarget = '')} />

<Modal
  open={wifiConfirmOpen}
  title="Confirm wireless change"
  confirmLabel="Apply with rollback timer"
  danger={true}
  {busy}
  onConfirm={async () => { await executeApplyWireless(wifiConfirmWarnings); }}
  onCancel={() => { wifiConfirmOpen = false; }}
>
  <ul style="margin:0 0 8px;padding-left:18px;display:grid;gap:6px;font-size:13px;line-height:1.45">
    {#each wifiConfirmWarnings as w}<li>{w}</li>{/each}
  </ul>
  <p class="hint" style="margin:0">If your device loses Wi-Fi reachability, the router will automatically roll back these changes.</p>
</Modal>

<style>
  .shared-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-bottom: 1px solid var(--line-soft); }
  .shared-row:last-child { border-bottom: 0; }
  .chip-x { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0 2px; font-size: 11px; }
  .freq-ctl { display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-end; }
  .freq-field { display: flex; flex-direction: column; gap: 4px; }
  .freq-field .hint { font-size: 12px; }
  @media (max-width: 560px) {
  }
</style>
