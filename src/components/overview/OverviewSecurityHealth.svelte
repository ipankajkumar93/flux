<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Overview: Security (sessions + device limits) and Health (Config Health + Network Doctor) share one grid cell.
  import Icon from '../Icon.svelte';
  import Help from '../Help.svelte';
  import type { HardwareTelemetry } from '../../lib/net';
  import type { DeviceControlSummary } from '../../lib/devices';
  import { fleetAuditState } from '../../lib/audit';
  import { scannedLabel } from '../../lib/configHealthView';
  import { doctorState, issueCounts } from '../../lib/doctor';
  import { meterTone } from '../../lib/overview';
  import { go } from '../../lib/stores';

  interface Props {
    hw: HardwareTelemetry;
    flagSummary: DeviceControlSummary;
  }

  let { hw, flagSummary }: Props = $props();

  const conntrackPct = $derived(
    hw.conntrackCount != null && hw.conntrackMax
      ? Math.min(100, Math.round((hw.conntrackCount / hw.conntrackMax) * 100))
      : null
  );
  // Last fleet Config Health report (Shell runs the scan in the background) and the shared
  // Network Doctor result (re-run at most every DOCTOR_CACHE_MS).
  const auditReport = $derived($fleetAuditState.report);
  const auditScanned = $derived(scannedLabel(auditReport?.routers ?? []));
  const auditFindings = $derived(auditReport?.findings.length ?? 0);
  const auditCritical = $derived(auditReport?.findings.filter((f) => f.severity === 'critical').length ?? 0);
  const auditOutOfSync = $derived(auditReport?.routers.filter((r) => r.outOfSync).length ?? 0);
  const healthSummaryLabel = $derived(
    auditReport
      ? `${auditScanned} routers scanned, ${auditFindings} findings, ${auditCritical} critical, ${auditOutOfSync} access points out of sync`
      : 'not scanned yet'
  );
  const doctorIssues = $derived(issueCounts($doctorState.findings));

  function onSecurityClick(e: MouseEvent) {
    if (e.target instanceof Element && e.target.closest('.help')) return;
    go('firewall');
  }

  function onSecurityKeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target instanceof Element && e.target.closest('.help')) return;
    e.preventDefault();
    go('firewall');
  }
</script>

