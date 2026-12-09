<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import { go } from '../lib/stores';
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Network</div>
    <h1>Beacons</h1>
    <p>Centralized management, adoption, and health monitoring for all access points across your network.</p>
  </div>
</div>

<div class="panel" style="max-width:780px">
  <div class="panel-h">
    <div style="display:flex;align-items:center;gap:10px">
      <span class="hcard-ic tone-cyan" style="width:32px;height:32px;border-radius:9px" aria-hidden="true">
        <Icon name="i-beacon" size={17} />
      </span>
      <h2>Access Point Fleet Control</h2>
    </div>
    <span class="statechip st-sched">Planned</span>
  </div>
  <div class="panel-b">
    <p style="margin:0 0 14px;color:var(--ink-dim);line-height:1.55">
      This hub will provide a single control plane for every wired and wireless access point on your LAN — adopting new nodes, syncing SSIDs and channels, and tracking per-AP client load and roaming health.
    </p>

    <div class="ro-box" style="width:100%;margin-bottom:18px">
      <div class="ro-row">
        <span class="ro-tag">Discovery</span>
        <span class="ro-val">Automatic detection of OpenWrt APs and mesh satellites on your local network</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Sync</span>
        <span class="ro-val">Push shared Wi-Fi networks, VLANs, and fast-roaming settings fleet-wide</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Telemetry</span>
        <span class="ro-val">Per-beacon link speed, channel utilization, firmware version, and connected clients</span>
      </div>
    </div>

    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn primary" type="button" on:click={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
      <button class="btn" type="button" on:click={() => go('hub-wifi', 'apmode')}>Open Operation Mode ›</button>
    </div>
  </div>
</div>
