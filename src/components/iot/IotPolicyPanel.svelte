<script lang="ts">
  // IoT firewall choices (LAN → IoT, internet), the read-only address/DHCP box and advanced details.
  import type { IotPolicy } from '../../lib/iot';
  import { session } from '../../lib/stores';
  import { formatDhcpPoolRange, formatSubnetRange, maskToPrefix } from '../../lib/validate';
  import Help from '../Help.svelte';

  interface Props {
    policy: IotPolicy;
    dirty: boolean;
    busy: boolean;
    onApply: () => void;
  }
  let { policy = $bindable(), dirty, busy, onApply }: Props = $props();
</script>

<div class="panel" style="max-width:720px;margin-top:18px">
  <div class="panel-h">
    <h2>IoT Firewall &amp; Isolation</h2>
    <span class="sub mono">{policy.subnetIp}/24</span>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        Allow Main LAN → IoT (one-way)
        <Help
          text="Lets your phones and computers on Main Wi-Fi connect to IoT devices, while IoT devices still cannot initiate connections back to Main LAN or Guest Wi-Fi."
        />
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
        <Help
          text="Turn off for Local-Only mode (e.g. IP cameras or Tasmota/ESPHome sensors) so IoT gadgets cannot connect to the internet."
        />
        <small>
          {policy.allowWan
            ? 'Cloud smart devices can reach the internet'
            : 'Local-only: internet blocked for IoT devices'}
        </small>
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
        <button class="btn primary" type="button" onclick={onApply} disabled={!dirty || busy}>
          Apply restrictions
        </button>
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
          <span class="ro-val mono">
            {formatDhcpPoolRange(policy.subnetIp, policy.netmask, policy.dhcpStart, policy.dhcpLimit) || '—'}
          </span>
        {/if}
      </div>
    </div>
  </div>
</div>

<details class="adv" style="max-width:720px;margin-top:18px">
  <summary>Advanced details</summary>
  <div class="advb">
    IoT SSIDs attach to bridge <span class="mono">br-iot</span> on <span class="mono">{policy.subnetIp}/24</span> with
    <span class="mono">802.11r</span>
    and PMF (<span class="mono">ieee80211w</span>) off for legacy smart-home compatibility. Firewall zone
    <span class="mono">{policy.zoneName}</span>
    sets <span class="mono">input=REJECT</span> (DHCP/DNS only) and <span class="mono">forward=REJECT</span>, optionally
    allowing <span class="mono">{policy.zoneName} → wan</span>
    and one-way <span class="mono">lan → {policy.zoneName}</span>.
  </div>
</details>
