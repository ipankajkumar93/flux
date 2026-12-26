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

<p class="u-m-0-0-12">{tr('beaconsJoinChoose.chooseHowThisRouterShould', 'Choose how this router should join')} <b>{joinPreview?.mesh_id || tr('beaconsJoinChoose.mesh', 'mesh')}</b>:</p>
<div class="ro-box u-w-100p u-mb-12">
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
  class="u-flex u-items-flex-start u-gap-9 u-fs-13 u-c-ink-dim u-cursor-pointer u-mb-10"
>
  <input type="checkbox" bind:checked={monitorSyncTimeAndCountry} class="u-mt-2" />
  <span>
    <b>{tr('beaconsJoinChoose.forMonitoredAp', 'For Monitored AP:')}</b> {tr('beaconsJoinChoose.autoSyncClockGatewayNtp', 'Auto-sync clock (Gateway NTP) & Wi-Fi country (')}<span class="mono">
      {joinPreview?.country || tr('common.driverDefault', 'Driver default')}
    </span>{tr('beaconsJoinChoose.withTheGateway', ') with the Gateway')}
  </span>
</label>
<div class="u-border-top-1-solid-line u-pt-10">
  <label class="u-flex u-items-flex-start u-gap-9 u-fs-13 u-c-ink-dim u-cursor-pointer">
    <input type="checkbox" bind:checked={syncGatewayPassword} class="u-mt-2" />
    <span>
      <b>{tr('beaconsJoinChoose.syncRouterLoginPasswordWith', 'Sync router login password with Gateway')}</b>
      <span class="u-block u-fs-12 u-c-muted">
        {tr('beaconsJoinChoose.usesTheSameRootPassword', 'Uses the same root password so the Gateway signs in automatically from Beacons.')}
      </span>
    </span>
  </label>
  {#if syncGatewayPassword}
    <div class="u-mt-8 u-pl-24">
      <PasswordInput
        id="beacon-join-sync-pw"
        bind:value={gatewaySyncPasswordInput}
        placeholder={tr('beaconsJoinChoose.gatewayPasswordLeaveBlankTo', 'Gateway password (leave blank to keep current)')}
        disabled={joining}
      />
    </div>
  {/if}
</div>
