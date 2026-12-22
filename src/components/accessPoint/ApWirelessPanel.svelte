<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless backhaul: WDS bridge or routed repeater, scan and pick the main Wi-Fi, WDS address.
  import type { ApState } from '../../lib/apMode';
  import { isWirelessMode, signalBars, type ApLanForm, type WirelessType } from '../../lib/accessPointView';
  import { AP_SUGGESTED_IP, OPENWRT_LAN_IP } from '../../lib/defaults';
  import type { ScanResult } from '../../lib/repeater';
  import { session } from '../../lib/stores';
  import Icon from '../Icon.svelte';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    st: ApState;
    form: ApLanForm;
    wirelessType: WirelessType;
    results: ScanResult[];
    scanning: boolean;
    scanErr: string;
    chosen: ScanResult | null;
    uplinkKey: string;
    busy: boolean;
    onScan: () => void;
    onSubmit: () => void;
    onDisable: () => void;
  }
  let {
    st,
    form = $bindable(),
    wirelessType = $bindable(),
    results,
    scanning,
    scanErr,
    chosen = $bindable(),
    uplinkKey = $bindable(),
    busy,
    onScan,
    onSubmit,
    onDisable
  }: Props = $props();
</script>

<div class="panel" style="max-width:760px">
  <div class="panel-h">
    <h2>{tr('apWirelessPanel.wirelessBackhaulSetup', 'Wireless Backhaul Setup')}</h2>
    <span class="sub">{wirelessType === 'wds' ? tr('apWirelessPanel.wdsBridge', 'WDS Bridge') : tr('apWirelessPanel.repeater', 'Repeater')}</span>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">{tr('apWirelessPanel.1BridgeMode', '1. Bridge mode')}</div>
      <div class="ctl" style="flex-direction:column;align-items:stretch;gap:8px">
        <label class="ap-radio">
          <input type="radio" name="wtype" value="wds" bind:group={wirelessType} />
          <div>
            <strong>{tr('apWirelessPanel.sameNetworkBridgeWdsRecommended', 'Same-Network Bridge (WDS — Recommended for OpenWrt APs)')}</strong>
            <div class="hint">
              {tr('apWirelessPanel.bridgesDevicesStraightOntoYour', 'Bridges devices straight onto your Gateway’s LAN (same subnet, zero double-NAT). Both routers must support WDS.')}
            </div>
          </div>
        </label>
        <label class="ap-radio">
          <input type="radio" name="wtype" value="repeater" bind:group={wirelessType} />
          <div>
            <strong>{tr('apWirelessPanel.universalRoutedRepeaterWorksWith', 'Universal Routed Repeater (Works with any ISP router)')}</strong>
            <div class="hint">
              {tr('apWirelessPanel.connectsAsAWiFi', 'Connects as a Wi-Fi client behind NAT. Works with every router when WDS isn’t supported.')}
            </div>
          </div>
        </label>
      </div>
    </div>

    <div class="form-row" style="align-items:flex-start">
      <div class="lbl">{tr('apWirelessPanel.2MainWiFiNetwork', '2. Main Wi-Fi network')}<small>{tr('apWirelessPanel.scanAndPickTheRouter', 'Scan and pick the router to extend')}</small></div>
      <div class="ctl" style="flex-direction:column;align-items:stretch;gap:10px;width:100%">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <button type="button" class="btn sm" disabled={scanning} onclick={onScan}>
            {scanning ? tr('common.scanning', 'Scanning…') : results.length ? tr('apWirelessPanel.rescanWiFi', 'Rescan Wi-Fi') : tr('apWirelessPanel.scanWiFi', 'Scan Wi-Fi')}
          </button>
          {#if chosen}
            <span class="hint">{tr('apWirelessPanel.selected', 'Selected:')} <b>{chosen.ssid}</b> ({chosen.bandLabel})</span>
          {/if}
        </div>

        {#if scanErr}<p class="hint" style="color:var(--crit-text);margin:0">{scanErr}</p>{/if}

        {#if results.length}
          <div class="ap-scan devlist" style="margin:0">
            {#each results as n, ni (ni)}
              <button
                type="button"
                class="devrow2 devlist-row"
                class:sel={chosen?.bssid === n.bssid && chosen?.ssid === n.ssid}
                onclick={() => {
                  chosen = n;
                  uplinkKey = '';
                }}
              >
                <span class="sig" style="color:var(--accent)">
                  {#each signalBars(n.signal) as on, i (i)}<i class:on style="height:{(i + 1) * 3 + 2}px"></i>{/each}
                </span>
                <span class="dn" style="margin-left:8px"><b>{n.ssid}</b><small>{n.bandLabel} · {n.radio}</small></span>
                {#if n.locked}<Icon name="i-vpn" size={15} />{:else}<span class="hint">{tr('common.open', 'open')}</span>{/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </div>

    {#if chosen?.locked}
      <div class="form-row">
        <div class="lbl">{tr('apWirelessPanel.passwordFor', 'Password for {ssid}', { ssid: chosen.ssid })}</div>
        <div class="ctl">
          <PasswordInput
            bind:value={uplinkKey}
            placeholder={tr('apWirelessPanel.mainWiFiPassword', 'Main Wi-Fi password')}
            style="width:min(300px,100%);min-width:0"
          />
        </div>
      </div>
    {/if}

    {#if wirelessType === 'wds'}
      <div class="form-row">
        <div class="lbl">{tr('apWirelessPanel.routerAddressOnMainNetwork', 'Router address on main network')}</div>
        <div class="ctl">
          <select bind:value={form.lanProto} disabled={$session.readOnly}>
            <option value="static">{tr('common.fixedIpRecommended', 'Fixed IP (Recommended)')}</option>
            <option value="dhcp">{tr('apWirelessPanel.automaticDhcp', 'Automatic (DHCP)')}</option>
          </select>
        </div>
      </div>
      {#if form.lanProto === 'static'}
        <div class="form-row">
          <div class="lbl">{tr('common.routerAddress', 'Router address')}</div>
          <div class="ctl">
            <input type="text" class="mono" bind:value={form.lanIp} placeholder={AP_SUGGESTED_IP} />
          </div>
        </div>
        <div class="form-row">
          <div class="lbl">{tr('common.gatewayAddress', 'Gateway address')}</div>
          <div class="ctl">
            <input type="text" class="mono" bind:value={form.lanGateway} placeholder={OPENWRT_LAN_IP} />
          </div>
        </div>
      {/if}
    {/if}

    {#if !$session.readOnly}
      <div class="form-actions">
        {#if isWirelessMode(st.currentMode)}
          <button type="button" class="btn danger" disabled={busy} onclick={onDisable}> {tr('common.disable', 'Disable')} </button>
          <button type="button" class="btn primary" disabled={busy || !chosen} onclick={onSubmit}>
            {busy ? tr('common.updating', 'Updating…') : tr('common.update', 'Update')}
          </button>
        {:else}
          <button type="button" class="btn primary" disabled={busy || !chosen} onclick={onSubmit}>
            {busy ? tr('common.connecting', 'Connecting…') : wirelessType === 'wds' ? tr('apWirelessPanel.enableWirelessWdsBridge', 'Enable Wireless WDS Bridge') : tr('apWirelessPanel.connectAsRepeater', 'Connect as Repeater')}
          </button>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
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
    transition:
      border-color 0.14s,
      background 0.14s,
      box-shadow 0.14s;
  }
  .ap-radio:hover {
    border-color: var(--accent);
    background: var(--hover-bg);
  }
  .ap-radio:has(input:checked) {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
    background: var(--accent-soft);
  }
  .ap-radio input {
    margin-top: 2px;
    width: 18px;
    height: 18px;
    accent-color: var(--accent);
    flex: 0 0 auto;
  }
  .ap-scan {
    display: flex;
    flex-direction: column;
    margin: 10px 0;
    max-height: 260px;
    overflow-y: auto;
    border: 1px solid var(--line-soft);
    border-radius: 10px;
    padding: 4px 10px;
  }
</style>
