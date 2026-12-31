<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onDestroy } from 'svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import FwZones from '../components/firewall/FwZones.svelte';
  import FwForwarding from '../components/firewall/FwForwarding.svelte';
  import FwRules from '../components/firewall/FwRules.svelte';
  import FwHardening from '../components/firewall/FwHardening.svelte';
  import {
    loadFirewall,
    loadRules,
    assessFirewallRuleRisk,
    type FwDefaults,
    type FwZone,
    type FwForward,
    type FwRule
  } from '../lib/firewall';
  import {
    FIREWALL_LUCI_ROWS,
    draftFromRule,
    newRuleDraft,
    removeForwardMessage,
    removeRuleMessage,
    ruleDraftProblem,
    zoneDirty,
    type RuleDraft
  } from '../lib/firewallView';
  import {
    addForwardRun,
    applyDefaultsRun,
    applyZoneRun,
    deleteForwardRun,
    moveRuleRun,
    removeRuleRun,
    saveRuleDraftRun,
    toggleRuleRun
  } from '../lib/firewallRun';
  import { loadOffloadFacts, type OffloadFacts } from '../lib/offload';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let defaults = $state<FwDefaults | null>(null);
  let defaultsOrig = $state('');
  let offloadFacts = $state<OffloadFacts | null>(null);
  let zones = $state<FwZone[]>([]);
  let originals = $state<FwZone[]>([]);
  let forwards = $state<FwForward[]>([]);
  let rules = $state<FwRule[]>([]);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let removeTarget = $state<FwRule | null>(null);
  let removeFwd = $state<FwForward | null>(null);

  let fwdSrc = $state('lan');
  let fwdDest = $state('wan');

  let editId = $state<string | null>(null);
  let draft = $state<RuleDraft | null>(null);
  let draftOrig = $state('');
  let ruleConfirmOpen = $state(false);
  let ruleConfirmWarnings = $state<string[]>([]);

  function newRule() {
    editId = null;
    draft = newRuleDraft(zones);
    draftOrig = JSON.stringify(draft);
  }
  function editRule(r: FwRule) {
    editId = r.id;
    draft = draftFromRule(r);
    draftOrig = JSON.stringify(draft);
  }
  function closeDraft() {
    draft = null;
    editId = null;
  }

  async function load() {
    loading = true;
    try {
      const [r, rl] = await Promise.all([loadFirewall(), loadRules()]);
      defaults = r.defaults;
      defaultsOrig = JSON.stringify(r.defaults);
      zones = r.zones;
      forwards = r.forwards;
      rules = rl;
      originals = r.zones.map((z) => ({ ...z }));
      if (zones.length && !zones.some((z) => z.name === fwdSrc)) fwdSrc = zones[0]!.name;
      error = '';
    } catch {
      error = tr('firewall.couldNotReadTheFirewall', 'Could not read the firewall configuration.');
    } finally {
      loading = false;
    }
  }
  const readFacts = async () => {
    offloadFacts = await loadOffloadFacts();
  };
  $effect(() => {
    void load();
    void readFacts();
  });

  async function withBusy(fn: () => Promise<boolean>): Promise<boolean> {
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  }

  // i comes from the {#each zones} rows or the bounded save loop, so zones[i] exists.
  async function applyZone(i: number): Promise<boolean> {
    const snap = $state.snapshot(zones[i]!);
    const keep = () => {
      originals[i] = { ...snap };
    };
    const ok = await withBusy(() => applyZoneRun(snap, keep, load));
    if (ok) keep();
    return ok;
  }

  async function applyDefaults(): Promise<boolean> {
    if (!defaults) return false;
    const d = $state.snapshot(defaults);
    const ok = await withBusy(() => applyDefaultsRun(d));
    if (ok) {
      defaultsOrig = JSON.stringify(d);
      void readFacts();
    }
    return ok;
  }

  async function executeSaveDraft(warnings: string[] = []): Promise<boolean> {
    if (!draft) return false;
    const d = $state.snapshot(draft);
    return withBusy(() =>
      saveRuleDraftRun(
        d,
        editId,
        warnings,
        () => {
          ruleConfirmOpen = false;
          closeDraft();
          draftOrig = '';
        },
        load
      )
    );
  }

  async function saveDraft(skipPrompt = false): Promise<boolean> {
    if (!draft) {
      toast(tr('firewall.giveTheRuleAName', 'Give the rule a name'), 'error');
      return false;
    }
    const bad = ruleDraftProblem(
      draft,
      rules.filter((r) => r.id !== editId).map((r) => r.name)
    );
    if (bad) {
      toast(bad, 'error');
      return false;
    }
    const warns = assessFirewallRuleRisk(draft);
    if (!skipPrompt && warns.length) {
      ruleConfirmWarnings = warns;
      ruleConfirmOpen = true;
      return false;
    }
    return executeSaveDraft(warns);
  }

  const defaultsDirty = () => Boolean(defaults && defaultsOrig && JSON.stringify(defaults) !== defaultsOrig);
  const draftDirty = () => Boolean(draft && draftOrig && JSON.stringify(draft) !== draftOrig);

  onDestroy(
    registerUnsavedGuard({
      label: 'Firewall settings',
      isDirty: () => {
        if ($session.readOnly) return false;
        return zones.some((z, i) => zoneDirty(z, originals[i])) || defaultsDirty() || draftDirty();
      },
      save: async () => {
        for (let i = 0; i < zones.length; i++) {
          if (zoneDirty(zones[i]!, originals[i]) && !(await applyZone(i))) return false;
        }
        if (defaultsDirty() && !(await applyDefaults())) return false;
        if (draftDirty() && !(await saveDraft())) return false;
        return true;
      },
      discard: () => {
        zones = originals.map((o) => ({ ...o }));
        if (defaultsOrig) defaults = JSON.parse(defaultsOrig);
        closeDraft();
        draftOrig = '';
      }
    })
  );

  const removeRule = (r: FwRule) =>
    withBusy(() =>
      removeRuleRun(
        r,
        () => {
          removeTarget = null;
        },
        load
      )
    );
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('firewall.controlTrafficBetweenYourNetworks', 'Control traffic between your networks and the internet, plus hardware/software flow offloading.')}</p>
  </div>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12">
      <div class="skel u-h-80"></div>
      <div class="skel u-h-120"></div>
    </div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-c-crit-text u-m-0-0-14">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <FwZones bind:zones {originals} {busy} onApply={(i) => void applyZone(i)} />

  <FwForwarding
    {forwards}
    {zones}
    bind:src={fwdSrc}
    bind:dest={fwdDest}
    {busy}
    onAdd={() => void withBusy(() => addForwardRun(fwdSrc, fwdDest, load))}
    onDelete={(id) => (removeFwd = forwards.find((f) => f.id === id) ?? null)}
  />

  <FwRules
    {rules}
    {zones}
    bind:draft
    {editId}
    {busy}
    onNew={newRule}
    onEdit={editRule}
    onSave={() => void saveDraft()}
    onCancel={closeDraft}
    onToggle={(r) => void withBusy(() => toggleRuleRun(r, load))}
    onMove={(idx, dir) => void withBusy(() => moveRuleRun(rules, idx, dir, load))}
    onDelete={(r) => (removeTarget = r)}
  />

  {#if defaults}
    <FwHardening
      bind:defaults
      saved={defaultsOrig ? JSON.parse(defaultsOrig) : defaults}
      facts={offloadFacts}
      {busy}
      onApply={() => void applyDefaults()}
    />
  {/if}

  <LuciMap maxWidth="none" rows={FIREWALL_LUCI_ROWS} />
{/if}

<Modal
  open={ruleConfirmOpen}
  title={tr('firewall.confirmHighRiskFirewallRule', 'Confirm high-risk firewall rule')}
  confirmLabel={tr('firewall.applyWithRollbackTimer', 'Apply with rollback timer')}
  danger={true}
  {busy}
  onConfirm={async () => {
    await executeSaveDraft(ruleConfirmWarnings);
  }}
  onCancel={() => {
    ruleConfirmOpen = false;
  }}
>
  <ul class="u-m-0-0-8 u-pl-18 u-grid u-gap-6 u-fs-13 u-lh-1-45">
    {#each ruleConfirmWarnings as w, i (i)}<li>{w}</li>{/each}
  </ul>
  <p class="hint u-m-0">
    {tr('firewall.ifThisRuleBlocksYour', 'If this rule blocks your connection to Flux, OpenWrt will roll back the change automatically.')}
  </p>
</Modal>

<Modal
  open={!!removeFwd}
  title={tr('firewall.removeForwardTitle', 'Remove this forwarding?')}
  message={removeFwd ? removeForwardMessage(removeFwd) : ''}
  confirmLabel={tr('firewall.removeForwardOk', 'Remove with rollback timer')}
  danger={true}
  {busy}
  onConfirm={async () => {
    const id = removeFwd?.id;
    if (id && (await withBusy(() => deleteForwardRun(id, load)))) removeFwd = null;
  }}
  onCancel={() => {
    removeFwd = null;
  }}
/>

<Modal
  open={!!removeTarget}
  title={tr('firewall.deleteFirewallRule', 'Delete firewall rule?')}
  message={removeTarget ? removeRuleMessage(removeTarget) : ''}
  confirmLabel={tr('firewall.deleteRule', 'Delete rule')}
  danger={true}
  {busy}
  onConfirm={async () => {
    if (removeTarget) await removeRule(removeTarget);
  }}
  onCancel={() => {
    removeTarget = null;
  }}
/>

<style>
  /* Zone and rule cards (src/components/firewall/FwZones.svelte, FwRules.svelte). */
  :global(.main .fw-zgrid) {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
  :global(.main .fw-zf) {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  :global(.main .fw-zf select) {
    width: 100%;
    min-width: 0;
  }
  @media (max-width: 420px) {
    :global(.main .fw-zgrid) {
      grid-template-columns: 1fr 1fr;
    }
  }
</style>
