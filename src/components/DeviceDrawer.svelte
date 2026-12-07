<script lang="ts">
  import { onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import { inspectedDeviceMac, go, session } from '../lib/stores';
  import { bandName, bandClass } from '../lib/net';
  import {
    loadDevices, reserveIp, removeReservation, renameDevice, setBlocked, wake, kickClient,
    type DeviceRow
  } from '../lib/devices';
  import { isIpv4 } from '../lib/validate';
  import { toast } from '../lib/toast';

  let row: DeviceRow | null = null;
  let loading = false;
  let busy = false;
  let draftName = '';
  let draftIp = '';

  $: if ($inspectedDeviceMac) {
    void loadTarget($inspectedDeviceMac);
  } else {
    row = null;
  }

  async function loadTarget(mac: string) {
    loading = true;
    try {
      const list = await loadDevices();
      row = list.find((d) => d.mac.toUpperCase() === mac.toUpperCase()) ?? null;
      if (row) {
        draftName = row.name === row.mac ? '' : row.name;
        draftIp = row.reservedIp || row.ip || '';
      }
    } catch {
      row = null;
    } finally {
      loading = false;
    }
  }

  function close() {
    inspectedDeviceMac.set(null);
  }
  function onKey(e: KeyboardEvent) {
    if ($inspectedDeviceMac && e.key === 'Escape') close();
  }
  if (typeof window !== 'undefined') window.addEventListener('keydown', onKey);
  onDestroy(() => {
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onKey);
  });

  async function doRename() {
    if (!row) return;
    busy = true;
    try {
      await renameDevice(row.mac, draftName, row.reserveId);
      toast('Device renamed');
      await loadTarget(row.mac);
    } catch { toast('Could not rename device', 'error'); }
    finally { busy = false; }
  }
  async function doReserve() {
    if (!row) return;
    if (!isIpv4(draftIp)) { toast('Enter a valid IPv4 address', 'error'); return; }
    busy = true;
    try {
      await reserveIp(row.mac, draftIp.trim(), row.name, row.reserveId);
      toast(`Fixed IP ${draftIp.trim()} saved`);
      await loadTarget(row.mac);
    } catch { toast('Could not save fixed IP', 'error'); }
    finally { busy = false; }
  }
  async function doUnreserve() {
    if (!row?.reserveId) return;
    busy = true;
    try {
      await removeReservation(row.reserveId);
      toast('Fixed IP removed', 'info');
      await loadTarget(row.mac);
    } catch { toast('Could not remove fixed IP', 'error'); }
    finally { busy = false; }
  }
  async function toggleBlock() {
    if (!row) return;
    busy = true;
    const next = !row.blocked;
    try {
      await setBlocked(row.mac, row.name, next, row.blockId);
      toast(next ? `${row.name} blocked` : `${row.name} unblocked`);
      await loadTarget(row.mac);
    } catch { toast('Could not change block state', 'error'); }
    finally { busy = false; }
  }
  async function doKick() {
    if (!row?.ifname) return;
    busy = true;
    try {
      await kickClient(row.ifname, row.mac);
      toast(`Disconnected ${row.name} from Wi-Fi`);
      await loadTarget(row.mac);
    } catch { toast('Could not disconnect Wi-Fi client', 'error'); }
    finally { busy = false; }
  }
  async function doWake() {
    if (!row) return;
    busy = true;
    try {
      await wake(row.mac);
      toast(`Wake signal sent to ${row.name}`);
    } catch { toast('Could not wake device — install etherwake', 'error'); }
    finally { busy = false; }
  }
</script>

{#if $inspectedDeviceMac}
  <div class="drawer-back" role="presentation" on:click={(e) => { if (e.target === e.currentTarget) close(); }}>
    <div class="drawer" role="dialog" aria-modal="true" aria-label="Device details">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
        <b style="font-size:16px">Device Inspector</b>
        <button class="btn icon-only ghost" type="button" on:click={close} aria-label="Close drawer"><Icon name="i-x" size={16} /></button>
      </div>

      {#if loading && !row}
        <div class="skel" style="height:56px"></div>
        <div class="skel" style="height:140px"></div>
      {:else if !row}
        <p class="hint">Device details not found.</p>
      {:else}
        <div style="display:flex;gap:12px;align-items:center;padding-bottom:14px;border-bottom:1px solid var(--line-soft)">
          <div class="devicon"><Icon name={row.kind} size={24} /></div>
          <div style="min-width:0">
            <b style="font-size:15px;display:block;overflow:hidden;text-overflow:ellipsis">{row.name}</b>
            <div class="hint mono">{row.mac}</div>
          </div>
          <span class="statechip {row.online ? 'st-ok' : 'st-sched'}" style="margin-left:auto">{row.online ? 'Online' : 'Offline'}</span>
        </div>

        <div>
          <div class="kv"><span class="l">IP address</span><span class="r">{row.ip || '—'}</span></div>
          <div class="kv"><span class="l">Connection</span><span class="r"><span class="bandchip {bandClass[row.band]}">{bandName[row.band]}</span></span></div>
          {#if row.signalDbm != null}
            <div class="kv"><span class="l">Signal strength</span><span class="r">{row.signalDbm} dBm</span></div>
          {/if}
          {#if row.ifname}
            <div class="kv"><span class="l">Wi-Fi radio iface</span><span class="r">{row.ifname}</span></div>
          {/if}
          <div class="kv"><span class="l">Fixed IP</span><span class="r">{row.reservedIp || 'Dynamic (DHCP)'}</span></div>
        </div>

        {#if !$session.readOnly}
          <div class="panel" style="box-shadow:none">
            <div class="panel-b" style="padding:14px;display:grid;gap:12px">
              <div>
                <label class="hint" for="dr-name" style="display:block;margin-bottom:5px">Friendly name</label>
                <div style="display:flex;gap:6px">
                  <input id="dr-name" type="text" bind:value={draftName} placeholder="Device name" style="flex:1;min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void doRename(); } }} />
                  <button class="btn sm" type="button" on:click={doRename} disabled={busy}>Save</button>
                </div>
              </div>

              <div>
                <label class="hint" for="dr-ip" style="display:block;margin-bottom:5px">Fixed IP address</label>
                <div style="display:flex;gap:6px">
                  <input id="dr-ip" type="text" class="mono" bind:value={draftIp} placeholder="192.168.1.50" style="flex:1;min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void doReserve(); } }} />
                  <button class="btn sm primary" type="button" on:click={doReserve} disabled={busy}>Save</button>
                  {#if row.reserveId}
                    <button class="btn icon-only" type="button" on:click={doUnreserve} disabled={busy} title="Remove fixed IP">✕</button>
                  {/if}
                </div>
              </div>
            </div>
          </div>

          <div style="display:grid;gap:8px">
            <button class="btn {row.blocked ? '' : 'danger'}" type="button" on:click={toggleBlock} disabled={busy}>
              <Icon name="i-shield" size={16} /> {row.blocked ? 'Unblock internet access' : 'Block internet access'}
            </button>
            <button class="btn" type="button" on:click={() => { close(); go('parental'); }}>
              <Icon name="i-kids" size={16} /> Set parental schedule
            </button>
            {#if row.ifname}
              <button class="btn" type="button" on:click={doKick} disabled={busy}>
                <Icon name="i-wifi" size={16} /> Disconnect from Wi-Fi
              </button>
            {/if}
            <button class="btn" type="button" on:click={doWake} disabled={busy}>
              <Icon name="i-power" size={16} /> Send Wake-on-LAN
            </button>
          </div>
        {/if}
      {/if}
    </div>
  </div>
{/if}
