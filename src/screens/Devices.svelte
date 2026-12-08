<script lang="ts">
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { bandName, bandClass, bandStroke, type Band } from '../lib/net';
  import { loadWireless, type WifiRadio } from '../lib/wireless';
  import {
    loadDevices, reserveIp, removeReservation, renameDevice, setBlocked, wake, kickClient, type DeviceRow
  } from '../lib/devices';
  import { isIpv4, isMac } from '../lib/validate';
  import { inspectedDeviceMac, session } from '../lib/stores';
  import { toast } from '../lib/toast';

  type Filter = 'all' | 'online' | 'offline' | 'fixed' | 'blocked';
  type ConnFilter = 'all' | 'wired' | 'wireless' | '24' | '5' | '6';
  const FILTERS: [Filter, string][] = [
    ['all', 'All'], ['online', 'Online'], ['offline', 'Offline'], ['fixed', 'Fixed IP'], ['blocked', 'Blocked']
  ];
  const WIFI_BAND_ORDER: ('24' | '5' | '6')[] = ['24', '5', '6'];

  let rows: DeviceRow[] = [];
  let radios: WifiRadio[] = [];
  let loading = true;
  let error = '';
  let busy = '';
  let editing = '';
  let draftName = '';
  let query = '';
  let filter: Filter = 'all';
  let connFilter: ConnFilter = 'all';

  let showAdd = false;
  let addMac = '';
  let addIp = '';
  let addName = '';

  async function load() {
    loading = true;
    try {
      const [devs, rads] = await Promise.all([
        loadDevices(),
        loadWireless().catch(() => [] as WifiRadio[])
      ]);
      rows = devs;
      radios = rads;
      error = '';
    } catch {
      error = 'Could not read the device list from the router.';
    } finally {
      loading = false;
    }
  }
  onMount(load);

  const isWifiBand = (b: string): b is '24' | '5' | '6' => b === '24' || b === '5' || b === '6';

  $: statusRows = rows.filter((r) => {
    if (filter === 'online' && !r.online) return false;
    if (filter === 'offline' && r.online) return false;
    if (filter === 'fixed' && !r.reservedIp) return false;
    if (filter === 'blocked' && !r.blocked) return false;
    return true;
  });

  $: applicableWifiBands = (() => {
    const present = new Set<'24' | '5' | '6'>();
    for (const r of radios) {
      if (!r.disabled && isWifiBand(r.band)) present.add(r.band);
    }
    for (const d of rows) {
      if (d.online && isWifiBand(d.band)) present.add(d.band);
    }
    return WIFI_BAND_ORDER.filter((b) => present.has(b));
  })();

  $: connOptions = (() => {
    const opts: { id: ConnFilter; label: string; count: number; dot?: string }[] = [
      { id: 'all', label: 'All', count: statusRows.length },
      { id: 'wired', label: 'Wired', count: statusRows.filter((r) => r.online && r.band === 'wired').length, dot: bandStroke.wired }
    ];
    if (applicableWifiBands.length > 1) {
      opts.push({
        id: 'wireless',
        label: 'Wireless',
        count: statusRows.filter((r) => r.online && isWifiBand(r.band)).length
      });
    }
    for (const b of applicableWifiBands) {
      opts.push({
        id: b,
        label: applicableWifiBands.length === 1 ? `Wireless (${bandName[b]})` : bandName[b],
        count: statusRows.filter((r) => r.online && r.band === b).length,
        dot: bandStroke[b]
      });
    }
    return opts;
  })();

  $: if (filter === 'offline' || !connOptions.some((o) => o.id === connFilter)) connFilter = 'all';

  $: filtered = statusRows.filter((r) => {
    if (connFilter === 'wired' && !(r.online && r.band === 'wired')) return false;
    if (connFilter === 'wireless' && !(r.online && isWifiBand(r.band))) return false;
    if (isWifiBand(connFilter) && !(r.online && r.band === connFilter)) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return r.name.toLowerCase().includes(q) || r.ip.toLowerCase().includes(q) || r.mac.toLowerCase().includes(q);
  });

  async function doReserve(r: DeviceRow) {
    const ip = (r.reservedIp ? r.draftIp : r.ip).trim();
    if (!isIpv4(ip)) { toast('Enter a valid IP address (e.g. 192.168.1.50)', 'error'); return; }
    busy = r.mac;
    try { await reserveIp(r.mac, ip, r.name, r.reserveId); toast(`Fixed IP ${ip} set for ${r.name}`); await load(); }
    catch { toast('Could not set the fixed IP', 'error'); }
    finally { busy = ''; }
  }
  async function doUnreserve(r: DeviceRow) {
    if (!r.reserveId) return;
    busy = r.mac;
    try { await removeReservation(r.reserveId); toast(`Fixed IP removed for ${r.name}`, 'info'); await load(); }
    catch { toast('Could not remove the fixed IP', 'error'); }
    finally { busy = ''; }
  }
  async function toggleBlock(r: DeviceRow) {
    busy = r.mac;
    const next = !r.blocked;
    try {
      await setBlocked(r.mac, r.name, next, r.blockId);
      toast(next ? `${r.name} blocked from the internet` : `${r.name} unblocked`);
      await load();
    } catch { toast('Could not change the block setting', 'error'); }
    finally { busy = ''; }
  }
  async function doWake(r: DeviceRow) {
    busy = r.mac;
    try { await wake(r.mac); toast(`Wake signal sent to ${r.name}`); }
    catch { toast('Could not wake device — install the "etherwake" package', 'error'); }
    finally { busy = ''; }
  }
  async function doKick(r: DeviceRow) {
    if (!r.ifname) return;
    busy = r.mac;
    try { await kickClient(r.ifname, r.mac); toast(`Disconnected ${r.name} from Wi-Fi`); await load(); }
    catch { toast('Could not disconnect Wi-Fi client', 'error'); }
    finally { busy = ''; }
  }
  function startRename(r: DeviceRow) { editing = r.mac; draftName = r.name === r.mac ? '' : r.name; }
  async function saveRename(r: DeviceRow) {
    busy = r.mac;
    try { await renameDevice(r.mac, draftName, r.reserveId); editing = ''; toast('Device renamed'); await load(); }
    catch { toast('Could not rename the device', 'error'); }
    finally { busy = ''; }
  }

  async function saveManual() {
    if (!isMac(addMac)) { toast('Enter a valid MAC address (AA:BB:CC:DD:EE:FF)', 'error'); return; }
    if (!isIpv4(addIp)) { toast('Enter a valid IPv4 address', 'error'); return; }
    busy = 'manual';
    try {
      await reserveIp(addMac.trim(), addIp.trim(), addName.trim() || addMac.trim(), null);
      toast('Static device added');
      showAdd = false; addMac = ''; addIp = ''; addName = '';
      await load();
    } catch { toast('Could not add static device', 'error'); }
    finally { busy = ''; }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">General</div>
    <h1>Devices</h1>
    <p>Everything on your network. Give a device a fixed address, block its internet, disconnect it, or wake it up.</p>
  </div>
  {#if !$session.readOnly}
    <button class="btn primary" on:click={() => (showAdd = true)}>+ Add static device</button>
  {/if}
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px">
    <div class="skel" style="height:36px"></div>
    <div class="skel" style="height:36px"></div>
    <div class="skel" style="height:36px"></div>
  </div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <div class="seg" role="tablist">
    {#each FILTERS as [id, lbl]}
      <button class:active={filter === id} on:click={() => (filter = id)}>{lbl}</button>
    {/each}
  </div>

  <div class="panel">
    <div class="panel-h">
      <h2>Connected &amp; known devices</h2>
      <input class="tsearch" type="search" bind:value={query} placeholder="Search name, IP, or MAC…" aria-label="Search devices" />
      <span class="sub" style="margin-left:12px">{filtered.length} of {rows.length}</span>
    </div>
    {#if filter !== 'offline' && connOptions.length > 1}
      <div class="conn-bar" role="group" aria-label="Filter by connection">
        <span class="conn-lbl">Connection</span>
        <div class="conn-pills">
          {#each connOptions as opt (opt.id)}
            <button
              type="button"
              class="conn-pill"
              class:active={connFilter === opt.id}
              aria-pressed={connFilter === opt.id}
              on:click={() => (connFilter = opt.id)}
            >
              {#if opt.dot}<i class="cdot" style="background:{opt.dot}" aria-hidden="true"></i>{/if}
              <span>{opt.label}</span>
              <span class="ccnt">{opt.count}</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}
    <div style="overflow-x:auto">
      <table class="clients devtable">
        <thead>
          <tr>
            <th>Device</th>
            <th>Connection</th>
            <th>Fixed IP<Help text="Always give this device the same local address. Useful for port forwarding, printers, servers and NAS." /></th>
            <th style="text-align:center">Block internet<Help text="Cuts this device off from the internet (it can still reach the router). Toggle back any time." /></th>
            <th style="text-align:right">Actions<Help text="Send Wake-on-LAN or kick a Wi-Fi device off the network." /></th>
          </tr>
        </thead>
        <tbody>
          {#each filtered as r (r.mac)}
            <tr class:offline={!r.online} on:click={() => inspectedDeviceMac.set(r.mac)}>
              <td>
                <div class="cname">
                  <span class="mi"><Icon name={r.kind} size={17} /></span>
                  <span>
                    {#if editing === r.mac}
                      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                      <span class="renamebox" on:click|stopPropagation>
                        <input class="nameden" type="text" bind:value={draftName} placeholder="Device name" spellcheck="false" />
                        <button class="btn sm" on:click={() => saveRename(r)} disabled={busy === r.mac}>Save</button>
                        <button class="btn icon-only ghost" title="Cancel" on:click={() => (editing = '')} disabled={busy === r.mac}>✕</button>
                      </span>
                    {:else}
                      <b>{r.name}</b>
                      {#if !$session.readOnly}
                        <button class="renamebtn" title="Rename device" aria-label="Rename device" on:click|stopPropagation={() => startRename(r)}>
                          <Icon name="i-edit" size={13} />
                        </button>
                      {/if}
                    {/if}
                    <small class="mono">{r.mac}{#if !r.online} · offline{/if}{#if r.signalDbm != null} · {r.signalDbm} dBm{/if}</small>
                  </span>
                </div>
              </td>
              <td>
                {#if r.online}
                  <span class="bandchip {bandClass[r.band]}">{bandName[r.band]}</span>
                  <div class="hint mono" style="margin-top:3px">{r.ip}</div>
                {:else}
                  <span class="hint">{r.ip || '—'}</span>
                {/if}
              </td>
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
              <td on:click|stopPropagation>
                {#if r.reservedIp}
                  <div class="fixip">
                    <input class="ipin" type="text" bind:value={r.draftIp} spellcheck="false" disabled={$session.readOnly} />
                    {#if !$session.readOnly}
                      <button class="btn sm" on:click={() => doReserve(r)} disabled={busy === r.mac}>Save</button>
                      <button class="btn icon-only ghost" title="Remove fixed IP" on:click={() => doUnreserve(r)} disabled={busy === r.mac}>✕</button>
                    {/if}
                  </div>
                {:else}
                  <button class="btn sm" on:click={() => doReserve(r)} disabled={$session.readOnly || busy === r.mac || !r.ip}>
                    {r.ip ? `Reserve ${r.ip}` : 'No address yet'}
                  </button>
                {/if}
              </td>
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
              <td style="text-align:center" on:click|stopPropagation>
                <label class="toggle">
                  <input type="checkbox" checked={r.blocked} on:change={() => toggleBlock(r)} disabled={$session.readOnly || busy === r.mac} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </td>
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
              <td style="text-align:right;white-space:nowrap" on:click|stopPropagation>
                {#if r.ifname && !$session.readOnly}
                  <button class="btn sm" on:click={() => doKick(r)} disabled={busy === r.mac} title="Disconnect from Wi-Fi">Kick</button>
                {/if}
                <button class="btn sm" on:click={() => doWake(r)} disabled={$session.readOnly || busy === r.mac} title="Wake-on-LAN">
                  <Icon name="i-power" size={14} /> Wake
                </button>
              </td>
            </tr>
          {/each}
          {#if !rows.length}
            <tr><td colspan="5" style="color:var(--muted);padding:22px">No devices seen yet.</td></tr>
          {:else if !filtered.length}
            <tr><td colspan="5" style="color:var(--muted);padding:22px">No devices match this filter.</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>

  <details class="adv" style="max-width:900px"><summary>Advanced details</summary><div class="advb">
    <b>Discovery</b> merges <span class="mono">luci-rpc.getHostHints</span>, <span class="mono">getDHCPLeases</span>, <span class="mono">/proc/net/arp</span>, and <span class="mono">hostapd.*</span>.
    <b>Fixed IP</b> writes a <span class="mono">config host</span> entry in <span class="mono">/etc/config/dhcp</span>.
    <b>Block internet</b> writes a <span class="mono">config rule</span> in <span class="mono">/etc/config/firewall</span> (<span class="mono">src lan → dest wan</span>, <span class="mono">src_mac</span>, <span class="mono">REJECT</span>).
    <b>Kick</b> calls <span class="mono">hostapd.&lt;ifname&gt; del_client</span>.
    <b>Wake</b> runs <span class="mono">etherwake</span>.
  </div></details>
  <LuciMap maxWidth="900px" rows={[
    { what: 'Rename device or reserve / remove Fixed IP lease', luci: 'Network → DHCP and DNS → Static Leases', config: '/etc/config/dhcp' },
    { what: 'Block or unblock device internet access', luci: 'Network → Firewall → Traffic Rules', config: '/etc/config/firewall' },
    { what: 'Connected clients & signal stats', luci: 'Status → Overview (Associated Stations / Active DHCP Leases)' }
  ]} />
{/if}

<Modal
  open={showAdd}
  title="Add static device"
  confirmLabel="Save fixed IP"
  busy={busy === 'manual'}
  onCancel={() => (showAdd = false)}
  onConfirm={saveManual}
>
  <div style="display:grid;gap:10px;margin-bottom:12px">
    <div>
      <label class="hint" for="ad-name" style="display:block;margin-bottom:4px">Name</label>
      <input id="ad-name" type="text" bind:value={addName} placeholder="e.g. Home NAS" style="width:100%" />
    </div>
    <div>
      <label class="hint" for="ad-mac" style="display:block;margin-bottom:4px">MAC address</label>
      <input id="ad-mac" type="text" class="mono" bind:value={addMac} placeholder="AA:BB:CC:DD:EE:FF" style="width:100%" />
    </div>
    <div>
      <label class="hint" for="ad-ip" style="display:block;margin-bottom:4px">IPv4 address</label>
      <input id="ad-ip" type="text" class="mono" bind:value={addIp} placeholder="192.168.1.50" style="width:100%" />
    </div>
  </div>
</Modal>

<style>
  .devtable td { vertical-align: middle; }
  .devtable tr.offline .cname b { color: var(--muted); }
  .fixip { display: flex; gap: 6px; align-items: center; }
  .ipin { min-width: 124px; width: 124px; padding: 6px 8px; font-family: var(--font-body); font-variant-numeric: tabular-nums; font-size: 13px; }
  .renamebtn { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 2px 5px; opacity: .75; vertical-align: middle; border-radius: 6px; }
  .renamebtn:hover { opacity: 1; color: var(--hover-ink); background: var(--hover-bg); }
  .renamebox { display: inline-flex; gap: 6px; align-items: center; }
  .nameden { min-width: 140px; padding: 5px 8px; font-size: 14px; }
  .conn-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 11px 20px; border-bottom: 1px solid var(--line-soft); background: color-mix(in srgb, var(--panel-2) 45%, var(--panel)); }
  .conn-lbl { font-size: 11.5px; font-weight: 700; letter-spacing: .8px; text-transform: uppercase; color: var(--muted); }
  .conn-pills { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .conn-pill { display: inline-flex; align-items: center; gap: 7px; height: 30px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--panel); color: var(--ink-dim); font-size: 13px; font-weight: 600; cursor: pointer; transition: .14s; }
  .conn-pill:hover:not(.active) { background: var(--hover-bg); border-color: var(--accent); color: var(--hover-ink); }
  .conn-pill.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-deep); box-shadow: inset 0 0 0 1px var(--accent); }
  :global(:root[data-theme="dark"]) .conn-pill.active { color: #7aa3f2; }
  .conn-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .cdot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; }
  .ccnt { font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .conn-pill.active .ccnt { color: inherit; opacity: .85; }
</style>
