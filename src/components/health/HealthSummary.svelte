<script lang="ts">
  import { tr } from '../../lib/i18n';
  // What the scan found, in numbers, and which fixes of the last run did not apply.
  import type { AuditFinding, RouterAuditSummary } from '../../lib/audit';
  import { scannedLabel, type FixFailure } from '../../lib/configHealthView';

  interface Props {
    routers: RouterAuditSummary[];
    findings: AuditFinding[];
    fixFailures: FixFailure[];
  }
  let { routers, findings, fixFailures }: Props = $props();
  const criticalCount = $derived(findings.filter((f) => f.severity === 'critical').length);
</script>

<div class="tiles u-cols-repeat-auto-fit-minmax-160-1fr u-mb-18">
  <div class="tile">
    <div class="k">{tr('configHealth.routersScanned', 'Routers Scanned')}</div>
    <div class="v">{scannedLabel(routers)}</div>
  </div>
  <div class="tile">
    <div class="k">{tr('configHealth.totalFindings', 'Total Findings')}</div>
    <div class="v">{findings.length}</div>
  </div>
  <div class="tile">
    <div class="k">{tr('configHealth.critical', 'Critical')}</div>
    <div class="v" style={criticalCount ? 'color:var(--crit-text)' : ''}>{criticalCount}</div>
  </div>
  <div class="tile">
    <div class="k">{tr('configHealth.outOfSyncAps', 'Out-of-Sync APs')}</div>
    <div class="v">{routers.filter((r) => r.outOfSync).length}</div>
  </div>
</div>

{#if fixFailures.length}
  <div class="panel u-mb-16" role="alert">
    <div class="panel-b u-p-12-18">
      <div class="u-fs-13-5 u-fw-600 u-mb-6">
        {tr('configHealth.fixDidNotApply', '{count} fix{v} did not apply', {
          count: fixFailures.length,
          v: fixFailures.length === 1 ? '' : 'es'
        })}
      </div>
      <ul class="u-m-0 u-pl-18 u-grid u-gap-4">
        {#each fixFailures as x (x.findingId)}
          <li class="hint"><b>{x.router}</b>: {x.title}: {x.error}</li>
        {/each}
      </ul>
    </div>
  </div>
{/if}
