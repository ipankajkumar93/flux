<script lang="ts">
  import Facts from '../components/Facts.svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onDestroy } from 'svelte';
  import Modal from '../components/Modal.svelte';
  import Notice from '../components/Notice.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import PfFormPanel from '../components/portForward/PfForm.svelte';
  import PfRuleList from '../components/portForward/PfRuleList.svelte';
  import { loadForwardContext, loadPortForwards, type ForwardContext, type PortFwd } from '../lib/firewall';
  import { routerPortLabel, routerPortTaken } from '../lib/dmzRules';
  import { getWan, getClients, type Client } from '../lib/net';
  import {
    PF_LUCI_ROWS,
    deviceName,
    newPfForm,
    pfFormFromRule,
    pfFormProblem,
    pfFormSnap,
    pfPayload,
    pfPortClash,
    pfUpnpClash,
    pfReviewDiffs as buildReviewDiffs,
    pfRuleTitle,
    type DiffRow,
    type PfForm,
    type PfPayload
  } from '../lib/portForwardView';
  import { removePfRun, repairPfOrderRun, savePfRun, togglePfRun } from '../lib/portForwardRun';
  import { loadUpnp, type UpnpLease } from '../lib/upnp';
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
  /** Another active forward on the same port, named in the review. A paused rule being edited clashes with nothing. */
  const pfClash = $derived(
    pfPendingPayload && (rules.find((x) => x.id === editId)?.enabled ?? true)
      ? pfPortClash(rules, pfPendingPayload, editId)
      : null
  );
  let context = $state<ForwardContext>({ dead: [], routerPorts: [], lost: [] });
  const deadNames = $derived(
    rules
      .filter((r) => context.dead.includes(r.id))
      .map((r) => pfRuleTitle(r, clients))
      .join(', ')
  );
  /** A port the router itself has open to the internet, e.g. its VPN server: this forward would take it over. */
  const pfTaken = $derived(
    pfPendingPayload ? routerPortTaken(context.routerPorts, pfPendingPayload.port, pfPendingPayload.proto) : null
  );
  let leases = $state<UpnpLease[]>([]);
  /** A port that a program has open through UPnP right now. */
  const pfUpnp = $derived(pfPendingPayload ? pfUpnpClash(leases, pfPendingPayload) : null);
  let removeTarget = $state<PortFwd | null>(null);

  let form = $state<PfForm>(newPfForm());
  let formOrig = $state('');

  async function load() {
    loading = true;
    try {
      const [r, x, w, c] = await Promise.all([
        loadPortForwards(),
        loadForwardContext(),
        getWan().catch(() => ({ ipv4: null })),
        getClients().catch(() => [])
      ]);
      rules = r;
      context = x;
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
    // Read now: programs open and close ports at any time. Without an answer the forward is still possible.
    leases = (await loadUpnp().catch(() => null))?.leases ?? [];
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
  async function repairOrder() {
    busy = true;
    try {
      await repairPfOrderRun(load);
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
    <h1>{$pageMeta.title}</h1>
    <p>{tr('portForwarding.letPeopleOnTheInternet', 'Let people on the internet reach a game server, camera, or app in your home.')}</p>
  </div>
  {#if !$session.readOnly}
    <button class="btn primary" onclick={() => (formOpen ? (formOpen = false) : openNew())}>{tr('portForwarding.openAccess', '+ Open access')}</button>
  {/if}
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-10">
      <div class="skel u-h-46"></div>
      <div class="skel u-h-46"></div>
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

  {#if deadNames}
    <Notice class="u-mb-14">
      <b>{tr('portForwarding.behindDmz', 'The DMZ takes these ports first: {names}.', { names: deadNames })}</b>
      {tr('portForwarding.behindDmzWhy', 'They do not work, because the DMZ comes before them in the firewall.')}
      {#snippet action()}
        {#if !$session.readOnly}
          <button class="btn sm" type="button" disabled={busy} onclick={repairOrder}>{tr('portForwarding.putDmzLast', 'Put the DMZ last')}</button>
        {/if}
      {/snippet}
    </Notice>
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
  <details class="adv u-max-w-860">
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
  <Facts wide class="u-mb-10">
    {#each pfReviewDiffs as d (d.label)}
      <dt>{d.label}</dt>
      <dd><span class="was">{d.before}</span> → {d.after}</dd>
    {/each}
  </Facts>
  {#if pfClash}
    <Notice class="u-mb-10">
      <b>{tr('portForwarding.portAlreadyUsed', 'Port {port} is already forwarded.', { port: pfClash.port })}</b>
      {tr('portForwarding.portAlreadyUsedBy', '"{name}" sends it to {ip}. Only one of the two forwards will work.', {
        name: pfRuleTitle(pfClash, clients),
        ip: pfClash.destIp
      })}
    </Notice>
  {/if}
  {#if pfTaken}
    <Notice class="u-mb-10">
      <b>{tr('portForwarding.portIsRouters', 'The router itself uses this port: {name}.', { name: routerPortLabel(pfTaken) })}</b>
      {tr('portForwarding.portIsRoutersWhy', 'With this forward it is no longer reachable from the internet.')}
    </Notice>
  {/if}
  {#if pfUpnp}
    <Notice class="u-mb-10">
      <b>{tr('portForwarding.portOpenByUpnp', 'A program on {ip} has port {port} open through UPnP.', { ip: pfUpnp.intIp, port: pfUpnp.extPort })}</b>
      {tr('portForwarding.portOpenByUpnpWhy', 'With this forward the port leads to the device you chose instead.')}
    </Notice>
  {/if}
  <p class="hint u-m-0">{tr('portForwarding.appliedWithA90Second', 'Applied with a 90-second auto-rollback timer so firewall mistakes revert safely.')}</p>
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
