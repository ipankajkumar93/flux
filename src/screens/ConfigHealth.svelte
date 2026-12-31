<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onMount, tick } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import LoadFailed from '../components/LoadFailed.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import HealthBatchBar from '../components/health/HealthBatchBar.svelte';
  import HealthFixPlanModal from '../components/health/HealthFixPlanModal.svelte';
  import HealthRouterCard from '../components/health/HealthRouterCard.svelte';
  import HealthSummary from '../components/health/HealthSummary.svelte';
  import {
    applyAuditFixes,
    fleetAuditState,
    runFleetConfigAudit,
    type AuditFinding,
    type RouterAuditSummary
  } from '../lib/audit';
  import ApSignInNote from '../components/ApSignInNote.svelte';
  import { signInToAps } from '../lib/apSignIn';
  import { beaconAuthStates } from '../lib/beaconSession';
  import {
    batchFixToast,
    fixAllPlan,
    fixFailuresFrom,
    hasCard,
    HEALTH_LUCI_ROWS,
    scanSlots,
    selectAllSafe,
    singleFixBlocked,
    singleFixToast,
    type FixFailure,
    type ToastMsg
  } from '../lib/configHealthView';
  import { syncSingleAdoptedBeacon } from '../lib/meshSync';
  import {
    pendingHealthOrigin,
    pendingHealthTargetIp,
    pendingManageBeaconIp,
    go,
    session
  } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { nodeNameOf } from '../lib/nodeNames';

  let scanning = $state(false);
  let fixing = $state(false);
  let fixingId = $state('');
  let selectedIds = $state<Record<string, boolean>>({});
  let choiceById = $state<Record<string, string>>({});
  let passphraseById = $state<Record<string, string>>({});
  let focusedIp = $state('');
  let originReturn = $state<{ route: string; tab?: string; beaconIp?: string } | null>(null);
  /** Per-finding failures from the last fix run, so one toast never hides which beacon failed. */
  let fixFailures = $state<FixFailure[]>([]);
  /** Fixes waiting for the user's confirmation (diff / consequence list). */
  let fixPlan = $state<AuditFinding[] | null>(null);

  const report = $derived($fleetAuditState.report);
  // Router names render through the shared store, so a rename shows up without a rescan.
  const routers = $derived((report?.routers ?? []).map((r) => ({ ...r, name: $nodeNameOf(r.ip, r.name) })));
  const findings = $derived(report?.findings ?? []);
  const lockedRouters = $derived(routers.filter((r) => r.role !== 'gateway' && !r.authenticated));
  const failMsg = $derived((r: RouterAuditSummary) => (!r.authenticated && $beaconAuthStates[r.ip]?.lastError) || '');
  const shownRouters = $derived(routers.filter((r) => hasCard(r, failMsg(r))));
  const unauthenticatedIps = $derived(lockedRouters.map((r) => r.ip));
  const safeFixableFindings = $derived(findings.filter((f) => f.fixable && !f.allowPassphraseInput));
  const fixableCount = $derived(findings.filter((f) => f.fixable).length);
  const selectedList = $derived(findings.filter((f) => f.fixable && selectedIds[f.id]));
  const originBeaconName = $derived(
    originReturn?.beaconIp ? routers.find((r) => r.ip === originReturn?.beaconIp)?.name || originReturn.beaconIp : ''
  );

  const show = (t: ToastMsg | null) => {
    if (t) toast(t.msg, t.kind);
  };

  async function scan() {
    scanning = true;
    try {
      const r = await runFleetConfigAudit();
      const slots = scanSlots(r.findings, choiceById, passphraseById);
      choiceById = slots.choices;
      passphraseById = slots.pass;
      selectedIds = {};
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Config Health scan failed', 'error');
    } finally {
      scanning = false;
    }
  }

  onMount(() => {
    if ($pendingHealthOrigin) {
      originReturn = $pendingHealthOrigin;
      pendingHealthOrigin.set(null);
    }
    if ($pendingHealthTargetIp) {
      focusedIp = $pendingHealthTargetIp;
      pendingHealthTargetIp.set(null);
    }
    void scan().then(async () => {
      if (focusedIp && typeof document !== 'undefined') {
        await tick();
        document
          .getElementById(`health-router-${focusedIp}`)
          ?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      }
    });
  });

  function returnToOriginBeacon() {
    if (!originReturn?.beaconIp) {
      go('beacons');
      return;
    }
    pendingManageBeaconIp.set(originReturn.beaconIp);
    go('beacons');
  }

  const fixOpts = () => ({
    gatewayIp: report!.gatewayIp, // callers check report first
    ...(report!.localIp !== undefined ? { localIp: report!.localIp } : {}),
    choices: $state.snapshot(choiceById),
    passphrases: $state.snapshot(passphraseById)
  });

  async function runFixes(list: AuditFinding[], okWord: string) {
    if (!report) return;
    fixing = true;
    try {
      const res = await applyAuditFixes(list, fixOpts());
      fixFailures = fixFailuresFrom(res.failed, list);
      show(batchFixToast(res.applied, res.failed, okWord));
      await scan();
    } finally {
      fixing = false;
    }
  }

  function applyAllSafeFixes() {
    if (!report || $session.readOnly) return;
    const allToRun = fixAllPlan(findings, passphraseById);
    if (!Array.isArray(allToRun)) {
      show(allToRun);
      return;
    }
    fixPlan = allToRun;
  }

  async function confirmFixPlan() {
    const list = fixPlan;
    fixPlan = null;
    if (list?.length) await runFixes(list, 'across your network');
  }

  async function handleFixAllClick() {
    if ($session.readOnly || fixing) return;
    if (unauthenticatedIps.length > 0) {
      const res = await signInToAps(unauthenticatedIps, {
        continueLabel: tr('configHealth.signInAndFix', 'Sign in and fix'),
        ...(fixableCount > 0 ? { skipLabel: tr('configHealth.fixOthers', 'Fix only the other routers') } : {})
      });
      if (res.signedIn.length) await scan();
      if (res.outcome === 'cancel') return;
    }
    applyAllSafeFixes();
  }

  async function runSingleFix(f: AuditFinding) {
    if (!report || $session.readOnly || fixing) return;
    if (singleFixBlocked(f, passphraseById)) {
      toast(tr('configHealth.enterOrGenerateAPassphrase', 'Enter or generate a passphrase of at least 12 characters first.'), 'error');
      return;
    }
    fixing = true;
    fixingId = f.id;
    try {
      const res = await applyAuditFixes([f], fixOpts());
      fixFailures = res.failed.map((x) => ({
        findingId: x.findingId,
        title: f.title,
        router: f.routerName,
        error: x.error
      }));
      show(singleFixToast(f.title, res));
      await scan();
    } finally {
      fixing = false;
      fixingId = '';
    }
  }

  function runBatchFix() {
    if (!report || $session.readOnly || fixing || !selectedList.length) return;
    fixPlan = [...selectedList];
  }

  async function syncAp(ip: string, name: string) {
    if ($session.readOnly || fixing) return;
    fixing = true;
    try {
      const r = await syncSingleAdoptedBeacon(ip);
      if (r.ok) toast(tr('configHealth.syncedWiFiProfileTo', 'Synced Wi-Fi profile to {name}', { name }), 'success');
      else toast(r.error || 'Sign in to this beacon in Beacons first.', 'info');
      await scan();
    } finally {
      fixing = false;
    }
  }

  function manageRouter(ip: string) {
    pendingManageBeaconIp.set(ip);
    go('beacons');
  }
