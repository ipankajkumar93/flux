<script lang="ts">
  import { tr } from '../lib/i18n';
  import { DEFAULT_NETMASK } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onDestroy } from 'svelte';
  import Modal from '../components/Modal.svelte';
  import Notice from '../components/Notice.svelte';
  import QrCode from '../components/QrCode.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import NetIpv6Card from '../components/NetIpv6Card.svelte';
  import NetShareCard from '../components/NetShareCard.svelte';
  import GuestMasterCard from '../components/guest/GuestMasterCard.svelte';
  import GuestWifiCard from '../components/guest/GuestWifiCard.svelte';
  import GuestIpPanel from '../components/guest/GuestIpPanel.svelte';
  import {
    loadGuestState,
    renumberGuestSubnet,
    saveGuest,
    setAllGuestsEnabled,
    createGuest,
    type GuestNet
  } from '../lib/guest';
  import { guestLuciRows, guestNetDirty, guestRemoveLabel, guestWifiProblem } from '../lib/guestView';
  import { maskToPrefix } from '../lib/validate';
  import { wifiQrPayload } from '../lib/qr';
  import { startRollbackConfirm } from '../lib/confirm';
  import { errorText } from '../lib/errors';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import { removeIsolatedWifiNetwork } from '../lib/wifiNetTx';
  import { followRename, syncSharedNets } from '../lib/wirelessRun';

  let guests = $state<GuestNet[]>([]);
  let originals = $state<GuestNet[]>([]);
  let subnetIp = $state('');
  let netmask = $state(DEFAULT_NETMASK);
  let dhcpStart = $state('100');
  let dhcpLimit = $state('150');
  let dhcpDisabled = $state(false);
  let subnetClash = $state('');
  let suggestedFreeIp = $state('');
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let qrGuest = $state<GuestNet | null>(null);
  let removeOpen = $state(false);
  let removeAll = $state(false);

  async function removeGuest() {
    busy = true;
    try {
      const r = await removeIsolatedWifiNetwork('Guest Wi-Fi', 'guest', { alsoNetwork: removeAll });
      removeOpen = false;
      startRollbackConfirm(guestRemoveLabel(removeAll, r.ssidsRemoved), { onKeep: kept, onRevert: load });
    } catch (e) {
      toast(errorText(e, tr('guestNetwork.couldNotRemoveTheGuest', 'Could not remove the guest network')), 'error');
    } finally {
      busy = false;
    }
  }

  async function load() {
    loading = true;
    try {
      const state = await loadGuestState();
      guests = state.guests;
      subnetIp = state.subnetIp;
      netmask = state.netmask;
      dhcpStart = state.dhcpStart;
      dhcpLimit = state.dhcpLimit;
      dhcpDisabled = state.dhcpDisabled;
      subnetClash = state.subnetClash;
      suggestedFreeIp = state.suggestedFreeIp;
      originals = state.guests.map((g) => ({ ...g }));
      error = '';
    } catch {
      error = tr('guestNetwork.couldNotReadTheWireless', 'Could not read the wireless configuration.');
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void load();
  });

  async function kept(renamed?: { ifaceId: string; ssid: string }) {
    await load();
    const moved = renamed ? await followRename(renamed) : false;
    void syncSharedNets(moved);
  }

  // Indices i come from the {#each guests} rows or the bounded loops below, so guests[i] exists.
  const dirty = (i: number): boolean => guestNetDirty(guests[i]!, originals[i]);

  async function apply(i: number): Promise<boolean> {
    const g = $state.snapshot(guests[i]!);
    const old = $state.snapshot(originals[i]);
    const bad = guestWifiProblem(g, originals[i]);
    if (bad) {
      toast(bad, 'error');
      return false;
    }
    if (busy) return false;
    busy = true;
    try {
      const label = 'Guest network ' + g.bandLabel;
      await saveGuest(g);
      // Show what the router now has, not the local edit (C-33).
      await load();
      startRollbackConfirm(label, { onKeep: () => kept(old && old.ssid !== g.ssid ? old : undefined), onRevert: load });
      return true;
    } catch (e) {
      toast(errorText(e, tr('guestNetwork.couldNotApplyChanges', 'Could not apply changes')), 'error');
      return false;
    } finally {
      busy = false;
    }
  }
  onDestroy(
    registerUnsavedGuard({
      label: 'Guest Wi-Fi settings',
      isDirty: () => !$session.readOnly && guests.some((_, i) => dirty(i)),
      save: async () => {
        for (let i = 0; i < guests.length; i++) {
          if (dirty(i) && !(await apply(i))) return false;
        }
        return true;
      },
      discard: () => {
        guests = originals.map((o) => ({ ...o }));
      }
    })
  );
  async function toggleAll(enabled: boolean) {
    if (!guests.length || busy) return;
    const prev = guests.map((g) => g.disabled);
    guests = guests.map((g) => ({ ...g, disabled: !enabled }));
    busy = true;
    try {
      await setAllGuestsEnabled($state.snapshot(guests), enabled);
      await load(); // re-read instead of trusting the local snapshot (C-33)
      startRollbackConfirm(enabled ? 'Enabled all guest networks' : 'Disabled all guest networks', {
        onKeep: kept,
        onRevert: load
      });
    } catch (e) {
      // prev was mapped from guests, same length
      guests = guests.map((g, i) => ({ ...g, disabled: prev[i]! }));
      toast(errorText(e, tr('guestNetwork.couldNotUpdateGuestNetworks', 'Could not update guest networks')), 'error');
    } finally {
      busy = false;
    }
  }
  async function setup() {
    busy = true;
    try {
      await createGuest();
      startRollbackConfirm('Guest network setup', { onKeep: kept, onRevert: load });
    } catch (e) {
      toast(errorText(e, tr('guestNetwork.couldNotCreateTheGuest', 'Could not create the guest network')), 'error');
    } finally {
      busy = false;
    }
  }
  async function fixSubnetClash() {
    if (!suggestedFreeIp || busy) return;
    busy = true;
    try {
      const nextIp = await renumberGuestSubnet(suggestedFreeIp);
      startRollbackConfirm(`Move Guest Wi-Fi to ${nextIp}/24`, { onKeep: kept, onRevert: load });
    } catch (e) {
      toast(errorText(e, tr('guestNetwork.couldNotRenumberGuestSubnet', 'Could not renumber Guest subnet')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('guestNetwork.giveVisitorsInternetAccessWithout', 'Give visitors internet access without sharing your main password or exposing your devices.')}</p>
  </div>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12"><div class="skel u-h-140"></div></div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-c-crit-text u-m-0-0-14">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else if !guests.length}
  <div class="panel u-max-w-720">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-m-0-0-6 u-fw-600">{tr('guestNetwork.noGuestNetworkYet', 'No guest network yet')}</p>
      <p class="hint u-max-w-440 u-m-0-auto-18">
        {tr('guestNetwork.createAnIsolatedGuestWi', 'Create an isolated guest Wi-Fi across your radios: visitors get internet, but can\'t reach your own devices or your main password.')}
      </p>
      <button class="btn primary" onclick={setup} disabled={busy || $session.readOnly}>
        {busy ? tr('common.creating', 'Creating…') : tr('guestNetwork.createGuestNetwork', 'Create guest network')}
      </button>
    </div>
  </div>
{:else}
  <GuestMasterCard
    {guests}
    {originals}
    {subnetIp}
    {subnetClash}
    {suggestedFreeIp}
    {busy}
    onMoveSubnet={fixSubnetClash}
    onToggle={(enabled) => void toggleAll(enabled)}
    onDelete={() => {
      removeAll = false;
      removeOpen = true;
    }}
  />

  <div class="cardgrid">
    {#each guests as g, i (i)}
      <GuestWifiCard
        bind:g={guests[i]!}
        orig={originals[i]}
        {busy}
        onQr={() => (qrGuest = g)}
        onApply={() => void apply(i)}
      />
    {/each}
  </div>
  <div class="u-mt-18">
    <NetShareCard id="guest" network={tr('common.guestWiFi', 'Guest Wi-Fi')} bind:busy onChanged={load} />
    <NetIpv6Card id="guest" network={tr('common.guestWiFi', 'Guest Wi-Fi')} bind:busy />
  </div>
  <GuestIpPanel {subnetIp} {netmask} {dhcpStart} {dhcpLimit} {dhcpDisabled} />
  <Notice tone="info" role="note" class="u-max-w-720 u-mt-18">
    <b>{tr('guestNetwork.sharedNamesTitle', 'Shared local names:')}</b>
    {tr('guestNetwork.sharedNamesBody', 'Devices on Guest Wi-Fi can still look up local names of the main network, because one DNS server answers both. They cannot reach those devices; the firewall blocks guest access to your home network.')}
  </Notice>
  <details class="adv u-max-w-720 u-mt-18">
    <summary>{tr('common.advancedDetails', 'Advanced details')}</summary>
    <div class="advb">
      {tr('guestNetwork.eachGuestSsidIsA', 'Each guest SSID is a')} <span class="mono">{tr('guestNetwork.wifiIface', 'wifi-iface')}</span> {tr('guestNetwork.onBridge', 'on bridge')} <span class="mono">{tr('guestNetwork.brGuest', 'br-guest')}</span> (<span
        class="mono"
      >
        {subnetIp}/24
      </span>{tr('guestNetwork.withClientIsolationThe', ') with client isolation. The')} <span class="mono">{tr('guestNetwork.guest', 'guest')}</span> {tr('guestNetwork.firewallZoneForwardsOnlyTo', 'firewall zone forwards only to')}
      <span class="mono">{tr('common.wan', 'wan')}</span>.
    </div>
  </details>
  <LuciMap maxWidth="720px" rows={guestLuciRows(subnetIp)} />
{/if}

<Modal
  open={!!qrGuest}
  title={tr('guestNetwork.guestWiFiQrCode', 'Guest Wi-Fi QR Code')}
  confirmLabel={tr('common.done', 'Done')}
  onConfirm={() => {
    qrGuest = null;
  }}
  onCancel={() => {
    qrGuest = null;
  }}
>
  {#if qrGuest}
    <div class="u-grid u-justify-items-center u-gap-12 u-p-6-0-10">
      <QrCode
        value={wifiQrPayload(qrGuest.ssid, qrGuest.key, qrGuest.encryption)}
        label={`Guest Wi-Fi QR code for ${qrGuest.ssid}`}
      />
      <div class="mono u-fs-13 u-fw-700">{qrGuest.ssid}</div>
      <div class="hint">{tr('guestNetwork.visitorsCanScanThisTo', 'Visitors can scan this to join your guest Wi-Fi instantly.')}</div>
    </div>
  {/if}
</Modal>

<Modal
  open={removeOpen}
  title={tr('guestNetwork.deleteGuestWiFi', 'Delete guest Wi-Fi?')}
  confirmLabel={removeAll ? tr('guestNetwork.deleteGuestNetwork', 'Delete guest network') : tr('common.deleteSsid', 'Delete SSID')}
  danger={true}
  {busy}
  onConfirm={removeGuest}
  onCancel={() => {
    removeOpen = false;
  }}
>
  <p class="u-m-0-0-10">
    {tr('guestNetwork.devicesConnectedToTheGuest', 'Devices connected to the guest Wi-Fi are disconnected and the guest Wi-Fi names stop broadcasting.')}
  </p>
  <label class="u-flex u-gap-8 u-items-flex-start u-fs-13">
    <input type="checkbox" bind:checked={removeAll} class="u-mt-2" />
    <span>
      {tr('guestNetwork.alsoDeleteTheGuestIp', 'Also delete the guest IP range, DHCP and firewall rules ({v}/{v2}). Leave this off to keep them for later.', { v: subnetIp || 'guest', v2: maskToPrefix(netmask) })}
    </span>
  </label>
</Modal>
