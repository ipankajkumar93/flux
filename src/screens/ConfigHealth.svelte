<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onMount, tick } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Modal from '../components/Modal.svelte';
  import HealthRouterCard from '../components/health/HealthRouterCard.svelte';
  import HealthSignInModal from '../components/health/HealthSignInModal.svelte';
  import {
    applyAuditFixes,
    fixChangeSummary,
    fleetAuditState,
    runFleetConfigAudit,
    type AuditFinding
  } from '../lib/audit';
  import { beaconAuthStates, signInAllBeacons } from '../lib/beaconSession';
  import {
    afterSignInAll,
    batchFixToast,
    fixAllPlan,
    fixFailuresFrom,
    fixPlanDanger,
    scanSlots,
    selectAllSafe,
    singleFixBlocked,
    singleFixToast,
    type FixFailure,
    type ToastMsg
  } from '../lib/configHealthView';
  import { syncSingleAdoptedBeacon } from '../lib/meshSync';
  import {
    openManageForSignIn,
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
  let failedAuthByIp = $state<Record<string, string>>({});
  let signInModalOpen = $state(false);
  let signInAndFixAfter = $state(false);
  let signInUser = $state('root');
  let signInPass = $state('');
  let signingInAll = $state(false);
  /** Per-finding failures from the last fix run, so one toast never hides which beacon failed. */
  let fixFailures = $state<FixFailure[]>([]);
  /** Fixes waiting for the user's confirmation (diff / consequence list). */
  let fixPlan = $state<AuditFinding[] | null>(null);

  const report = $derived($fleetAuditState.report);
  // Router names render through the shared store, so a rename shows up without a rescan.
  const routers = $derived((report?.routers ?? []).map((r) => ({ ...r, name: $nodeNameOf(r.ip, r.name) })));
  const findings = $derived(report?.findings ?? []);
  const unauthenticatedIps = $derived(routers.filter((r) => r.role !== 'gateway' && !r.authenticated).map((r) => r.ip));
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

  function openSignInAllModal(fixAfter: boolean) {
    signInAndFixAfter = fixAfter;
    signInPass = '';
    signInModalOpen = true;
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

  function handleFixAllClick() {
    if ($session.readOnly || fixing) return;
    if (unauthenticatedIps.length > 0) {
      openSignInAllModal(true);
      return;
    }
    applyAllSafeFixes();
  }

  async function submitSignInAll() {
    // HW-24: an empty password is valid (a router with no root password); the router refuses it otherwise.
    if (!signInUser.trim() || signingInAll) return;
    signingInAll = true;
    try {
      const res = await signInAllBeacons(unauthenticatedIps, signInUser.trim(), signInPass);
      signInPass = '';
      const next = afterSignInAll(failedAuthByIp, res);
      failedAuthByIp = next.failedAuthByIp;
      signInModalOpen = false;
      show(next.toast);
      await scan();
      if (signInAndFixAfter) {
        applyAllSafeFixes();
      }
    } finally {
      signingInAll = false;
    }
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

  function manageRouter(ip: string, authenticated: boolean) {
    if (!authenticated) {
      // Come back to this router's Health card once signed in.
      pendingHealthTargetIp.set(ip);
      openManageForSignIn(ip);
      return;
    }
    pendingManageBeaconIp.set(ip);
    go('beacons');
  }
</script>

<div class="page-head">
  <div>
    {#if originReturn?.beaconIp}
      <div style="margin-bottom:8px">
        <button class="btn sm" type="button" onclick={returnToOriginBeacon}>{tr('configHealth.backTo', '← Back to {originBeaconName}', { originBeaconName })}</button>
      </div>
    {/if}
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>
      {tr('configHealth.checksYourGatewayAndBeacons', 'Checks your Gateway and Beacons for security exposures, quiet misconfigurations, and Wi-Fi drift — with safe 1-click fixes.')}
    </p>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
    <button class="btn" type="button" disabled={scanning || fixing} onclick={scan}>
      <Icon name="i-refresh" size={14} />
      {scanning ? tr('common.scanning', 'Scanning…') : routers.length > 1 ? tr('configHealth.rescanFleet', 'Rescan Fleet') : tr('common.rescan', 'Rescan')}
    </button>
    {#if unauthenticatedIps.length > 0 && !$session.readOnly}
      <button class="btn" type="button" disabled={scanning || fixing} onclick={() => openSignInAllModal(false)}>
        <Icon name="i-lock" size={14} /> {tr('configHealth.signInAll', 'Sign In All ({count})', { count: unauthenticatedIps.length })}
      </button>
    {/if}
    {#if (fixableCount > 0 || unauthenticatedIps.length > 0) && !$session.readOnly}
      <button class="btn primary" type="button" disabled={fixing || scanning} onclick={handleFixAllClick}>
        {fixing ? tr('configHealth.fixing', 'Fixing…') : tr('configHealth.fixAll', 'Fix All')}
      </button>
    {/if}
  </div>
</div>

{#if scanning && !report}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:100px"></div>
      <div class="skel" style="height:100px"></div>
    </div>
  </div>
{:else if report}
  <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));margin-bottom:18px">
    <div class="tile">
      <div class="k">{tr('configHealth.routersScanned', 'Routers Scanned')}</div>
      <div class="v">{routers.length}</div>
    </div>
    <div class="tile">
      <div class="k">{tr('configHealth.totalFindings', 'Total Findings')}</div>
      <div class="v">{findings.length}</div>
    </div>
    <div class="tile">
      <div class="k">{tr('configHealth.critical', 'Critical')}</div>
      <div class="v" style="color:var(--crit-text)">{findings.filter((f) => f.severity === 'critical').length}</div>
    </div>
    <div class="tile">
      <div class="k">{tr('configHealth.outOfSyncAps', 'Out-of-Sync APs')}</div>
      <div class="v">{routers.filter((r) => r.outOfSync).length}</div>
    </div>
  </div>

  {#if fixFailures.length}
    <div class="panel" style="margin-bottom:16px" role="alert">
      <div class="panel-b" style="padding:12px 18px">
        <div style="font-size:13.5px;font-weight:600;margin-bottom:6px">
          {tr('configHealth.fixDidNotApply', '{count} fix{v} did not apply', { count: fixFailures.length, v: fixFailures.length === 1 ? '' : 'es' })}
        </div>
        <ul style="margin:0;padding-left:18px;display:grid;gap:4px">
          {#each fixFailures as x (x.findingId)}
            <li class="hint"><b>{x.router}</b>: {x.title}: {x.error}</li>
          {/each}
        </ul>
      </div>
    </div>
  {/if}

  {#if safeFixableFindings.length > 0 && !$session.readOnly}
    <div class="panel" style="margin-bottom:16px">
      <div
        class="panel-b"
        style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 18px"
      >
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span style="font-size:13.5px;font-weight:600">{tr('configHealth.batchSelection', 'Batch Selection')}</span>
          <span class="cnt-pill">{tr('configHealth.selected', '{count} / {count2} selected', { count: selectedList.length, count2: safeFixableFindings.length })}</span>
          <span class="hint">{tr('configHealth.checkFindingsBelowOrHighlight', 'Check findings below or highlight all safe automatic fixes before applying.')}</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          {#if selectedList.length < safeFixableFindings.length}
            <button
              class="btn sm"
              type="button"
              disabled={fixing}
              onclick={() => (selectedIds = selectAllSafe(findings))}
            >
              {tr('configHealth.selectAllSafe', 'Select All Safe ({count})', { count: safeFixableFindings.length })}
            </button>
          {/if}
          {#if selectedList.length > 0}
            <button class="btn sm ghost" type="button" disabled={fixing} onclick={() => (selectedIds = {})}>
              {tr('common.clear', 'Clear')}
            </button>
            <button class="btn sm primary" type="button" disabled={fixing} onclick={runBatchFix}>
              {fixing ? tr('common.applying', 'Applying…') : `Fix Selected (${selectedList.length})`}
            </button>
          {/if}
        </div>
      </div>
    </div>
  {/if}

  {#each routers as r (r.ip)}
    <HealthRouterCard
      {r}
      authFailMsg={failedAuthByIp[r.ip] || (!r.authenticated ? $beaconAuthStates[r.ip]?.lastError : '') || ''}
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
      onManage={() => manageRouter(r.ip, r.authenticated)}
    />
  {/each}
{/if}

<LuciMap
  maxWidth="none"
  rows={[
    {
      what: 'WAN firewall zones, offloading & traffic rules',
      luci: 'Network → Firewall',
      config: '/etc/config/firewall'
    },
    {
      what: 'Wi-Fi security, passphrases, 802.11r & country',
      luci: 'Network → Wireless',
      config: '/etc/config/wireless'
    },
    {
      what: 'DNS rebinding & DHCP AP suppression',
      luci: 'Network → DNS → Filter (rebind) · Network → Interfaces → lan → Edit → DHCP Server (ignore)',
      config: '/etc/config/dhcp'
    },
    {
      what: 'HTTPS redirect & system time/NTP',
      luci: 'System → Administration → HTTP(S) Access · System → System → Time Synchronization',
      config: '/etc/config/system · /etc/config/uhttpd'
    }
  ]}
/>

<HealthSignInModal
  open={signInModalOpen}
  fixAfter={signInAndFixAfter}
  busy={signingInAll}
  remaining={unauthenticatedIps.length}
  canSkip={fixableCount > 0}
  bind:user={signInUser}
  bind:pass={signInPass}
  onCancel={() => (signInModalOpen = false)}
  onSkip={() => {
    signInModalOpen = false;
    applyAllSafeFixes();
  }}
  onSubmit={submitSignInAll}
/>

<Modal
  open={fixPlan !== null}
  title={`Apply ${fixPlan?.length ?? 0} fix${fixPlan?.length === 1 ? '' : 'es'}?`}
  confirmLabel={tr('configHealth.applyFixes', 'Apply fixes')}
  danger={fixPlanDanger(fixPlan)}
  busy={fixing}
  onConfirm={confirmFixPlan}
  onCancel={() => {
    fixPlan = null;
  }}
>
  <p class="hint" style="margin:0 0 10px">
    {tr('configHealth.theseChangesWillBeWritten', 'These changes will be written to your routers. Rules removed or Wi-Fi keys changed can disconnect devices until they are updated.')}
  </p>
  <ul style="margin:0;padding-left:18px;display:grid;gap:6px;max-height:50vh;overflow:auto">
    {#each fixPlan ?? [] as f (f.id)}
      <li><b>{f.routerName}</b>: {f.title}<span class="hint"> {fixChangeSummary(f)}</span></li>
    {/each}
  </ul>
</Modal>
