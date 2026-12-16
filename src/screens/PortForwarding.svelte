<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onDestroy } from 'svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import PfFormPanel from '../components/portForward/PfForm.svelte';
  import PfRuleList from '../components/portForward/PfRuleList.svelte';
  import { loadPortForwards, type PortFwd } from '../lib/firewall';
  import { getWan, getClients, type Client } from '../lib/net';
  import {
    PF_LUCI_ROWS,
    deviceName,
    newPfForm,
    pfFormFromRule,
    pfFormProblem,
    pfFormSnap,
    pfPayload,
    pfReviewDiffs as buildReviewDiffs,
    pfRuleTitle,
    type DiffRow,
    type PfForm,
    type PfPayload
  } from '../lib/portForwardView';
  import { removePfRun, savePfRun, togglePfRun } from '../lib/portForwardRun';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let rules = $state<PortFwd[]>([]);
  let wanIp = $state('');
  let clients = $state<Client[]>([]);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let formOpen = $state(false);
  let editId = $state<string | null>(null);
  let pfReviewOpen = $state(false);
  let pfReviewDiffs = $state<DiffRow[]>([]);
  let pfPendingPayload = $state<PfPayload | null>(null);
  let removeTarget = $state<PortFwd | null>(null);

  let form = $state<PfForm>(newPfForm());
  let formOrig = $state('');

  async function load() {
    loading = true;
    try {
      const [r, w, c] = await Promise.all([
        loadPortForwards(),
        getWan().catch(() => ({ ipv4: null })),
        getClients().catch(() => [])
      ]);
      rules = r;
      wanIp = w?.ipv4 ?? '';
      clients = c;
      error = '';
    } catch {
      error = tr('portForwarding.couldNotReadTheFirewall', 'Could not read the firewall configuration.');
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void load();
  });

  function openNew() {
    editId = null;
    form = newPfForm();
    formOpen = true;
    formOrig = pfFormSnap(form);
  }
  function openEdit(r: PortFwd) {
    editId = r.id;
    form = pfFormFromRule(r);
    formOpen = true;
    formOrig = pfFormSnap(form);
  }
  function closeForm() {
    formOpen = false;
    editId = null;
    formOrig = '';
  }

  async function executeSave(payload: PfPayload): Promise<boolean> {
    busy = true;
    try {
      const id = editId;
      return await savePfRun(
        payload,
        id ? { id, enabled: rules.find((x) => x.id === id)?.enabled ?? true } : null,
        deviceName(clients, payload.destIp),
        () => {
          pfReviewOpen = false;
          pfPendingPayload = null;
          closeForm();
        },
        load
      );
    } finally {
      busy = false;
    }
  }

  async function save(skipReview = false): Promise<boolean> {
    const bad = pfFormProblem(form);
    if (bad) {
      toast(bad, 'error');
      return false;
    }
    const payload = pfPayload(form);
    if (skipReview) return executeSave(payload);
    const prev = editId ? rules.find((x) => x.id === editId) : null;
    pfPendingPayload = payload;
    pfReviewDiffs = buildReviewDiffs(prev, payload, clients);
    pfReviewOpen = true;
    return false;
  }
  onDestroy(
    registerUnsavedGuard({
      label: 'Port Forwarding rule',
      isDirty: () => !$session.readOnly && formOpen && Boolean(formOrig && pfFormSnap(form) !== formOrig),
      save: () => save(true),
      discard: closeForm
    })
  );

  async function toggle(r: PortFwd) {
    busy = true;
    const want = !r.enabled;
    r.enabled = want;
    try {
      if (!(await togglePfRun($state.snapshot(r), load))) r.enabled = !want;
    } finally {
      busy = false;
    }
  }
  async function confirmRemove() {
    if (!removeTarget) return;
    const tgt = removeTarget;
    busy = true;
    try {
      await removePfRun(
        tgt.id,
        () => {
          removeTarget = null;
        },
        load
      );
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('portForwarding.letPeopleOnTheInternet', 'Let people on the internet reach a game server, camera, or app in your home.')}</p>
  </div>
  {#if !$session.readOnly}
    <button class="btn primary" onclick={() => (formOpen ? (formOpen = false) : openNew())}>{tr('portForwarding.openAccess', '+ Open access')}</button>
  {/if}
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:10px">
      <div class="skel" style="height:46px"></div>
      <div class="skel" style="height:46px"></div>
    </div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  {#if formOpen}
    <PfFormPanel
      bind:form
      editing={Boolean(editId)}
      {clients}
      {busy}
      onSave={() => void save(false)}
      onCancel={() => (formOpen = false)}
    />
  {/if}

  <PfRuleList
    {rules}
    {wanIp}
    {clients}
    {busy}
    onToggle={(r) => void toggle(r)}
    onEdit={openEdit}
    onRemove={(r) => (removeTarget = r)}
  />
  <details class="adv" style="max-width:860px">
    <summary>{tr('common.advancedDetails', 'Advanced details')}</summary>
    <div class="advb">
      {tr('portForwarding.eachEntryIsA', 'Each entry is a')} <span class="mono">{tr('portForwarding.configRedirect', 'config redirect')}</span> {tr('portForwarding.dnatIn', '(DNAT) in')} <span class="mono">/etc/config/firewall</span>
      {tr('portForwarding.mapping', 'mapping')} <span class="mono">src_dport</span> {tr('common.to', 'to')} <span class="mono">dest_ip:dest_port</span>.
    </div>
  </details>
  <LuciMap maxWidth="860px" rows={PF_LUCI_ROWS} />
{/if}

<Modal
  open={pfReviewOpen}
  title={editId ? tr('portForwarding.reviewPortForwardChanges', 'Review port forward changes') : tr('portForwarding.reviewNewPortForward', 'Review new port forward')}
  confirmLabel={tr('portForwarding.applyWithRollbackTimer', 'Apply with rollback timer')}
  {busy}
  onConfirm={async () => {
    if (pfPendingPayload) await executeSave($state.snapshot(pfPendingPayload));
  }}
  onCancel={() => {
    pfReviewOpen = false;
    pfPendingPayload = null;
  }}
>
  <div class="ro-box" style="width:100%;margin-bottom:10px">
    {#each pfReviewDiffs as d (d.label)}
      <div class="ro-row">
        <span class="ro-tag">{d.label}</span>
        <span class="ro-val mono">{d.before} → {d.after}</span>
      </div>
    {/each}
  </div>
  <p class="hint" style="margin:0">{tr('portForwarding.appliedWithA90Second', 'Applied with a 90-second auto-rollback timer so firewall mistakes revert safely.')}</p>
</Modal>

<Modal
  open={!!removeTarget}
  title={tr('portForwarding.deletePortForward', 'Delete port forward?')}
  message={removeTarget
    ? `Delete "${pfRuleTitle(removeTarget, clients)}" (${removeTarget.port} → ${removeTarget.destIp})?`
    : ''}
  confirmLabel={tr('portForwarding.deleteRule', 'Delete rule')}
  danger={true}
  {busy}
  onConfirm={confirmRemove}
  onCancel={() => {
    removeTarget = null;
  }}
/>
