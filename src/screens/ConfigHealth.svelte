<script lang="ts">
  import { nodeBadge, nodeKindOf } from '../lib/fleet';
  import { pageMeta } from '../lib/stores';
  import { onMount, tick } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Modal from '../components/Modal.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import {
    applyAuditFixes,
    fixChangeSummary,
    fleetAuditState,
    runFleetConfigAudit,
    type AuditFinding
  } from '../lib/audit';
  import { beaconAuthStates, signInAllBeacons } from '../lib/beaconSession';
  import { syncSingleAdoptedBeacon } from '../lib/meshSync';
  import { generateWifiPassphrase } from '../lib/wifiNetTx';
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

  let scanning = false;
  let fixing = false;
  let fixingId = '';
  let selectedIds: Record<string, boolean> = {};
  let choiceById: Record<string, string> = {};
  let passphraseById: Record<string, string> = {};
  let focusedIp = '';
  let originReturn: { route: string; tab?: string; beaconIp?: string } | null = null;
  let failedAuthByIp: Record<string, string> = {};
  let signInModalOpen = false;
  let signInAndFixAfter = false;
  let signInUser = 'root';
  let signInPass = '';
  let signingInAll = false;

  $: report = $fleetAuditState.report;
  $: authStates = $beaconAuthStates;
  // Router names render through the shared store, so a rename shows up without a rescan.
  $: routers = (report?.routers ?? []).map((r) => ({ ...r, name: $nodeNameOf(r.ip, r.name) }));
  $: findings = report?.findings ?? [];
  $: if (findings.length) {
    let addedPass = false;
    const nextPass = { ...passphraseById };
    for (const f of findings) {
      if (f.allowPassphraseInput && nextPass[f.id] === undefined) {
        nextPass[f.id] = '';
        addedPass = true;
      }
    }
    if (addedPass) passphraseById = nextPass;
  }
  $: unauthenticatedIps = routers.filter((r) => r.role !== 'gateway' && !r.authenticated).map((r) => r.ip);
  $: safeFixableFindings = findings.filter((f) => f.fixable && !f.allowPassphraseInput);
  $: fixableCount = findings.filter((f) => f.fixable).length;
  $: selectedList = findings.filter((f) => f.fixable && selectedIds[f.id]);
  $: originBeaconName = originReturn?.beaconIp
    ? (routers.find((r) => r.ip === originReturn?.beaconIp)?.name || originReturn.beaconIp)
    : '';

  async function scan() {
    scanning = true;
    try {
      const r = await runFleetConfigAudit();
      const nextChoice: Record<string, string> = { ...choiceById };
      const nextPass: Record<string, string> = { ...passphraseById };
      for (const f of r.findings) {
        if (f.defaultOption && !nextChoice[f.id]) nextChoice[f.id] = f.defaultOption;
        if (f.allowPassphraseInput && nextPass[f.id] === undefined) nextPass[f.id] = '';
      }
      choiceById = nextChoice;
      passphraseById = nextPass;
      selectedIds = {};
    } catch (e: any) {
      toast(e?.message || 'Config Health scan failed', 'error');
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
        document.getElementById(`health-router-${focusedIp}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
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

  /** Per-finding failures from the last fix run, so one toast never hides which beacon failed. */
  let fixFailures: { findingId: string; title: string; router: string; error: string }[] = [];
  /** Fixes waiting for the user's confirmation (diff / consequence list). */
  let fixPlan: AuditFinding[] | null = null;

  async function runFixes(list: AuditFinding[], okWord: string) {
    if (!report) return;
    fixing = true;
    try {
      const res = await applyAuditFixes(list, {
        gatewayIp: report.gatewayIp,
        ...(report.localIp !== undefined ? { localIp: report.localIp } : {}),
        choices: choiceById,
        passphrases: passphraseById
      });
      fixFailures = res.failed.map((x) => {
        const f = list.find((l) => l.id === x.findingId);
        return { findingId: x.findingId, title: f?.title ?? x.findingId, router: f?.routerName ?? '', error: x.error };
      });
      if (res.applied > 0 && res.failed.length === 0) {
        toast(`Applied ${res.applied} fix${res.applied === 1 ? '' : 'es'} ${okWord}.`, 'success');
      } else if (res.applied > 0 && res.failed.length > 0) {
        toast(`Applied ${res.applied}; ${res.failed.length} failed. See the list below.`, 'info');
      } else if (res.failed.length > 0) {
        toast(res.failed.length === 1 ? res.failed[0]!.error : `${res.failed.length} fixes failed. See the list below.`, 'error');
      }
      await scan();
    } finally {
      fixing = false;
    }
  }

  function applyAllSafeFixes() {
    if (!report || $session.readOnly) return;
    const targets = findings.filter((f) => f.fixable && !f.allowPassphraseInput);
    const passReady = findings.filter((f) => f.fixable && f.allowPassphraseInput && (passphraseById[f.id]?.trim().length ?? 0) >= 12);
    const allToRun = [...targets, ...passReady];
    if (!allToRun.length) {
      if (findings.some((f) => f.allowPassphraseInput)) {
        toast('Enter or generate strong Wi-Fi passphrases before fixing passphrase findings.', 'info');
      } else {
        toast('No automatic fixes needed right now.', 'info');
      }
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
      openSignInAllModal(true);
      return;
    }
    applyAllSafeFixes();
  }

  async function submitSignInAll() {
    if (!signInUser.trim() || !signInPass || signingInAll) return;
    signingInAll = true;
    try {
      const res = await signInAllBeacons(unauthenticatedIps, signInUser.trim(), signInPass);
      signInPass = '';
      const nextFailed: Record<string, string> = { ...failedAuthByIp };
      for (const ip of res.succeeded) delete nextFailed[ip];
      for (const f of res.failed) nextFailed[f.ip] = f.error || 'Sign in failed';
      failedAuthByIp = nextFailed;
      signInModalOpen = false;

      if (res.failed.length) {
        toast(`Signed in to ${res.succeeded.length} beacons; ${res.failed.length} marked "Sign in failed" and skipped.`, 'info');
      } else if (res.succeeded.length) {
        toast(`Signed in to ${res.succeeded.length} beacon${res.succeeded.length === 1 ? '' : 's'}.`, 'success');
      }
      await scan();
      if (signInAndFixAfter) {
        applyAllSafeFixes();
      }
    } finally {
      signingInAll = false;
    }
  }

  function selectAllFixable() {
    const next: Record<string, boolean> = {};
    for (const f of findings) {
      if (f.fixable && !f.allowPassphraseInput) next[f.id] = true;
    }
    selectedIds = next;
  }

  function clearSelection() {
    selectedIds = {};
  }

  async function runSingleFix(f: AuditFinding) {
    if (!report || $session.readOnly || fixing) return;
    if (f.allowPassphraseInput && (!passphraseById[f.id] || passphraseById[f.id]!.trim().length < 12)) {
      toast('Enter or generate a passphrase of at least 12 characters first.', 'error');
      return;
    }
    fixing = true;
    fixingId = f.id;
    try {
      const res = await applyAuditFixes([f], {
        gatewayIp: report.gatewayIp,
        ...(report.localIp !== undefined ? { localIp: report.localIp } : {}),
        choices: choiceById,
        passphrases: passphraseById
      });
      fixFailures = res.failed.map((x) => ({ findingId: x.findingId, title: f.title, router: f.routerName, error: x.error }));
      if (res.failed.length) {
        toast(res.failed[0]!.error, 'error');
      } else {
        const extra = res.outOfSyncIps.length
          ? ` (${res.outOfSyncIps.length} Adopted AP marked Out of sync)`
          : res.syncedAdoptedCount > 0
            ? ` (synced to ${res.syncedAdoptedCount} Adopted APs)`
            : '';
        toast(`Fixed: ${f.title}${extra}`, 'success');
      }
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
      if (r.ok) toast(`Synced Wi-Fi profile to ${name}`, 'success');
      else toast(r.error || 'Sign in to this beacon in Beacons first.', 'info');
      await scan();
    } finally {
      fixing = false;
    }
  }

  function sevChipCls(s: AuditFinding['severity']): string {
    if (s === 'critical') return 'st-paused';
    if (s === 'warning') return 'st-sched';
    return 'st-ok';
  }
</script>

<div class="page-head">
  <div>
    {#if originReturn?.beaconIp}
      <div style="margin-bottom:8px">
        <button class="btn sm" type="button" on:click={returnToOriginBeacon}>← Back to {originBeaconName}</button>
      </div>
    {/if}
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Checks your Gateway and Beacons for security exposures, quiet misconfigurations, and Wi-Fi drift — with safe 1-click fixes.</p>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
    <button class="btn" type="button" disabled={scanning || fixing} on:click={scan}>
      <Icon name="i-refresh" size={14} /> {scanning ? 'Scanning…' : (routers.length > 1 ? 'Rescan Fleet' : 'Rescan')}
    </button>
    {#if unauthenticatedIps.length > 0 && !$session.readOnly}
      <button class="btn" type="button" disabled={scanning || fixing} on:click={() => openSignInAllModal(false)}>
        <Icon name="i-lock" size={14} /> Sign In All ({unauthenticatedIps.length})
      </button>
    {/if}
    {#if (fixableCount > 0 || unauthenticatedIps.length > 0) && !$session.readOnly}
      <button class="btn primary" type="button" disabled={fixing || scanning} on:click={handleFixAllClick}>
        {fixing ? 'Fixing…' : 'Fix All'}
      </button>
    {/if}
  </div>
</div>

{#if scanning && !report}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:100px"></div><div class="skel" style="height:100px"></div></div></div>
{:else if report}
  <div class="tiles" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));margin-bottom:18px">
    <div class="tile"><div class="k">Routers Scanned</div><div class="v">{routers.length}</div></div>
    <div class="tile"><div class="k">Total Findings</div><div class="v">{findings.length}</div></div>
    <div class="tile"><div class="k">Critical</div><div class="v" style="color:var(--crit)">{findings.filter((f) => f.severity === 'critical').length}</div></div>
    <div class="tile"><div class="k">Out-of-Sync APs</div><div class="v">{routers.filter((r) => r.outOfSync).length}</div></div>
  </div>

  {#if fixFailures.length}
    <div class="panel" style="margin-bottom:16px" role="alert">
      <div class="panel-b" style="padding:12px 18px">
        <div style="font-size:13.5px;font-weight:600;margin-bottom:6px">{fixFailures.length} fix{fixFailures.length === 1 ? '' : 'es'} did not apply</div>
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
      <div class="panel-b" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 18px">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span style="font-size:13.5px;font-weight:600">Batch Selection</span>
          <span class="cnt-pill">{selectedList.length} / {safeFixableFindings.length} selected</span>
          <span class="hint">Check findings below or highlight all safe automatic fixes before applying.</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          {#if selectedList.length < safeFixableFindings.length}
            <button class="btn sm" type="button" disabled={fixing} on:click={selectAllFixable}>Select All Safe ({safeFixableFindings.length})</button>
          {/if}
          {#if selectedList.length > 0}
            <button class="btn sm ghost" type="button" disabled={fixing} on:click={clearSelection}>Clear</button>
            <button class="btn sm primary" type="button" disabled={fixing} on:click={runBatchFix}>
              {fixing ? 'Applying…' : `Fix Selected (${selectedList.length})`}
            </button>
          {/if}
        </div>
      </div>
    </div>
  {/if}

  {#each routers as r (r.ip)}
    {@const authFailMsg = failedAuthByIp[r.ip] || (!r.authenticated ? authStates[r.ip]?.lastError : '')}
    <div id={`health-router-${r.ip}`} class="panel" style="margin-bottom:16px;{focusedIp === r.ip ? 'border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 24%,transparent)' : ''}">
      <div class="panel-h" style="flex-wrap:wrap;gap:8px">
        <div style="display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap">
          <span class="hcard-ic tone-good" style="width:30px;height:30px;border-radius:8px" aria-hidden="true"><Icon name="d-router" size={15} /></span>
          <div>
            <h2 style="margin:0;font-size:15px">{r.name} <span class="cnt-pill">{r.findings.length}</span></h2>
            <span class="mono hint" style="font-size:12px">{r.ip}</span>
          </div>
          <span class={nodeBadge(nodeKindOf(r.role, r.role))}>
            {r.role === 'gateway' ? 'Gateway' : r.role === 'monitor' ? 'Monitored AP' : 'Adopted AP'}
          </span>
          {#if r.outOfSync}
            <span class="statechip st-paused">Out of sync</span>
          {/if}
          {#if authFailMsg}
            <span class="statechip st-paused" title={authFailMsg}>Sign in failed</span>
          {/if}
        </div>
        <div style="margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          {#if r.outOfSync && r.authenticated && !$session.readOnly}
            <button class="btn sm primary" type="button" disabled={fixing} on:click={() => syncAp(r.ip, r.name)}>Sync now</button>
          {/if}
          {#if r.role !== 'gateway'}
            <button
              class="btn sm ghost"
              type="button"
              on:click={() => {
                if (!r.authenticated) {
                  // Come back to this router's Health card once signed in.
                  pendingHealthTargetIp.set(r.ip);
                  openManageForSignIn(r.ip);
                  return;
                }
                pendingManageBeaconIp.set(r.ip);
                go('beacons');
              }}
            >
              {r.authenticated ? 'Manage' : 'Sign in ›'}
            </button>
          {/if}
        </div>
      </div>

      <div class="panel-b">
        {#if !r.authenticated}
          <p class="hint" style="margin:0">
            {#if authFailMsg}
              <b style="color:var(--crit)">Sign in failed:</b> Could not sign in automatically (password differs from Gateway). Click <b>Sign in ›</b> to unlock this beacon and return here.
            {:else}
              Use <b>Sign In All</b> above or click <b>Sign in ›</b> to inspect local security &amp; config health for this beacon.
            {/if}
          </p>
        {:else if !r.findings.length}
          <div style="display:flex;align-items:center;gap:8px;color:var(--good);font-weight:600;font-size:13.5px">
            <Icon name="i-check" size={16} /> No issues detected on {r.name}.
          </div>
        {:else}
          <div style="display:grid;gap:10px">
            {#each r.findings as f (f.id)}
              {@const isChecked = Boolean(selectedIds[f.id])}
              <div style="padding:12px 14px;border:1px solid {isChecked ? 'var(--accent)' : 'var(--line)'};background:{isChecked ? 'color-mix(in srgb,var(--accent) 6%,var(--panel))' : 'transparent'};border-radius:12px;display:grid;gap:8px;transition:.14s">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    {#if f.fixable && !$session.readOnly && !f.allowPassphraseInput}
                      <input type="checkbox" aria-label={`Select fix: ${f.title}`} bind:checked={selectedIds[f.id]} />
                    {/if}
                    <span class="statechip {sevChipCls(f.severity)}">{f.severity.toUpperCase()}</span>
                    <b>{f.title}</b>
                    {#if isChecked}
                      <span class="statechip st-ok">Selected</span>
                    {/if}
                  </div>
                  {#if f.fixable && !$session.readOnly}
                    <button
                      class="btn sm primary"
                      type="button"
                      disabled={fixing}
                      on:click={() => runSingleFix(f)}
                    >{fixingId === f.id ? 'Fixing…' : (f.fixLabel || 'Fix Now')}</button>
                  {/if}
                </div>
                <p class="hint" style="margin:0">{f.description}</p>

                {#if f.options?.length && !$session.readOnly}
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <span class="hint" style="font-size:12px">Preferred option:</span>
                    <select aria-label="Preferred fix option" bind:value={choiceById[f.id]} style="max-width:340px">
                      {#each f.options as o}<option value={o.value}>{o.label}</option>{/each}
                    </select>
                  </div>
                {/if}

                {#if f.allowPassphraseInput && !$session.readOnly}
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <div style="flex:1 1 240px;min-width:200px;max-width:340px">
                      <PasswordInput
                        value={passphraseById[f.id] ?? ''}
                        oninput={(v) => { passphraseById = { ...passphraseById, [f.id]: v }; }}
                        policy={true}
                        placeholder="New 12+ character password"
                      />
                    </div>
                    <button class="btn sm ghost" type="button" on:click={() => { passphraseById = { ...passphraseById, [f.id]: generateWifiPassphrase() }; }}>
                      Generate strong password
                    </button>
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        {/if}

        {#if r.drift.length > 0}
          {@const driftDiffs = r.drift.filter((d) => d.status === 'differs').length}
          <details class="adv" open={driftDiffs > 0} style="margin-top:12px">
            <summary>
              Config Comparison vs Gateway
              <span class="statechip {driftDiffs > 0 ? 'st-paused' : 'st-ok'}" style="margin-left:8px">
                {driftDiffs > 0 ? `${driftDiffs} difference${driftDiffs === 1 ? '' : 's'}` : 'Aligned'}
              </span>
              <Help text="Compares Wi-Fi SSIDs, security modes, regulatory country, and role-expected services safely without revealing passphrases." />
            </summary>
            <div class="advb" style="overflow-x:auto">
              <table class="clients" style="margin:0">
                <thead>
                  <tr><th>Setting</th><th>Gateway</th><th>{r.name}</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {#each r.drift as d (d.key)}
                    <tr>
                      <td>{d.label}</td>
                      <td class="mono" style="font-size:12px">{d.gatewayVal}</td>
                      <td class="mono" style="font-size:12px">{d.beaconVal}</td>
                      <td>
                        {#if d.status === 'match'}
                          <span class="statechip st-ok">Matches</span>
                        {:else if d.status === 'expected_role'}
                          <span class="statechip st-sched">Expected for role</span>
                        {:else}
                          <span class="statechip st-paused">Differs</span>
                        {/if}
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          </details>
        {/if}
      </div>
    </div>
  {/each}
{/if}

<LuciMap
  maxWidth="none"
  rows={[
    { what: 'WAN firewall zones, offloading & traffic rules', luci: 'Network → Firewall', config: '/etc/config/firewall' },
    { what: 'Wi-Fi security, passphrases, 802.11r & country', luci: 'Network → Wireless', config: '/etc/config/wireless' },
    { what: 'DNS rebinding & DHCP AP suppression', luci: 'Network → DNS → Filter (rebind) · Network → Interfaces → lan → Edit → DHCP Server (ignore)', config: '/etc/config/dhcp' },
    { what: 'HTTPS redirect & system time/NTP', luci: 'System → Administration → HTTP(S) Access · System → System → Time Synchronization', config: '/etc/config/system · /etc/config/uhttpd' }
  ]}
/>

<Modal
  open={signInModalOpen}
  title={signInAndFixAfter ? 'Sign in to all beacons before Fix All' : 'Sign in to all beacons'}
  busy={signingInAll}
  onCancel={() => { if (!signingInAll) signInModalOpen = false; }}
>
  <p class="hint" style="margin:0 0 12px">
    Enter credentials shared by your beacons ({unauthenticatedIps.length} remaining). Any beacon with a different password will be marked <b>Sign in failed</b> cleanly and skipped.
  </p>
  <div style="display:grid;gap:12px">
    <div>
      <label class="hint" for="ch-signin-user" style="display:block;margin-bottom:4px">Username</label>
      <input id="ch-signin-user" type="text" bind:value={signInUser} style="width:100%" autocomplete="username" />
    </div>
    <div>
      <label class="hint" for="ch-signin-pass" style="display:block;margin-bottom:4px">Password</label>
      <PasswordInput id="ch-signin-pass" bind:value={signInPass} placeholder="Beacon password" style="width:100%" autocomplete="current-password" />
    </div>
  </div>
  <div slot="actions" style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;width:100%">
    {#if signInAndFixAfter && fixableCount > 0}
      <button
        class="btn sm"
        type="button"
        disabled={signingInAll}
        on:click={async () => { signInModalOpen = false; await applyAllSafeFixes(); }}
      >Skip unsigned-in &amp; Fix Signed-In</button>
    {/if}
    <button class="btn" type="button" disabled={signingInAll} on:click={() => (signInModalOpen = false)}>Cancel</button>
    <button class="btn primary" type="button" disabled={signingInAll || !signInUser.trim() || !signInPass} on:click={submitSignInAll}>
      {signingInAll ? 'Signing in…' : (signInAndFixAfter ? 'Sign In & Fix All' : 'Sign In All')}
    </button>
  </div>
</Modal>

<Modal
  open={fixPlan !== null}
  title={`Apply ${fixPlan?.length ?? 0} fix${fixPlan?.length === 1 ? '' : 'es'}?`}
  confirmLabel="Apply fixes"
  danger={fixPlan?.some((f) => f.ruleId === 'guest-iot-lan-leak' || f.ruleId === 'weak-wifi-key' || f.requiresRestart) ?? false}
  busy={fixing}
  onConfirm={confirmFixPlan}
  onCancel={() => { fixPlan = null; }}
>
  <p class="hint" style="margin:0 0 10px">These changes will be written to your routers. Rules removed or Wi-Fi keys changed can disconnect devices until they are updated.</p>
  <ul style="margin:0;padding-left:18px;display:grid;gap:6px;max-height:50vh;overflow:auto">
    {#each fixPlan ?? [] as f (f.id)}
      <li><b>{f.routerName}</b>: {f.title}<span class="hint"> {fixChangeSummary(f)}</span></li>
    {/each}
  </ul>
</Modal>
