<script lang="ts">
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import TagInput from '../components/TagInput.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    loadApState, applyWiredAp, applyWirelessWds, applyWirelessRepeater, applyRouterMode,
    finalizeApServices, defaultRouterRestoreIp, type ApState
  } from '../lib/apMode';
  import { scan, type ScanResult } from '../lib/repeater';
  import { ENC_OPTIONS, keyProblem } from '../lib/wireless';
  import { isIpv4, isIpv6, isNetmask } from '../lib/validate';
  import { startRollbackConfirm } from '../lib/confirm';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';

  let st = $state<ApState | null>(null);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let disableApConfirm = $state(false);

  // Selected card ('router' | 'wired' | 'wireless')
  let card = $state<'router' | 'wired' | 'wireless'>('wired');
  let wirelessType = $state<'wds' | 'repeater'>('wds');

  // Wired AP & WDS LAN settings
  let lanProto = $state<'static' | 'dhcp'>('static');
  let lanIp = $state('192.168.1.2');
  let lanNetmask = $state('255.255.255.0');
  let lanGateway = $state('192.168.1.1');
  let lanDns = $state('192.168.1.1');
  let includeWanPort = $state(true);
  let disableServices = $state(true);

  // Optional Wi-Fi sync for AP mode
  let syncWifi = $state(false);
  let wifiSsid = $state('');
  let wifiEnc = $state('sae-mixed');
  let wifiKey = $state('');
  let fastRoaming = $state(true);

  // Wireless scan state
  let results = $state<ScanResult[]>([]);
  let scanning = $state(false);
  let scanErr = $state('');
  let chosen = $state<ScanResult | null>(null);
  let uplinkKey = $state('');

  // Restore router mode LAN IP
  let restoreIp = $state('192.168.1.1');
  let restoreMask = $state('255.255.255.0');
  let wiredOrig = $state('');

  function wiredSnapshot(): string {
    return JSON.stringify({
      lanProto, lanIp, lanNetmask, lanGateway, lanDns,
      includeWanPort, disableServices, syncWifi, wifiSsid, wifiEnc, wifiKey, fastRoaming
    });
  }
  const wiredDirty = $derived(wiredOrig !== '' && wiredSnapshot() !== wiredOrig);

  async function load() {
    loading = true;
    error = '';
    try {
      const s = await loadApState();
      st = s;
      card = s.currentMode === 'router' ? 'router' : s.currentMode === 'wired_ap' ? 'wired' : 'wireless';
      wirelessType = s.currentMode === 'wireless_repeater' ? 'repeater' : 'wds';
      lanProto = s.lanProto;
      lanIp = s.currentMode === 'router' ? suggestApIp(s.lanIp) : s.lanIp;
      lanNetmask = s.lanNetmask;
      lanGateway = s.lanGateway || (s.currentMode === 'router' ? s.lanIp : '192.168.1.1');
      lanDns = s.lanDns || lanGateway;
      includeWanPort = s.canBridgeWanPort ? (s.currentMode === 'router' ? true : s.wanInLanBridge) : false;
      disableServices = !s.firewallEnabled || !s.odhcpdEnabled || s.currentMode === 'router';

      const firstAp = s.radios.flatMap((r) => r.ssids).find((x) => x.ssid) ?? s.radios[0]?.ssids[0];
      syncWifi = s.currentMode === 'wired_ap' && s.radios.some((r) => r.ssids.some((x) => x.roaming));
      fastRoaming = s.radios.some((r) => r.ssids.some((x) => x.roaming)) || s.currentMode !== 'wired_ap';
      if (firstAp) {
        wifiSsid = firstAp.ssid;
        wifiEnc = firstAp.encryption;
        wifiKey = firstAp.key;
      }
      restoreIp = defaultRouterRestoreIp(s);
      restoreMask = s.lanNetmask;
      wiredOrig = wiredSnapshot();
    } catch (e: any) {
      error = e?.message || 'Could not inspect router operation mode.';
    } finally {
      loading = false;
    }
  }

  onMount(() => { void load(); });

  function suggestApIp(routerIp: string): string {
    const p = routerIp.split('.');
    if (p.length === 4) {
      p[3] = p[3] === '2' ? '3' : '2';
      return p.join('.');
    }
    return '192.168.1.2';
  }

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

  function bars(n: number) { return [1, 2, 3, 4].map((i) => i <= n); }

  function validateStaticLan(): string {
    if (lanProto !== 'static') return '';
    if (!isIpv4(lanIp)) return 'Enter a valid IPv4 address for this Access Point (e.g. 192.168.1.2).';
    if (!isNetmask(lanNetmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0).';
    if (lanGateway.trim() && !isIpv4(lanGateway)) return 'Main router gateway must be a valid IPv4 address.';
    const badDns = lanDns.trim().split(/[\s,;]+/).filter(Boolean).find((d) => !isIpv4(d) && !isIpv6(d));
    if (badDns) return `"${badDns}" is not a valid DNS IP.`;
    return '';
  }

  async function submitWired() {
    if (!st) return;
    const bad = validateStaticLan();
    if (bad) { toast(bad, 'error'); return; }
    if (syncWifi) {
      const kbad = keyProblem(wifiEnc, wifiKey);
      if (kbad) { toast(kbad, 'error'); return; }
    }
    busy = true;
    try {
      await applyWiredAp({
        state: st,
        lanProto,
        lanIp,
        lanNetmask,
        lanGateway,
        lanDns,
        includeWanPort,
        disableServices,
        syncWifi,
        wifiSsid,
        wifiEncryption: wifiEnc,
        wifiKey,
        fastRoaming
      });
      const newIp = lanProto === 'static' && lanIp.trim() !== st.lanIp ? lanIp.trim() : undefined;
      const wantDisableSvc = disableServices;
      startRollbackConfirm('Wired Access Point mode', {
        timeout: 90,
        newIp,
        confirmQuery: wantDisableSvc ? { ap_svc: 'off' } : undefined,
        onKeep: () => {
          void finalizeApServices(wantDisableSvc).then(() => load());
        },
        onRevert: () => void load()
      });
    } catch (e: any) {
      toast(e?.message || 'Could not apply Wired Access Point mode.', 'error');
    } finally {
      busy = false;
    }
  }

  async function submitWireless() {
    if (!st || !chosen) { toast('Scan and pick a main Wi-Fi network first.', 'error'); return; }
    busy = true;
    try {
      if (wirelessType === 'wds') {
        const bad = validateStaticLan();
        if (bad) { toast(bad, 'error'); busy = false; return; }
        await applyWirelessWds({
          state: st,
          uplink: chosen,
          uplinkKey,
          lanProto,
          lanIp,
          lanNetmask,
          lanGateway,
          lanDns,
          disableServices
        });
        const newIp = lanProto === 'static' && lanIp.trim() !== st.lanIp ? lanIp.trim() : undefined;
        const wantDisableSvc = disableServices;
        startRollbackConfirm(`Wireless WDS Bridge to ${chosen.ssid}`, {
          timeout: 90,
          newIp,
          confirmQuery: wantDisableSvc ? { ap_svc: 'off' } : undefined,
          onKeep: () => {
            void finalizeApServices(wantDisableSvc).then(() => load());
          },
          onRevert: () => void load()
        });
      } else {
        await applyWirelessRepeater(chosen, uplinkKey);
        startRollbackConfirm(`Wireless Repeater to ${chosen.ssid}`, { timeout: 60, onKeep: () => void load(), onRevert: () => void load() });
      }
    } catch (e: any) {
      toast(e?.message || 'Could not apply Wireless AP / Repeater mode.', 'error');
    } finally {
      busy = false;
    }
  }

  async function submitRouter() {
    if (!st) return;
    if (!isIpv4(restoreIp) || !isNetmask(restoreMask)) {
      toast('Enter a valid Router IP and Subnet mask.', 'error');
      return;
    }
    busy = true;
    try {
      await applyRouterMode(st, restoreIp, restoreMask);
      const newIp = restoreIp.trim() !== st.lanIp ? restoreIp.trim() : undefined;
      startRollbackConfirm('Main Router mode', { timeout: 90, newIp, onKeep: () => void load(), onRevert: () => void load() });
    } catch (e: any) {
      toast(e?.message || 'Could not restore Main Router mode.', 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Wi-Fi &amp; Mesh</div>
    <h1>Access Point &amp; Operation Mode</h1>
    <p>Run this router as your primary router, a wired Ethernet Access Point ("Dumb AP"), or a wireless bridge/extender.</p>
  </div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:80px"></div><div class="skel" style="height:180px"></div></div></div>
{:else if error || !st}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-ink);margin:0 0 14px">{error}</p><button class="btn primary" onclick={() => void load()}>Retry</button></div></div>
{:else}
  {#if st.currentMode === 'wireless_repeater' && !st.lanDhcpOff}
    <div class="caution" style="max-width:760px;margin:0 auto 16px">
      <Icon name="i-wifi" size={18} />
      <div>
        This router is currently using <b>Wi-Fi ({st.staUplink?.ssid || st.staUplink?.network || 'wwan'})</b> as its upstream internet connection while running DHCP and NAT on LAN (set up via <b>Extend Wi-Fi</b> / Repeater). If it is your primary router, keep it here — or click <b>Main Router</b> if you switch back to a wired Ethernet WAN cable.
      </div>
    </div>
  {/if}

  <div class="ap-modes">
    <button type="button" class="ap-mode" class:on={card === 'router'} onclick={() => card = 'router'}>
      <div class="ap-mode-top">
        <span class="hcard-ic tone-good" aria-hidden="true"><Icon name="i-wan" size={18} /></span>
        <strong>Main Router</strong>
        {#if st.currentMode === 'router'}<span class="ap-tag">Active</span>{/if}
      </div>
      <p>Handles your internet connection, gives IP addresses (DHCP), and runs the firewall.</p>
    </button>

    <button type="button" class="ap-mode" class:on={card === 'wired'} onclick={() => card = 'wired'}>
      <div class="ap-mode-top">
        <span class="hcard-ic tone-cyan" aria-hidden="true"><Icon name="i-lan" size={18} /></span>
        <strong>Wired Access Point</strong>
        {#if st.currentMode === 'wired_ap'}<span class="ap-tag">Active</span>{/if}
      </div>
      <p>Connect by Ethernet cable to your main router. Extends Wi-Fi &amp; LAN ports on the same network.</p>
    </button>

    <button type="button" class="ap-mode" class:on={card === 'wireless'} onclick={() => card = 'wireless'}>
      <div class="ap-mode-top">
        <span class="hcard-ic tone-violet" aria-hidden="true"><Icon name="i-wifi" size={18} /></span>
        <strong>Wireless AP / Bridge</strong>
        {#if st.currentMode === 'wireless_wds' || st.currentMode === 'wireless_repeater'}<span class="ap-tag">Active</span>{/if}
      </div>
      <p>Connect wirelessly to your main router (same-network WDS bridge or universal routed repeater).</p>
    </button>
  </div>

  {#key card}
    <div class="page-enter">
  {#if card === 'wired'}
    <div class="panel" style="max-width:760px">
      <div class="panel-h"><h2>Wired Access Point Settings</h2><span class="sub">Dumb AP</span></div>
      <div class="panel-b">
        <div class="form-row">
          <div class="lbl">IP address on main network<Help text="Fixed IP is easiest so you always know which URL opens Flux. Automatic uses DHCP from your main router." /></div>
          <div class="ctl">
            <select bind:value={lanProto} disabled={$session.readOnly}>
              <option value="static">Fixed IP (Recommended)</option>
              <option value="dhcp">Automatic from main router (DHCP)</option>
            </select>
          </div>
        </div>

        {#if lanProto === 'static'}
          <div class="form-row"><div class="lbl">AP IP address</div><div class="ctl"><input type="text" class="mono" bind:value={lanIp} placeholder="192.168.1.2" disabled={$session.readOnly} /><span class="hint">Pick an unused IP on your main router’s subnet</span></div></div>
          <div class="form-row"><div class="lbl">Subnet mask</div><div class="ctl"><input type="text" class="mono" bind:value={lanNetmask} disabled={$session.readOnly} /></div></div>
          <div class="form-row"><div class="lbl">Main router gateway</div><div class="ctl"><input type="text" class="mono" bind:value={lanGateway} placeholder="192.168.1.1" disabled={$session.readOnly} /></div></div>
          <div class="form-row"><div class="lbl">DNS server(s)</div><div class="ctl"><TagInput bind:value={lanDns} sep=", " placeholder="192.168.1.1" validate={(v) => isIpv4(v) || isIpv6(v)} disabled={$session.readOnly} /></div></div>
        {/if}

        <div class="form-row">
          <div class="lbl">Include WAN port as <span style="white-space:nowrap">LAN/uplink<Help text="Adds the router's WAN Ethernet port into the main LAN bridge so you can plug the backhaul cable into ANY port." /></span></div>
          <div class="ctl">
            {#if st.canBridgeWanPort}
              <label class="toggle"><input type="checkbox" bind:checked={includeWanPort} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label>
              <span class="hint">Bridges port <code class="mono">{st.wanDevice}</code> into <code class="mono">{st.bridgeSection}</code></span>
            {:else}
              <span class="hint">Not applicable on this hardware — plug the cable from your main router into any <b>LAN</b> port.</span>
            {/if}
          </div>
        </div>

        <div class="form-row">
          <div class="lbl">Turn off DHCP &amp; firewall<Help text="Turns off DHCPv4, DHCPv6 (odhcpd), and firewall on this AP so your main router handles all IP addresses." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={disableServices} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div>
        </div>

        <div class="form-row" style="border:0">
          <div class="lbl">Match main Wi-Fi &amp; Fast <span style="white-space:nowrap">Roaming<Help text="Uses your main router's SSID/password with 802.11r enabled so devices switch smoothly between rooms." /></span></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={syncWifi} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div>
        </div>

        {#if syncWifi}
          <div class="ap-subbox">
            <div class="form-row"><div class="lbl">Shared Wi-Fi Name</div><div class="ctl"><input type="text" bind:value={wifiSsid} disabled={$session.readOnly} /></div></div>
            <div class="form-row"><div class="lbl">Security</div><div class="ctl"><select bind:value={wifiEnc} disabled={$session.readOnly}>{#each ENC_OPTIONS as o}<option value={o.v}>{o.label}</option>{/each}</select></div></div>
            {#if wifiEnc !== 'none' && wifiEnc !== 'owe'}
              <div class="form-row"><div class="lbl">Wi-Fi Password</div><div class="ctl"><PasswordInput bind:value={wifiKey} policy={true} style="width:min(300px,100%);min-width:0" disabled={$session.readOnly} /></div></div>
            {/if}
            <div class="form-row" style="border:0"><div class="lbl">Fast Roaming (802.11r)</div><div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={fastRoaming} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
          </div>
        {/if}

        <div class="ap-note">
          After applying, open Flux at <b>{lanProto === 'static' ? `http://${lanIp}/flux/` : 'the IP assigned by your main router'}</b> and plug the Ethernet cable from your main router into {includeWanPort && st.canBridgeWanPort ? 'any Ethernet port' : 'a LAN port'}.
        </div>

        {#if !$session.readOnly}
          <div class="form-actions">
            {#if st.currentMode === 'wired_ap'}
              <button type="button" class="btn danger" disabled={busy} onclick={() => (disableApConfirm = true)}>
                Disable
              </button>
              <button type="button" class="btn primary" disabled={busy || !wiredDirty || (syncWifi && Boolean(keyProblem(wifiEnc, wifiKey)))} onclick={() => void submitWired()}>
                {busy ? 'Updating…' : 'Update'}
              </button>
            {:else}
              <button type="button" class="btn primary" disabled={busy || (syncWifi && Boolean(keyProblem(wifiEnc, wifiKey)))} onclick={() => void submitWired()}>
                {busy ? 'Switching…' : 'Enable Wired Access Point Mode'}
              </button>
            {/if}
          </div>
        {/if}
      </div>
    </div>

  {:else if card === 'wireless'}
    <div class="panel" style="max-width:760px">
      <div class="panel-h">
        <h2>Wireless Backhaul Setup</h2>
        <span class="sub">{wirelessType === 'wds' ? 'WDS Bridge' : 'Repeater'}</span>
      </div>
      <div class="panel-b">
        <div class="form-row">
          <div class="lbl">1. Bridge mode</div>
          <div class="ctl" style="flex-direction:column;align-items:stretch;gap:8px">
            <label class="ap-radio">
              <input type="radio" name="wtype" value="wds" bind:group={wirelessType} />
              <div>
                <strong>Same-Network Bridge (WDS — Recommended for OpenWrt APs)</strong>
                <div class="hint">Bridges devices straight onto your main router’s LAN (same subnet, zero double-NAT). Both routers must support WDS.</div>
              </div>
            </label>
            <label class="ap-radio">
              <input type="radio" name="wtype" value="repeater" bind:group={wirelessType} />
              <div>
                <strong>Universal Routed Repeater (Works with any ISP router)</strong>
                <div class="hint">Connects as a Wi-Fi client behind NAT. Works with every router when WDS isn’t supported.</div>
              </div>
            </label>
          </div>
        </div>

        <div class="form-row" style="align-items:flex-start">
          <div class="lbl">2. Main Wi-Fi network<small>Scan and pick the router to extend</small></div>
          <div class="ctl" style="flex-direction:column;align-items:stretch;gap:10px;width:100%">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <button type="button" class="btn sm" disabled={scanning} onclick={() => void doScan()}>
                {scanning ? 'Scanning…' : results.length ? 'Rescan Wi-Fi' : 'Scan Wi-Fi'}
              </button>
              {#if chosen}
                <span class="hint">Selected: <b>{chosen.ssid}</b> ({chosen.bandLabel})</span>
              {/if}
            </div>

            {#if scanErr}<p class="hint" style="color:var(--crit-ink);margin:0">{scanErr}</p>{/if}

            {#if results.length}
              <div class="ap-scan devlist" style="margin:0">
                {#each results as n}
                  <button
                    type="button"
                    class="devrow2 devlist-row"
                    class:sel={chosen?.bssid === n.bssid && chosen?.ssid === n.ssid}
                    onclick={() => { chosen = n; uplinkKey = ''; }}
                  >
                    <span class="sig" style="color:var(--accent)">{#each bars(n.signal) as on, i}<i class:on style="height:{(i + 1) * 3 + 2}px"></i>{/each}</span>
                    <span class="dn" style="margin-left:8px"><b>{n.ssid}</b><small>{n.bandLabel} · {n.radio}</small></span>
                    {#if n.locked}<Icon name="i-vpn" size={15} />{:else}<span class="hint">open</span>{/if}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        </div>

        {#if chosen?.locked}
          <div class="form-row"><div class="lbl">Password for {chosen.ssid}</div><div class="ctl"><PasswordInput bind:value={uplinkKey} placeholder="Main Wi-Fi password" style="width:min(300px,100%);min-width:0" /></div></div>
        {/if}

        {#if wirelessType === 'wds'}
          <div class="form-row">
            <div class="lbl">AP IP address mode</div>
            <div class="ctl">
              <select bind:value={lanProto} disabled={$session.readOnly}>
                <option value="static">Fixed IP (Recommended)</option>
                <option value="dhcp">Automatic (DHCP)</option>
              </select>
            </div>
          </div>
          {#if lanProto === 'static'}
            <div class="form-row"><div class="lbl">AP IP address</div><div class="ctl"><input type="text" class="mono" bind:value={lanIp} placeholder="192.168.1.2" /></div></div>
            <div class="form-row"><div class="lbl">Gateway</div><div class="ctl"><input type="text" class="mono" bind:value={lanGateway} placeholder="192.168.1.1" /></div></div>
          {/if}
        {/if}

        {#if !$session.readOnly}
          <div class="form-actions">
            {#if st.currentMode === 'wireless_wds' || st.currentMode === 'wireless_repeater'}
              <button type="button" class="btn danger" disabled={busy} onclick={() => (disableApConfirm = true)}>
                Disable
              </button>
              <button type="button" class="btn primary" disabled={busy || !chosen} onclick={() => void submitWireless()}>
                {busy ? 'Updating…' : 'Update'}
              </button>
            {:else}
              <button type="button" class="btn primary" disabled={busy || !chosen} onclick={() => void submitWireless()}>
                {busy ? 'Connecting…' : wirelessType === 'wds' ? 'Enable Wireless WDS Bridge' : 'Connect as Repeater'}
              </button>
            {/if}
          </div>
        {/if}
      </div>
    </div>

  {:else}
    <div class="panel" style="max-width:760px">
      <div class="panel-h"><h2>Main Router Mode</h2><span class="sub">Gateway + Firewall</span></div>
      <div class="panel-b">
        <p style="margin-top:0;font-size:13.5px;color:var(--ink-dim)">
          Restores this device as a full router: turns on DHCP server on LAN, re-enables WAN / IPv6 / Firewall, removes any AP wireless uplink, and detaches any bridged WAN port back to WAN.
        </p>
        <div class="form-row">
          <div class="lbl">Router LAN IP</div>
          <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:4px">
            <input type="text" class="mono" bind:value={restoreIp} disabled={$session.readOnly} />
            {#if st.currentMode !== 'router' && st.lanGateway && restoreIp.trim() === st.lanGateway.trim()}
              <span class="hint" style="color:var(--warn-ink)">Matches your main router gateway ({st.lanGateway}) — only use this if disconnecting from the main network.</span>
            {/if}
          </div>
        </div>
        <div class="form-row" style="border:0"><div class="lbl">Subnet mask</div><div class="ctl"><input type="text" class="mono" bind:value={restoreMask} disabled={$session.readOnly} /></div></div>
        {#if !$session.readOnly}
          <div class="form-actions">
            <button type="button" class="btn primary" disabled={busy} onclick={() => void submitRouter()}>
              {busy ? 'Restoring…' : 'Switch to Main Router Mode'}
            </button>
          </div>
        {/if}
      </div>
    </div>
  {/if}
    </div>
  {/key}

  <LuciMap maxWidth="760px" rows={card === 'wired'
    ? [
        { what: 'LAN IP mode (DHCP / Static), gateway, DNS & WAN port bridged into br-lan', luci: 'Network → Interfaces → lan & Devices → br-lan → Configure', config: '/etc/config/network' },
        { what: 'LAN DHCP server disabled & firewall/odhcpd initscripts toggled for AP mode', luci: 'Network → Interfaces → lan → DHCP Server & System → Startup', config: '/etc/config/dhcp · /etc/init.d/*' }
      ]
    : card === 'wireless'
    ? [
        { what: wirelessType === 'wds' ? 'WDS uplink client (STA) & AP bridge interface' : 'Wireless repeater STA client & local AP SSIDs', luci: 'Network → Wireless → [Radio] → [Interface] → Edit', config: '/etc/config/wireless' },
        { what: 'Bridge/wwan interfaces & DHCP/relay settings', luci: 'Network → Interfaces → lan / wwan', config: '/etc/config/network · /etc/config/dhcp' }
      ]
    : [
        { what: 'Restore LAN static IP/DHCP, separate WAN/WAN6 ports & unbridge WAN from br-lan', luci: 'Network → Interfaces → lan / wan / wan6', config: '/etc/config/network · /etc/config/dhcp' },
        { what: 'Re-enable firewall & odhcpd services', luci: 'System → Startup & Network → Firewall', config: '/etc/init.d/*' }
      ]} />
{/if}

<Modal
  open={disableApConfirm}
  title="Disable Access Point mode?"
  confirmLabel="Disable & switch to Main Router"
  danger={true}
  {busy}
  onCancel={() => (disableApConfirm = false)}
  onConfirm={() => { disableApConfirm = false; void submitRouter(); }}
>
  <p style="margin:0 0 8px">
    This restores <b>Main Router mode</b> on <b class="mono">{restoreIp}</b>: turns on LAN DHCP, WAN/WAN6, and the firewall, and removes any wireless bridge uplink.
  </p>
  <p class="hint" style="margin:0">
    If this device stays plugged LAN-to-LAN into another router, its DHCP server can conflict with your main network unless unplugged or moved to another subnet.
  </p>
</Modal>

<style>
  .ap-modes {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
    gap: 12px;
    margin: 0 auto 18px;
    max-width: 760px;
  }
  .ap-mode {
    text-align: left;
    padding: 15px 16px;
    border-radius: var(--radius);
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink);
    cursor: pointer;
    font: inherit;
    display: flex;
    flex-direction: column;
    gap: 6px;
    transition: .15s;
  }
  .ap-mode:not(.on):hover { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); background: var(--hover-bg); }
  .ap-mode.on { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); background: var(--accent-soft); }
  .ap-mode-top { display: flex; align-items: center; gap: 10px; }
  .ap-mode-top .hcard-ic { width: 32px; height: 32px; border-radius: 9px; flex-shrink: 0; }
  .ap-mode-top strong { font-size: 15.5px; }
  .ap-mode p { margin: 0; font-size: 13.5px; color: var(--ink-dim); line-height: 1.45; }
  .ap-mode.on p { color: color-mix(in srgb, var(--accent) 22%, var(--ink)); }
  .ap-tag {
    margin-left: auto;
    font-size: 11.5px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--panel);
    color: var(--good-ink);
    border: 1px solid color-mix(in srgb, var(--good) 40%, var(--line));
  }
  .ap-subbox {
    margin: 10px 0;
    padding: 4px 14px;
    border-radius: 12px;
    background: var(--panel-2);
    border: 1px solid var(--line);
  }
  .ap-note {
    margin-top: 14px;
    padding: 11px 14px;
    border-radius: 10px;
    background: var(--accent-soft);
    border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
    font-size: 13.5px;
    line-height: 1.45;
  }
  .ap-radio {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 12px 14px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    cursor: pointer;
    font-size: 14px;
    transition: border-color .14s, background .14s, box-shadow .14s;
  }
  .ap-radio:hover { border-color: var(--accent); background: var(--hover-bg); }
  .ap-radio:has(input:checked) { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); background: var(--accent-soft); }
  .ap-radio input { margin-top: 2px; width: 18px; height: 18px; accent-color: var(--accent); flex: 0 0 auto; }
  .ap-scan { display: flex; flex-direction: column; margin: 10px 0; max-height: 260px; overflow-y: auto; border: 1px solid var(--line-soft); border-radius: 10px; padding: 4px 10px; }
  @media (max-width: 720px) {
    .ap-modes { grid-template-columns: 1fr; }
  }
</style>
