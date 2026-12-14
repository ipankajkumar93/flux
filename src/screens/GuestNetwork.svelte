<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import QrCode from '../components/QrCode.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadGuestState, renumberGuestSubnet, saveGuest, setAllGuestsEnabled, createGuest, type GuestNet } from '../lib/guest';
  import { bandActivitySummary, bandEncOptions, keyProblem, pwStrength } from '../lib/wireless';
  import { isSsidValid, maskToPrefix, formatSubnetRange, formatDhcpPoolRange } from '../lib/validate';
  import { wifiQrPayload } from '../lib/qr';
  import { startRollbackConfirm } from '../lib/confirm';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import { removeIsolatedWifiNetwork } from '../lib/wifiNetTx';

  let guests: GuestNet[] = [];
  let originals: GuestNet[] = [];
  let subnetIp = '';
  let netmask = '255.255.255.0';
  let dhcpStart = '100';
  let dhcpLimit = '150';
  let dhcpDisabled = false;
  let subnetClash = '';
  let suggestedFreeIp = '';
  let loading = true;
  let error = '';
  let busy = false;
  let qrGuest: GuestNet | null = null;
  let removeOpen = false;
  let removeAll = false;

  async function removeGuest() {
    busy = true;
    try {
      const r = await removeIsolatedWifiNetwork('Guest Wi-Fi', 'guest', { alsoNetwork: removeAll });
      removeOpen = false;
      startRollbackConfirm(removeAll ? 'Removed guest network' : `Removed ${r.ssidsRemoved} guest Wi-Fi name${r.ssidsRemoved === 1 ? '' : 's'}`, { onKeep: load, onRevert: load });
    } catch (e: any) {
      toast(e?.message || 'Could not remove the guest network', 'error');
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
      originals = guests.map((g) => ({ ...g }));
      error = '';
    } catch {
      error = 'Could not read the wireless configuration.';
    } finally {
      loading = false;
    }
  }
  onMount(load);

  function dirty(i: number) {
    return originals[i] && JSON.stringify(guests[i]) !== JSON.stringify(originals[i]);
  }
  // Indices i come from the {#each guests} rows or the bounded loops below, so guests[i] exists (originals[i] is checked via !o).
  function keyDirty(i: number): boolean {
    const o = originals[i];
    return !o || guests[i]!.key !== o.key || o.encryption === 'none' || o.encryption === 'owe';
  }
  async function apply(i: number): Promise<boolean> {
    if (!isSsidValid(guests[i]!.ssid)) { toast('Guest Wi-Fi name must be 1–32 bytes', 'error'); return false; }
    const bad = keyProblem(guests[i]!.encryption, guests[i]!.key, guests[i]!.band, keyDirty(i));
    if (bad) { toast(bad, 'error'); return false; }
    busy = true;
    try {
      await saveGuest(guests[i]!);
      const snap = { ...guests[i]! };
      originals[i] = snap;
      originals = originals;
      startRollbackConfirm('Guest network ' + guests[i]!.bandLabel, {
        onKeep: () => { originals[i] = snap; originals = originals; },
        onRevert: load
      });
      return true;
    } catch (e: any) {
      toast(e?.message || 'Could not apply changes', 'error');
      return false;
    } finally {
      busy = false;
    }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Guest Wi-Fi settings',
    isDirty: () => !$session.readOnly && guests.some((_, i) => Boolean(dirty(i))),
    save: async () => {
      for (let i = 0; i < guests.length; i++) {
        if (dirty(i) && !(await apply(i))) return false;
      }
      return true;
    },
    discard: () => { guests = originals.map((o) => ({ ...o })); }
  }));
  async function toggleAll(enabled: boolean) {
    if (!guests.length || busy) return;
    const prev = guests.map((g) => g.disabled);
    const nextDisabled = !enabled;
    guests = guests.map((g) => ({ ...g, disabled: nextDisabled }));
    busy = true;
    try {
      await setAllGuestsEnabled(guests, enabled);
      originals = originals.map((o) => ({ ...o, disabled: nextDisabled }));
      startRollbackConfirm(enabled ? 'Enabled all guest networks' : 'Disabled all guest networks', {
        onKeep: () => { originals = originals.map((o) => ({ ...o, disabled: nextDisabled })); },
        onRevert: load
      });
    } catch (e: any) {
      guests = guests.map((g, i) => ({ ...g, disabled: prev[i]! })) // prev was mapped from guests, same length;
      toast(e?.message || 'Could not update guest networks', 'error');
    } finally {
      busy = false;
    }
  }
  async function setup() {
    busy = true;
    try {
      await createGuest();
      startRollbackConfirm('Guest network setup', { onKeep: load, onRevert: load });
    } catch (e: any) {
      toast(e?.message || 'Could not create the guest network', 'error');
    } finally {
      busy = false;
    }
  }
  async function fixSubnetClash() {
    if (!suggestedFreeIp || busy) return;
    busy = true;
    try {
      const nextIp = await renumberGuestSubnet(suggestedFreeIp);
      startRollbackConfirm(`Move Guest Wi-Fi to ${nextIp}/24`, { onKeep: load, onRevert: load });
    } catch (e: any) {
      toast(e?.message || 'Could not renumber Guest subnet', 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Give visitors internet access without sharing your main password or exposing your devices.</p></div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:140px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else if !guests.length}
  <div class="panel" style="max-width:720px"><div class="panel-b" style="text-align:center;padding:40px">
    <p style="margin:0 0 6px;font-weight:600">No guest network yet</p>
    <p class="hint" style="max-width:440px;margin:0 auto 18px">Create an isolated guest Wi-Fi across your radios: visitors get internet, but can't reach your own devices or your main password.</p>
    <button class="btn primary" on:click={setup} disabled={busy || $session.readOnly}>{busy ? 'Creating…' : 'Create guest network'}</button>
  </div></div>
{:else}
  {@const enabledCount = guests.filter((g) => !g.disabled).length}
  {#if subnetClash}
    <div class="caution" style="max-width:720px;margin-bottom:16px;justify-content:space-between;flex-wrap:wrap;gap:12px">
      <span><b>Subnet conflict:</b> Guest Wi-Fi (<span class="mono">{subnetIp}/24</span>) overlaps <span class="mono">{subnetClash}</span>.</span>
      {#if !$session.readOnly && suggestedFreeIp}
        <button class="btn sm primary" type="button" disabled={busy} on:click={fixSubnetClash}>Move to {suggestedFreeIp}/24</button>
      {/if}
    </div>
  {/if}
  <div class="panel" style="margin-bottom:18px;max-width:720px">
    <div class="panel-b master-toggle-card">
      <div class="master-toggle-info">
        <span class="hcard-ic tone-good" style="width:34px;height:34px;border-radius:10px" aria-hidden="true"><Icon name="i-guest" size={18} /></span>
        <div>
          <h2 style="margin:0;font-size:15.5px;font-weight:700">Guest Wi-Fi <Help text="Turn all guest Wi-Fi networks on or off together." /></h2>
          <div class="hint" style="margin-top:2px">{bandActivitySummary(originals.length ? originals : guests, 'guest Wi-Fi')}</div>
        </div>
      </div>
      <div class="master-toggle-ctl">
        <span class="statechip {enabledCount > 0 ? 'st-ok' : 'st-sched'}">{enabledCount === 0 ? 'Off' : `${enabledCount}/${guests.length} active`}</span>
        <label class="toggle" aria-label="Enable all guest networks">
          <input type="checkbox" checked={enabledCount > 0} disabled={busy || $session.readOnly} on:change={(e) => { void toggleAll(e.currentTarget.checked); }} />
          <span class="track"></span><span class="knob"></span>
        </label>
        {#if !$session.readOnly}
          <button class="btn sm danger" type="button" disabled={busy} on:click={() => { removeAll = false; removeOpen = true; }}>Delete SSID</button>
        {/if}
      </div>
    </div>
  </div>

  <div class="cardgrid">
    {#each guests as g, i}
      {@const st = pwStrength(g.key)}
      <div class="gcard" class:off={g.disabled}>
        <div class="gc-top"><b>{g.ssid || 'Guest'} · {g.bandLabel}</b>
          <div style="display:flex;align-items:center;gap:8px">
            <button class="btn icon-only" type="button" on:click={() => (qrGuest = g)} title="Share QR Code"><Icon name="i-qr" size={14} /></button>
            <label class="toggle"><input type="checkbox" checked={!g.disabled} disabled={$session.readOnly} on:change={(e) => { guests[i]!.disabled = !e.currentTarget.checked; guests = guests; }} /><span class="track"></span><span class="knob"></span></label>
          </div>
        </div>
        <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
          <div class="lbl">Network name (SSID)<Help text="The guest Wi-Fi name visitors see and join." /></div>
          <input type="text" bind:value={guests[i]!.ssid} disabled={$session.readOnly} />
        </div>
        <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
          <div class="lbl">Security</div>
          <select bind:value={guests[i]!.encryption} disabled={$session.readOnly}>
            {#each bandEncOptions(g.band, g.encryption) as o}<option value={o.v}>{o.label}</option>{/each}
          </select>
        </div>
        {#if g.encryption !== 'none' && g.encryption !== 'owe'}
          <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
            <div class="lbl">Password <span class="strength" style="color:{st.color};margin-left:6px">{st.label}</span></div>
            <PasswordInput bind:value={guests[i]!.key} policy={true} style="width:100%" disabled={$session.readOnly ?? false} oninput={() => { guests = guests; }} />
          </div>
        {/if}
        <div class="gc-meta">
          <label class="followlbl"><input type="checkbox" bind:checked={guests[i]!.isolate} disabled={$session.readOnly} /> Client isolation</label>
          <Help text="When on, guest devices can't see or talk to each other — only the internet." />
        </div>
        {#if !$session.readOnly}
          <div style="display:flex;justify-content:flex-end"><button class="btn primary" on:click={() => apply(i)} disabled={!dirty(i) || busy || !isSsidValid(g.ssid) || Boolean(keyProblem(g.encryption, g.key, g.band, keyDirty(i)))}>Apply</button></div>
        {/if}
      </div>
    {/each}
  </div>
  <div class="panel" style="max-width:720px;margin-top:18px">
    <div class="panel-h">
      <h2>IP &amp; DHCP range</h2>
      <Help text="Router address, IPv4 subnet, and DHCP pool assigned to devices connecting to Guest Wi-Fi." />
      <span class="sub mono">guest</span>
    </div>
    <div class="panel-b">
      <div class="ro-box" style="width:100%">
        <div class="ro-row">
          <span class="ro-tag">Router address</span>
          <span class="ro-val mono">{subnetIp ? `${subnetIp}/${maskToPrefix(netmask)}` : '—'}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">Subnet</span>
          <span class="ro-val mono">{formatSubnetRange(subnetIp, netmask) || '—'}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">DHCP pool</span>
          {#if dhcpDisabled}
            <span class="ro-sub">Disabled</span>
          {:else}
            <span class="ro-val mono">{formatDhcpPoolRange(subnetIp, netmask, dhcpStart, dhcpLimit) || '—'}</span>
          {/if}
        </div>
      </div>
    </div>
  </div>
  <details class="adv" style="max-width:720px;margin-top:18px"><summary>Advanced details</summary><div class="advb">Each guest SSID is a <span class="mono">wifi-iface</span> on bridge <span class="mono">br-guest</span> (<span class="mono">{subnetIp}/24</span>) with client isolation. The <span class="mono">guest</span> firewall zone forwards only to <span class="mono">wan</span>.</div></details>
  <LuciMap maxWidth="720px" rows={[
    { what: 'Create, toggle, rename, or set password/security/isolation on guest Wi-Fi SSIDs', luci: 'Network → Wireless → [Radio] → [Guest SSID] → Edit', config: '/etc/config/wireless' },
    { what: `Guest bridge (br-guest), subnet (${subnetIp}/24) & DHCP pool`, luci: 'Network → Interfaces → guest / Devices → br-guest', config: '/etc/config/network · /etc/config/dhcp' },
    { what: 'Guest isolation & WAN-only forwarding rule', luci: 'Network → Firewall → General Settings (Zones: guest) & Traffic Rules', config: '/etc/config/firewall' }
  ]} />
{/if}

<Modal open={!!qrGuest} title="Guest Wi-Fi QR Code" confirmLabel="Done" onConfirm={() => { qrGuest = null; }} onCancel={() => { qrGuest = null; }}>
  {#if qrGuest}
    <div style="display:grid;justify-items:center;gap:12px;padding:6px 0 10px">
      <QrCode value={wifiQrPayload(qrGuest.ssid, qrGuest.key, qrGuest.encryption)} label={`Guest Wi-Fi QR code for ${qrGuest.ssid}`} />
      <div class="mono" style="font-size:13px;font-weight:700">{qrGuest.ssid}</div>
      <div class="hint">Visitors can scan this to join your guest Wi-Fi instantly.</div>
    </div>
  {/if}
</Modal>

<style>
  .followlbl{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--ink-dim)}
  .master-toggle-card{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:14px 28px;text-align:center;padding:16px 20px}
  .master-toggle-info{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap}
  .master-toggle-ctl{display:flex;align-items:center;justify-content:center;gap:14px}
</style>

<Modal
  open={removeOpen}
  title="Delete guest Wi-Fi?"
  confirmLabel={removeAll ? 'Delete guest network' : 'Delete SSID'}
  danger={true}
  {busy}
  onConfirm={removeGuest}
  onCancel={() => { removeOpen = false; }}
>
  <p style="margin:0 0 10px">Devices connected to the guest Wi-Fi are disconnected and the guest Wi-Fi names stop broadcasting.</p>
  <label style="display:flex;gap:8px;align-items:flex-start;font-size:13px">
    <input type="checkbox" bind:checked={removeAll} style="margin-top:2px" />
    <span>Also delete the guest IP range, DHCP and firewall rules ({subnetIp || 'guest'}/{maskToPrefix(netmask)}). Leave this off to keep them for later.</span>
  </label>
</Modal>