<div class="hcard-pair">
  <div
    class="hcard hcard-half"
    role="button"
    tabindex="0"
    aria-label={tr('overviewSecurityHealth.securityOpenFirewall', 'Security: open Firewall')}
    onclick={onSecurityClick}
    onkeydown={onSecurityKeydown}
  >
    <div class="hcard-top">
      <div class="hcard-id">
        <span class="hcard-ic tone-warn"><Icon name="i-shield" size={18} /></span>
        <span class="hcard-title">{tr('common.security', 'Security')}</span>
      </div>
      <span class="hcard-chev" aria-hidden="true">›</span>
    </div>
    <div class="sec-body">
      {#if hw.conntrackCount != null}
        <div class="hcard-hero">
          <span class="hero-main">{hw.conntrackCount}</span>
          {#if hw.conntrackMax}<small>/ {hw.conntrackMax}</small>{/if}
        </div>
        <div class="half-k">
          {tr('overviewSecurityHealth.activeSessions', 'Active sessions')} <Help
            text={tr('overviewSecurityHealth.activeFirewallAndNatNetwork', 'Active firewall and NAT network sessions currently tracked by the router. One device can open many sessions at once — this is not your connected device count.')}
          />
        </div>
        {#if conntrackPct != null}
          <div class="mbar"><i class={meterTone(conntrackPct)} style="width:{conntrackPct}%"></i></div>
        {/if}
      {:else}
        <div class="hcard-hero"><span class="hero-main">{tr('overviewSecurityHealth.protected', 'Protected')}</span></div>
        <div class="half-k">{tr('overviewSecurityHealth.nftablesFirewall', 'nftables firewall')}</div>
      {/if}
    </div>
    <div class="half-flags">
      <div class="half-flags-h">
        <span class="statechip st-ok">{tr('overviewSecurityHealth.fw4Active', 'fw4 active')}</span>
        {#if !flagSummary.restrictedDevices}<span class="half-k">{tr('overviewSecurityHealth.noDeviceLimits', 'No device limits')}</span>{/if}
      </div>
      {#if flagSummary.restrictedDevices}
        <div class="flag-grid">
          <span class="flag crit" class:zero={!flagSummary.blocked}>
            <b class="mono">{flagSummary.blocked}</b>{tr('overviewSecurityHealth.blocked', 'Blocked')}
          </span>
          <span class="flag crit" class:zero={!flagSummary.paused}><b class="mono">{flagSummary.paused}</b>{tr('common.paused', 'Paused')}</span>
          <span class="flag warn" class:zero={!flagSummary.scheduled}>
            <b class="mono">{flagSummary.scheduled}</b>{tr('overviewSecurityHealth.parental', 'Parental')}
          </span>
          <span class="flag warn" class:zero={!flagSummary.limited}>
            <b class="mono">{flagSummary.limited}</b>{tr('overviewSecurityHealth.limited', 'Limited')}
          </span>
        </div>
      {/if}
    </div>
  </div>

  <div class="hcard hcard-half hcard-static">
    <div class="hcard-top">
      <div class="hcard-id">
        <span class="hcard-ic tone-lime"><Icon name="i-diag" size={18} /></span>
        <span class="hcard-title">{tr('overviewSecurityHealth.health', 'Health')}</span>
      </div>
    </div>
    <button
      type="button"
      class="hl-link hl-list"
      onclick={() => go('health')}
      aria-label={tr('overviewSecurityHealth.configHealth', 'Config Health: {healthSummaryLabel}', { healthSummaryLabel })}
    >
      {#if auditReport}
        <span class="hl-row"><span>{tr('overviewSecurityHealth.routersScanned', 'Routers scanned')}</span><b class="mono">{auditScanned}</b></span>
        <span class="hl-row" class:warn={auditFindings > 0}>
          <span>{tr('overviewSecurityHealth.findings', 'Findings')}</span><b class="mono">{auditFindings}</b>
        </span>
        <span class="hl-row" class:crit={auditCritical > 0}>
          <span>{tr('overviewSecurityHealth.critical2', 'Critical')}</span><b class="mono">{auditCritical}</b>
        </span>
        <span class="hl-row" class:warn={auditOutOfSync > 0}>
          <span>{tr('overviewSecurityHealth.outOfSyncAps', 'Out-of-sync APs')}</span><b class="mono">{auditOutOfSync}</b>
        </span>
      {:else if $fleetAuditState.loading}
        <span class="hl-wait">{tr('overviewSecurityHealth.scanningConfig', 'Scanning config…')}</span>
      {:else if $fleetAuditState.lastError}
        <span class="hl-wait">{tr('overviewSecurityHealth.scanFailed', 'Scan failed')}</span>
      {:else}
        <span class="hl-wait">{tr('overviewSecurityHealth.notScannedYet', 'Not scanned yet')}</span>
      {/if}
    </button>
    <button type="button" class="hl-link hl-doc" onclick={() => go('doctor')}>
      <span class="hl-doc-k">{tr('overviewSecurityHealth.networkDoctor', 'Network Doctor')}</span>
      {#if $doctorState.lastRunAt}
        {#if doctorIssues.crit}
          <span class="statechip st-paused">{tr('overviewSecurityHealth.critical', '{crit} critical', { crit: doctorIssues.crit })}</span>
        {:else if doctorIssues.warn}
          <span class="statechip st-sched">{doctorIssues.warn} {doctorIssues.warn === 1 ? tr('overviewSecurityHealth.warning', 'warning') : tr('overviewSecurityHealth.warnings', 'warnings')}</span>
        {:else}
          <span class="statechip st-ok">{tr('overviewSecurityHealth.allClear', 'All clear')}</span>
        {/if}
      {:else}
        <span class="hcard-sub">{$doctorState.loading ? tr('common.checking', 'Checking…') : tr('overviewSecurityHealth.notRunYet', 'Not run yet')}</span>
      {/if}
      <span class="hcard-chev" aria-hidden="true">›</span>
    </button>
  </div>
</div>