</script>

<div class="page-head">
  <div>
    {#if originReturn?.beaconIp}
      <div class="u-mb-8">
        <button class="btn sm" type="button" onclick={returnToOriginBeacon}>{tr('configHealth.backTo', '← Back to {originBeaconName}', { originBeaconName })}</button>
      </div>
    {/if}
    <h1>{$pageMeta.title}</h1>
    <p>
      {tr('configHealth.checksYourGatewayAndBeacons', 'Checks your Gateway and Beacons for security exposures, quiet misconfigurations, and Wi-Fi drift — with safe 1-click fixes.')}
    </p>
  </div>
  <div class="u-flex u-gap-8 u-flex-wrap u-items-center">
    <button class="btn" type="button" disabled={scanning || fixing} onclick={scan}>
      <Icon name="i-refresh" size={14} />
      {scanning ? tr('common.scanning', 'Scanning…') : routers.length > 1 ? tr('configHealth.rescanFleet', 'Rescan Fleet') : tr('common.rescan', 'Rescan')}
    </button>
    {#if (fixableCount > 0 || unauthenticatedIps.length > 0) && !$session.readOnly}
      <button class="btn primary" type="button" disabled={fixing || scanning} onclick={handleFixAllClick}>
        {fixing ? tr('configHealth.fixing', 'Fixing…') : tr('configHealth.fixAll', 'Fix All')}
      </button>
    {/if}
  </div>
</div>

{#if scanning && !report}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12">
      <div class="skel u-h-100"></div>
      <div class="skel u-h-100"></div>
    </div>
  </div>
{:else if report}
  <ApSignInNote nodes={lockedRouters} disabled={scanning || fixing} onSignedIn={scan}>
    {tr('configHealth.signInWhy', 'Settings there are not checked until you sign in.')}
  </ApSignInNote>
  <HealthSummary {routers} {findings} {fixFailures} />

  {#if safeFixableFindings.length > 0 && !$session.readOnly}
    <HealthBatchBar
      selected={selectedList.length}
      total={safeFixableFindings.length}
      {fixing}
      onSelectAll={() => (selectedIds = selectAllSafe(findings))}
      onClear={() => (selectedIds = {})}
      onFix={runBatchFix}
    />
  {/if}

  {#each shownRouters as r (r.ip)}
    <HealthRouterCard
      {r}
      authFailMsg={failMsg(r)}
      focused={focusedIp === r.ip}
      bind:selectedIds
      bind:choiceById
      {passphraseById}
      {fixing}
      {fixingId}
      onPassphrase={(id, v) => {
        passphraseById = { ...passphraseById, [id]: v };
      }}
      onFix={(f) => void runSingleFix(f)}
      onSync={() => void syncAp(r.ip, r.name)}
      onManage={() => manageRouter(r.ip)}
    />
  {/each}
{:else if $fleetAuditState.lastError}
  <div class="panel"><LoadFailed message={$fleetAuditState.lastError} busy={scanning} onRetry={() => void scan()} /></div>
{/if}

<LuciMap maxWidth="none" rows={HEALTH_LUCI_ROWS} />

<HealthFixPlanModal plan={fixPlan} busy={fixing} onConfirm={() => void confirmFixPlan()} onCancel={() => (fixPlan = null)} />
