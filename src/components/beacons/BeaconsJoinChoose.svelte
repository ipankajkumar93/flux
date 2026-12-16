<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Join modal, first step: Adopt or Monitor, clock/country sync and the router password.
  import PasswordInput from '../PasswordInput.svelte';
  import type { JoinPreview } from '../../lib/beaconsView';

  interface Props {
    joinPreview: JoinPreview | null;
    joining: boolean;
    monitorSyncTimeAndCountry: boolean;
    syncGatewayPassword: boolean;
    gatewaySyncPasswordInput: string;
  }

  let {
    joinPreview,
    joining,
    monitorSyncTimeAndCountry = $bindable(),
    syncGatewayPassword = $bindable(),
    gatewaySyncPasswordInput = $bindable()
  }: Props = $props();
</script>

<p style="margin:0 0 12px">{tr('beaconsJoinChoose.chooseHowThisRouterShould', 'Choose how this router should join')} <b>{joinPreview?.mesh_id || tr('beaconsJoinChoose.mesh', 'mesh')}</b>:</p>
<div class="ro-box" style="width:100%;margin-bottom:12px">
  <div class="ro-row">
    <span class="ro-tag">{tr('common.adopt', 'Adopt')}</span>
    <span class="ro-sub">
      {tr('beaconsJoinChoose.syncsGatewaySMainWi', 'Syncs Gateway’s {v} Main Wi-Fi SSID(s), country, timezone, NTP, and 802.11r roaming into Wired Access Point mode.', { v: joinPreview?.ssids_count || 1 })}
    </span>
  </div>
  <div class="ro-row">
    <span class="ro-tag">{tr('common.monitor', 'Monitor')}</span>
    <span class="ro-sub">
      {tr('beaconsJoinChoose.addsThisRouterAsA', 'Adds this router as a Monitored AP without changing its routing, Wi-Fi SSIDs, or firewall settings.')}
    </span>
  </div>
</div>
<label
  style="display:flex;align-items:flex-start;gap:9px;font-size:13px;color:var(--ink-dim);cursor:pointer;margin-bottom:10px"
>
  <input type="checkbox" bind:checked={monitorSyncTimeAndCountry} style="margin-top:2px" />
  <span>
    <b>{tr('beaconsJoinChoose.forMonitoredAp', 'For Monitored AP:')}</b> {tr('beaconsJoinChoose.autoSyncClockGatewayNtp', 'Auto-sync clock (Gateway NTP) & Wi-Fi country (')}<span class="mono">
      {joinPreview?.country || tr('common.driverDefault', 'Driver default')}
    </span>{tr('beaconsJoinChoose.withTheGateway', ') with the Gateway')}
  </span>
</label>
<div style="border-top:1px solid var(--line);padding-top:10px">
  <label style="display:flex;align-items:flex-start;gap:9px;font-size:13px;color:var(--ink-dim);cursor:pointer">
    <input type="checkbox" bind:checked={syncGatewayPassword} style="margin-top:2px" />
    <span>
      <b>{tr('beaconsJoinChoose.syncRouterLoginPasswordWith', 'Sync router login password with Gateway')}</b>
      <span style="display:block;font-size:12px;color:var(--muted)">
        {tr('beaconsJoinChoose.usesTheSameRootPassword', 'Uses the same root password so the Gateway signs in automatically from Beacons.')}
      </span>
    </span>
  </label>
  {#if syncGatewayPassword}
    <div style="margin-top:8px;padding-left:24px">
      <PasswordInput
        id="beacon-join-sync-pw"
        bind:value={gatewaySyncPasswordInput}
        placeholder={tr('beaconsJoinChoose.gatewayPasswordLeaveBlankTo', 'Gateway password (leave blank to keep current)')}
        disabled={joining}
      />
    </div>
  {/if}
</div>
