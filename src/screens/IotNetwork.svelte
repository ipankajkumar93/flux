<script lang="ts">
  import { DEFAULT_NETMASK } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import QrCode from '../components/QrCode.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    addOptional5gIot,
    createIot,
    loadIot,
    renumberIotSubnet,
    saveIotPolicy,
    saveIotWifi,
    setAllIotEnabled,
    type IotNet,
    type IotPolicy
  } from '../lib/iot';
  import { bandActivitySummary, bandEncOptions, keyProblem, pwStrength } from '../lib/wireless';
  import { isIpv4, isSsidValid, maskToPrefix, formatSubnetRange, formatDhcpPoolRange } from '../lib/validate';
  import { wifiQrPayload } from '../lib/qr';
  import { startRollbackConfirm } from '../lib/confirm';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import { removeIsolatedWifiNetwork } from '../lib/wifiNetTx';

  let nets: IotNet[] = [];
  let origNets: IotNet[] = [];
  let policy: IotPolicy = {
    zoneId: 'iot',
    zoneName: 'iot',
    subnetIp: '',
    netmask: DEFAULT_NETMASK,
    dhcpStart: '100',
    dhcpLimit: '150',
    dhcpDisabled: false,
    subnetClash: '',
    suggestedFreeIp: '',
    allowWan: true,
    allowLanToIot: true
  };
  let origPolicy: IotPolicy = { ...policy };
  let hasMissing5gRadio = false;
  let missing5gDeviceId = '';

  let setupAllowLan = true;
  let setupAllowWan = true;
  let setupSubnetIp = '';

  let loading = true;
  let error = '';
  let busy = false;
  let removeOpen = false;
  let removeAll = false;

  async function removeIot() {
    busy = true;
    try {
      const r = await removeIsolatedWifiNetwork('IoT Wi-Fi', 'iot', { alsoNetwork: removeAll });
      removeOpen = false;
      startRollbackConfirm(removeAll ? 'Removed IoT network' : `Removed ${r.ssidsRemoved} IoT Wi-Fi name${r.ssidsRemoved === 1 ? '' : 's'}`, { onKeep: load, onRevert: load });
    } catch (e: any) {
      toast(e?.message || 'Could not remove the IoT network', 'error');
    } finally {
      busy = false;
    }
  }
  let qrNet: IotNet | null = null;

  async function load() {
    loading = true;
    try {
      const snap = await loadIot();
      nets = snap.nets;
      origNets = snap.nets.map((n) => ({ ...n }));
      policy = { ...snap.policy };
      origPolicy = { ...snap.policy };
      if (!snap.nets.length && !setupSubnetIp) setupSubnetIp = snap.policy.subnetIp;
      hasMissing5gRadio = snap.hasMissing5gRadio;
      missing5gDeviceId = snap.missing5gDeviceId;
      error = '';
    } catch {
      error = 'Could not read the IoT Wi-Fi configuration.';
    } finally {
      loading = false;
    }
  }
  onMount(load);

  function dirty(i: number) {
    return origNets[i] && JSON.stringify(nets[i]) !== JSON.stringify(origNets[i]);
  }
  // Indices i come from the {#each nets} rows or the bounded loops below, so nets[i] exists (origNets[i] is checked via !o).
  function keyDirty(i: number): boolean {
    const o = origNets[i];
    return !o || nets[i]!.key !== o.key || o.encryption === 'none' || o.encryption === 'owe';
  }
  $: policyDirty = Boolean(nets.length) && (policy.allowWan !== origPolicy.allowWan || policy.allowLanToIot !== origPolicy.allowLanToIot);

  async function applyWifi(i: number): Promise<boolean> {
    if (!isSsidValid(nets[i]!.ssid)) {
      toast('IoT Wi-Fi name must be 1–32 bytes', 'error');
      return false;
    }
    const bad = keyProblem(nets[i]!.encryption, nets[i]!.key, nets[i]!.band, keyDirty(i));
    if (bad) {
      toast(bad, 'error');
      return false;
    }
    busy = true;
    try {
      await saveIotWifi(nets[i]!);
      const snap = { ...nets[i]! };
      origNets[i] = snap;
      origNets = origNets;
      startRollbackConfirm('IoT Wi-Fi ' + nets[i]!.bandLabel, {
        onKeep: load,
        onRevert: load
      });
      return true;
    } catch (e: any) {
      toast(e?.message || 'Could not apply IoT Wi-Fi changes', 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  async function applyPolicy(): Promise<boolean> {
    if (busy) return false;
    busy = true;
    try {
      await saveIotPolicy(policy);
      origPolicy = { ...policy };
      startRollbackConfirm('IoT firewall restrictions', {
        onKeep: load,
        onRevert: load
      });
      return true;
    } catch (e: any) {
      toast(e?.message || 'Could not update IoT restrictions', 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  onDestroy(
    registerUnsavedGuard({
      label: 'IoT Wi-Fi settings',
      isDirty: () => !$session.readOnly && (nets.some((_, i) => Boolean(dirty(i))) || policyDirty),
      save: async () => {
        for (let i = 0; i < nets.length; i++) {
          if (dirty(i) && !(await applyWifi(i))) return false;
        }
        if (policyDirty && !(await applyPolicy())) return false;
        return true;
      },
      discard: () => {
        nets = origNets.map((o) => ({ ...o }));
        policy = { ...origPolicy };
      }
    })
  );

  async function toggleMaster(enabled: boolean) {
    if (!nets.length || busy) return;
    busy = true;
    try {
      await setAllIotEnabled(nets, enabled);
      startRollbackConfirm(enabled ? 'Enabled IoT Wi-Fi (2.4 GHz)' : 'Disabled IoT Wi-Fi', {
        onKeep: load,
        onRevert: load
      });
    } catch (e: any) {
      toast(e?.message || 'Could not toggle IoT Wi-Fi', 'error');
      await load();
    } finally {
      busy = false;
    }
  }

  async function setup() {
    const customIp = setupSubnetIp.trim();
    if (customIp && !isIpv4(customIp)) {
      toast('Enter a valid IPv4 gateway address (e.g. 10.10.20.1)', 'error');
      return;
    }
    busy = true;
    try {
      await createIot({
        enable5g: false,
        ...(customIp ? { subnetIp: customIp } : {}),
        allowLanToIot: setupAllowLan,
        allowWan: setupAllowWan
      });
      startRollbackConfirm('IoT Wi-Fi setup', { onKeep: load, onRevert: load });
    } catch (e: any) {
      toast(e?.message || 'Could not create the IoT Wi-Fi network', 'error');
    } finally {
      busy = false;
    }
  }

  async function enableMissing5g() {
    if (!nets.length || !missing5gDeviceId || busy) return; // nets[0] exists: length checked
    busy = true;
    try {
      await addOptional5gIot(nets[0]!, missing5gDeviceId);
      startRollbackConfirm('Add optional 5 GHz IoT Wi-Fi', { onKeep: load, onRevert: load });
    } catch (e: any) {
      toast(e?.message || 'Could not add optional 5 GHz IoT Wi-Fi', 'error');
    } finally {
      busy = false;
    }
  }

  async function fixSubnetClash() {
    if (!policy.suggestedFreeIp || busy) return;
    busy = true;
    try {
      const nextIp = await renumberIotSubnet(policy.suggestedFreeIp);
      startRollbackConfirm(`Move IoT Wi-Fi to ${nextIp}/24`, { onKeep: load, onRevert: load });
    } catch (e: any) {
      toast(e?.message || 'Could not renumber IoT subnet', 'error');
    } finally {
      busy = false;
    }
  }

</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Dedicated 2.4 GHz network for smart plugs, cameras, and sensors — isolated from your router admin and personal devices.</p>
  </div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:140px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else if !nets.length}
  <div class="panel" style="max-width:720px"><div class="panel-b" style="padding:28px 24px">
    <p style="margin:0 0 6px;font-weight:700;font-size:15px">No IoT Wi-Fi network yet</p>
    <p class="hint" style="margin:0 0 18px">
      Creates a 2.4 GHz WPA2 network for maximum smart-home compatibility (5 GHz stays off unless you enable it). Router admin access, UPnP, and IoT → Main LAN connections are blocked automatically.
    </p>
    <div style="display:grid;gap:10px;margin-bottom:18px;padding:12px 14px;border:1px solid var(--line);border-radius:10px">
      <label class="followlbl">
        <input type="checkbox" bind:checked={setupAllowLan} disabled={busy || $session.readOnly} />
        <span>Allow Main LAN → IoT (one-way)</span>
        <Help text="Phones and home hubs on Main Wi-Fi can talk to IoT devices, while IoT devices still cannot initiate connections back to Main LAN." />
      </label>
      <label class="followlbl">
        <input type="checkbox" bind:checked={setupAllowWan} disabled={busy || $session.readOnly} />
        <span>Allow Internet access (uncheck for Local-Only cameras/sensors)</span>
        <Help text="Most cloud smart plugs need internet. Uncheck if your IoT devices should only work locally without cloud access." />
      </label>
    </div>
    <details class="adv" style="margin-bottom:16px">
      <summary>Custom IoT subnet (optional · auto: {policy.subnetIp}/24)</summary>
      <div class="advb">
        <div class="form-row" style="border:0;padding:4px 0">
          <div class="lbl">IoT router address (/24)
            <small>Automatically chosen so it never overlaps your main LAN, WAN, VPN, or Guest subnets.</small>
          </div>
          <div class="ctl"><input type="text" class="mono" bind:value={setupSubnetIp} placeholder={policy.subnetIp} disabled={busy || $session.readOnly} /></div>
        </div>
      </div>
    </details>
    <button class="btn primary" on:click={setup} disabled={busy || $session.readOnly || (Boolean(setupSubnetIp.trim()) && !isIpv4(setupSubnetIp))}>{busy ? 'Creating…' : 'Create IoT Wi-Fi'}</button>
  </div></div>
{:else}
  {@const enabledCount = nets.filter((n) => !n.disabled).length}
  {#if policy.subnetClash}
    <div class="caution" style="max-width:720px;margin-bottom:16px;justify-content:space-between;flex-wrap:wrap;gap:12px">
      <span><b>Subnet conflict:</b> IoT Wi-Fi (<span class="mono">{policy.subnetIp}/24</span>) overlaps <span class="mono">{policy.subnetClash}</span>.</span>
      {#if !$session.readOnly && policy.suggestedFreeIp}
        <button class="btn sm primary" type="button" disabled={busy} on:click={fixSubnetClash}>Move to {policy.suggestedFreeIp}/24</button>
      {/if}
    </div>
  {/if}
  <div class="panel" style="margin-bottom:18px;max-width:720px">
    <div class="panel-b master-toggle-card">
      <div class="master-toggle-info">
        <span class="hcard-ic tone-warn" style="width:34px;height:34px;border-radius:10px" aria-hidden="true"><Icon name="i-cpu" size={18} /></span>
        <div>
          <h2 style="margin:0;font-size:15.5px;font-weight:700">IoT Wi-Fi <Help text="Turns 2.4 GHz IoT Wi-Fi on or turns all IoT bands off. Optional 5 GHz keeps its own switch below." /></h2>
          <div class="hint" style="margin-top:2px">{bandActivitySummary(origNets.length ? origNets : nets, 'IoT Wi-Fi', ['5'])}</div>
        </div>
      </div>
      <div class="master-toggle-ctl">
        <span class="statechip {enabledCount > 0 ? 'st-ok' : 'st-sched'}">{enabledCount > 0 ? 'Active' : 'Off'}</span>
        <label class="toggle" aria-label="Enable IoT Wi-Fi">
          <input type="checkbox" checked={enabledCount > 0} disabled={busy || $session.readOnly} on:change={(e) => { void toggleMaster(e.currentTarget.checked); }} />
          <span class="track"></span><span class="knob"></span>
        </label>
        {#if !$session.readOnly}
          <button class="btn sm danger" type="button" disabled={busy} on:click={() => { removeAll = false; removeOpen = true; }}>Delete SSID</button>
        {/if}
      </div>
    </div>
  </div>

  <div class="cardgrid">
    {#each nets as n, i}
      {@const st = pwStrength(n.key)}
      <div class="gcard" class:off={n.disabled}>
        <div class="gc-top">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <b>{n.ssid || 'IoT'} · {n.bandLabel}</b>
            {#if n.band === '5'}
              <span class="statechip {n.disabled ? 'st-paused' : 'st-ok'}">{n.disabled ? 'Optional (off)' : 'Optional (on)'}</span>
            {/if}
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <button class="btn icon-only" type="button" on:click={() => (qrNet = n)} title="Share QR Code"><Icon name="i-qr" size={14} /></button>
            <label class="toggle"><input type="checkbox" checked={!n.disabled} disabled={$session.readOnly} on:change={(e) => { nets[i]!.disabled = !e.currentTarget.checked; nets = nets; }} /><span class="track"></span><span class="knob"></span></label>
          </div>
        </div>
        {#if n.band === '5'}
          <div class="hint" style="margin:2px 0 8px">Keep disabled unless you have 5 GHz smart cameras or hubs — most IoT chips only join 2.4 GHz.</div>
        {/if}
        <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
          <div class="lbl">Network name (SSID)<Help text="Wi-Fi name broadcast for smart devices. Visible SSID + WPA2-PSK gives the best IoT compatibility." /></div>
          <input type="text" bind:value={nets[i]!.ssid} disabled={$session.readOnly} />
        </div>
        <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
          <div class="lbl">Security <Help text="WPA2-PSK works with almost all smart plugs, bulbs, and legacy IoT chips." /></div>
          <select bind:value={nets[i]!.encryption} disabled={$session.readOnly}>
            {#each bandEncOptions(n.band, n.encryption) as o}<option value={o.v}>{o.label}</option>{/each}
          </select>
        </div>
        {#if n.encryption !== 'none' && n.encryption !== 'owe'}
          <div class="form-row" style="grid-template-columns:1fr;padding:6px 0;border:0;gap:6px">
            <div class="lbl">Password <span class="strength" style="color:{st.color};margin-left:6px">{st.label}</span></div>
            <PasswordInput bind:value={nets[i]!.key} policy={true} style="width:100%" disabled={$session.readOnly ?? false} oninput={() => { nets = nets; }} />
          </div>
        {/if}
        <div class="gc-meta">
          <label class="followlbl"><input type="checkbox" bind:checked={nets[i]!.isolate} disabled={$session.readOnly} /> Client isolation (block IoT ↔ IoT)</label>
          <Help text="Keeps IoT devices from talking directly to one another over Wi-Fi. Uncheck only if a local hub needs direct Wi-Fi access to devices on this same SSID." />
        </div>
        {#if !$session.readOnly}
          <div style="display:flex;justify-content:flex-end">
            <button class="btn primary" on:click={() => applyWifi(i)} disabled={!dirty(i) || busy || !isSsidValid(n.ssid) || Boolean(keyProblem(n.encryption, n.key, n.band, keyDirty(i)))}>Apply</button>
          </div>
        {/if}
      </div>
    {/each}
  </div>

  {#if hasMissing5gRadio && !$session.readOnly}
    <div style="max-width:720px;margin-top:12px">
      <button class="btn sm" type="button" disabled={busy} on:click={enableMissing5g}>+ Add optional 5 GHz IoT radio</button>
    </div>
  {/if}

  <div class="panel" style="max-width:720px;margin-top:18px">
    <div class="panel-h">
      <h2>IoT Firewall &amp; Isolation</h2>
      <span class="sub mono">{policy.subnetIp}/24</span>
    </div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">
          Allow Main LAN → IoT (one-way)
          <Help text="Lets your phones and computers on Main Wi-Fi connect to IoT devices, while IoT devices still cannot initiate connections back to Main LAN or Guest Wi-Fi." />
          <small>Your main devices can talk to IoT gadgets, not vice versa</small>
        </div>
        <div class="ctl">
          <label class="toggle">
            <input type="checkbox" bind:checked={policy.allowLanToIot} disabled={busy || $session.readOnly} />
            <span class="track"></span><span class="knob"></span>
          </label>
        </div>
      </div>

      <div class="form-row">
        <div class="lbl">
          Internet access
          <Help text="Turn off for Local-Only mode (e.g. IP cameras or Tasmota/ESPHome sensors) so IoT gadgets cannot connect to the internet." />
          <small>{policy.allowWan ? 'Cloud smart devices can reach the internet' : 'Local-only: internet blocked for IoT devices'}</small>
        </div>
        <div class="ctl">
          <label class="toggle">
            <input type="checkbox" bind:checked={policy.allowWan} disabled={busy || $session.readOnly} />
            <span class="track"></span><span class="knob"></span>
          </label>
        </div>
      </div>

      <div class="form-row" style="border-bottom:0">
        <div class="lbl">
          Always blocked from IoT
          <small>Router admin (Flux, LuCI, SSH), IoT → Main/Guest LAN initiation, and UPnP port forwarding</small>
        </div>
        <div class="ctl"><span class="statechip st-ok">Protected</span></div>
      </div>

      {#if !$session.readOnly}
        <div style="display:flex;justify-content:flex-end;margin-top:10px">
          <button class="btn primary" type="button" on:click={applyPolicy} disabled={!policyDirty || busy}>Apply restrictions</button>
        </div>
      {/if}
    </div>
  </div>

  <div class="panel" style="max-width:720px;margin-top:18px">
    <div class="panel-h">
      <h2>IP &amp; DHCP range</h2>
      <Help text="Router address, IPv4 subnet, and DHCP pool assigned to devices connecting to IoT Wi-Fi." />
      <span class="sub mono">{policy.zoneName || 'iot'}</span>
    </div>
    <div class="panel-b">
      <div class="ro-box" style="width:100%">
        <div class="ro-row">
          <span class="ro-tag">Router address</span>
          <span class="ro-val mono">{policy.subnetIp ? `${policy.subnetIp}/${maskToPrefix(policy.netmask)}` : '—'}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">Subnet</span>
          <span class="ro-val mono">{formatSubnetRange(policy.subnetIp, policy.netmask) || '—'}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">DHCP pool</span>
          {#if policy.dhcpDisabled}
            <span class="ro-sub">Disabled</span>
          {:else}
            <span class="ro-val mono">{formatDhcpPoolRange(policy.subnetIp, policy.netmask, policy.dhcpStart, policy.dhcpLimit) || '—'}</span>
          {/if}
        </div>
      </div>
    </div>
  </div>

  <details class="adv" style="max-width:720px;margin-top:18px">
    <summary>Advanced details</summary>
    <div class="advb">
      IoT SSIDs attach to bridge <span class="mono">br-iot</span> on <span class="mono">{policy.subnetIp}/24</span> with <span class="mono">802.11r</span> and PMF (<span class="mono">ieee80211w</span>) off for legacy smart-home compatibility. Firewall zone <span class="mono">{policy.zoneName}</span> sets <span class="mono">input=REJECT</span> (DHCP/DNS only) and <span class="mono">forward=REJECT</span>, optionally allowing <span class="mono">{policy.zoneName} → wan</span> and one-way <span class="mono">lan → {policy.zoneName}</span>.
    </div>
  </details>

  <LuciMap maxWidth="720px" rows={[
    { what: 'Toggle 2.4 GHz / optional 5 GHz IoT SSIDs, security & client isolation', luci: 'Network → Wireless → [Radio] → [IoT SSID] → Edit', config: '/etc/config/wireless' },
    { what: `IoT bridge (br-iot), subnet (${policy.subnetIp}/24) & DHCP pool`, luci: 'Network → Interfaces → iot / Devices → br-iot', config: '/etc/config/network · /etc/config/dhcp' },
    { what: 'IoT isolation, one-way LAN → IoT, and internet/local-only policy', luci: 'Network → Firewall → General Settings (Zones: iot) & Traffic Rules', config: '/etc/config/firewall' }
  ]} />
{/if}

<Modal open={!!qrNet} title="IoT Wi-Fi QR Code" confirmLabel="Done" onConfirm={() => { qrNet = null; }} onCancel={() => { qrNet = null; }}>
  {#if qrNet}
    <div style="display:grid;justify-items:center;gap:12px;padding:6px 0 10px">
      <QrCode value={wifiQrPayload(qrNet.ssid, qrNet.key, qrNet.encryption)} label={`IoT Wi-Fi QR code for ${qrNet.ssid}`} />
      <div class="mono" style="font-size:13px;font-weight:700">{qrNet.ssid}</div>
      <div class="hint">Scan to connect a phone or setup app to your {qrNet.bandLabel} IoT Wi-Fi.</div>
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
  title="Delete IoT Wi-Fi?"
  confirmLabel={removeAll ? 'Delete IoT network' : 'Delete SSID'}
  danger={true}
  {busy}
  onConfirm={removeIot}
  onCancel={() => { removeOpen = false; }}
>
  <p style="margin:0 0 10px">Smart devices on the IoT Wi-Fi are disconnected and the IoT Wi-Fi names stop broadcasting.</p>
  <label style="display:flex;gap:8px;align-items:flex-start;font-size:13px">
    <input type="checkbox" bind:checked={removeAll} style="margin-top:2px" />
    <span>Also delete the IoT IP range, DHCP and firewall rules ({policy.subnetIp || 'iot'}/{maskToPrefix(policy.netmask)}). Leave this off to keep them for later.</span>
  </label>
</Modal>
