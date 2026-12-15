<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import SegmentMigrationModal from '../components/SegmentMigrationModal.svelte';
  import SegmentPortMap from '../components/SegmentPortMap.svelte';
  import SegmentWizard from '../components/SegmentWizard.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    applyWithRollback, discardSegmentStagedChanges, ensureNoOtherStagedChanges, loadSegmentsSnapshot, stageUciOps,
    type SegmentsSnapshot
  } from '../lib/segments';
  import {
    buildSegmentDeleteOps, collectOwnedSections,
    type Segment, type SegmentPreset
  } from '../lib/segmentsModel';
  import { buildDisableVlanModeOps, buildOrphanPortsReturnOps, buildReturnPortsOps, buildSegmentVlanAndPortOps, findOrphanPorts } from '../lib/vlanAdapters';
  import { buildSegmentWriteOps } from '../lib/segmentsModel';
  import { session } from '../lib/stores';
  import { maskToPrefix } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { t } from '../lib/i18n';

  let snap = $state<SegmentsSnapshot | null>(null);
  let loading = $state(true);
  let err = $state('');

  let wizardOpen = $state(false);
  let editingSeg = $state<Segment | null>(null);
  let initialPreset = $state<SegmentPreset>('iot');

  let migrateOpen = $state(false);
  let disableVlanOpen = $state(false);
  let disableVlanBusy = $state(false);
  let deleteTarget = $state<Segment | null>(null);
  let deleteBusy = $state(false);
  let expandedHosts = $state<Record<string, boolean>>({});

  let canDisableVlanMode = $derived(
    Boolean(snap && !snap.segments.length && buildDisableVlanModeOps(snap.inventory).length > 0)
  );

  const QUICK_TEMPLATES: { key: SegmentPreset; title: string; tag: string; blurb: string; icon: string; tone: string }[] = [
    { key: 'guest', title: 'Guest', tag: 'VLAN 10', blurb: 'Internet only · isolated', icon: 'i-guest', tone: 'tone-good' },
    { key: 'iot', title: 'IoT', tag: 'VLAN 20', blurb: 'Smart home · one-way LAN', icon: 'i-cpu', tone: 'tone-warn' },
    { key: 'kids', title: 'Kids', tag: 'VLAN 30', blurb: 'Safe internet · isolated', icon: 'i-kids', tone: 'tone-violet' },
    { key: 'cameras', title: 'Cameras', tag: 'VLAN 40', blurb: 'No internet · local only', icon: 'i-eye', tone: 'tone-crit' },
    { key: 'servers', title: 'Servers', tag: 'VLAN 50', blurb: 'Homelab · NAS access', icon: 'i-services', tone: 'tone-cyan' },
    { key: 'custom', title: 'Custom', tag: 'Flexible', blurb: 'Custom IP, Wi-Fi & ports', icon: 'i-lan', tone: '' }
  ];

  async function refresh() {
    loading = true;
    err = '';
    try {
      snap = await loadSegmentsSnapshot();
    } catch (e: any) {
      err = e?.message || 'Could not load network segments.';
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void refresh();
  });

  function openCreate(preset: SegmentPreset = 'iot') {
    editingSeg = null;
    initialPreset = preset;
    wizardOpen = true;
  }

  function openEdit(seg: Segment) {
    editingSeg = seg;
    wizardOpen = true;
  }

  function policySummary(seg: Segment): string {
    if (seg.interSegment === 'full') return 'Two-way LAN';
    if (seg.interSegment === 'lan_to_seg') return 'One-way LAN';
    return 'Isolated';
  }

  function assignedPortTags(seg: Segment): string[] {
    return Object.entries(seg.ports)
      .filter(([, m]) => m !== 'off')
      .map(([p, m]) => `${p.toUpperCase()} (${m === 'tagged' ? 'Trunk' : 'Direct'})`);
  }

  let repairingSlug = $state('');
  let returningPorts = $state(false);
  const orphanPorts = $derived(snap ? findOrphanPorts(snap.inventory) : []);

  /** Put ports that belong to no network back on the main LAN (rollback-protected). */
  async function returnOrphanPorts() {
    if (!snap || returningPorts) return;
    returningPorts = true;
    let staged = false;
    try {
      await ensureNoOtherStagedChanges();
      // Re-read so the port lists are current, not the page-open snapshot (C-48).
      const fresh = await loadSegmentsSnapshot();
      const ops = buildOrphanPortsReturnOps(fresh.inventory, fresh.mgmtVlanId ?? null);
      if (!ops.length) { toast.error('Could not find the main LAN VLAN to return these ports to.'); return; }
      staged = true;
      await stageUciOps(ops);
      await applyWithRollback('Return unused ports to Main LAN', 60, {
        onKeep: () => { void refresh(); },
        onRevert: () => { toast.warn('Port change reverted automatically.'); void refresh(); }
      });
    } catch (e: any) {
      if (staged) await discardSegmentStagedChanges();
      toast.error(e?.message || 'Could not return the ports to the main LAN.');
    } finally {
      returningPorts = false;
    }
  }

  /** Rewrite a broken segment exactly as it is (fixes invalid zone names / missing bridge). */
  async function repairSegment(seg: Segment) {
    if (!snap || repairingSlug) return;
    repairingSlug = seg.slug;
    let staged = false;
    try {
      await ensureNoOtherStagedChanges();
      // Re-read so the rewrite starts from the router's current state (C-48).
      const fresh = await loadSegmentsSnapshot();
      const cur = fresh.segments.find((x) => x.slug === seg.slug);
      if (!cur) throw new Error(t('segments.gone', { name: seg.name }, '{name} no longer exists on the router.'));
      const vlanOps = buildSegmentVlanAndPortOps(cur.slug, cur.vlanId, cur.ports, fresh.inventory, fresh.mgmtVlanId ?? null);
      staged = true;
      await stageUciOps(buildSegmentWriteOps(cur, fresh.uci, vlanOps, fresh.inventory.vlanNetdev));
      await applyWithRollback(`Repair ${seg.name}`, 60, {
        onKeep: () => { void refresh(); },
        onRevert: () => { toast.warn('Repair reverted automatically.'); void refresh(); }
      });
    } catch (e: any) {
      if (staged) await discardSegmentStagedChanges();
      toast.error(e?.message || 'Could not repair this network.');
    } finally {
      repairingSlug = '';
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || !snap) return;
    deleteBusy = true;
    let staged = false;
    try {
      await ensureNoOtherStagedChanges();
      // Re-read so the port lists are current, not the page-open snapshot (C-48).
      const fresh = await loadSegmentsSnapshot();
      // Delete the segment AND give its untagged ports back to the main LAN (else they end up in
      // no VLAN at all and stop working).
      const ops = [
        ...buildReturnPortsOps(deleteTarget.slug, fresh.inventory, fresh.mgmtVlanId),
        ...buildSegmentDeleteOps(deleteTarget.slug, fresh.uci)
      ];
      staged = true;
      await stageUciOps(ops);
      await applyWithRollback(`Remove ${deleteTarget.name} network`, 60, {
        onKeep: () => { void refresh(); },
        onRevert: () => { toast.warn('Segment removal reverted automatically.'); void refresh(); }
      });
      toast.info(`Removing ${deleteTarget.name} — confirming connectivity…`);
      deleteTarget = null;
      await refresh();
    } catch (e: any) {
      if (staged) await discardSegmentStagedChanges();
      toast.error(e?.message || 'Failed to delete network segment.');
    } finally {
      deleteBusy = false;
    }
  }

  async function confirmDisableVlan() {
    if (!snap) return;
    const ops = buildDisableVlanModeOps(snap.inventory);
    if (!ops.length) {
      disableVlanOpen = false;
      return;
    }
    disableVlanBusy = true;
    let staged = false;
    try {
      await ensureNoOtherStagedChanges();
      staged = true;
      await stageUciOps(ops);
      await applyWithRollback('Disable VLAN mode', 60, {
        onKeep: () => { void refresh(); },
        onRevert: () => {
          toast.warn('VLAN mode disable reverted automatically.');
          void refresh();
        }
      });
      toast.info('Reverting to flat bridge — confirming connectivity…');
      disableVlanOpen = false;
      await refresh();
    } catch (e: any) {
      if (staged) await discardSegmentStagedChanges();
      toast.error(e?.message || 'Failed to disable VLAN mode.');
    } finally {
      disableVlanBusy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Isolated Wi-Fi and wired networks with separate IPs, DHCP, and firewall rules.</p>
  </div>
  <div class="seg-head-actions">
    {#if snap && snap.inventory.model !== 'none' && !snap.inventory.needsVlanMigration}
      <span class="seg-pill good" title="Switch VLAN filtering is enabled">
        VLAN Mode: Active{snap.mgmtVlanId ? ` (VLAN ${snap.mgmtVlanId})` : ''}
      </span>
    {/if}
    <button type="button" class="btn primary" disabled={!snap || $session.readOnly} onclick={() => openCreate('iot')}>
      + New Segment
    </button>
  </div>
</div>

{#if err}
  <div class="top-banner banner-crit" role="alert">
    <Icon name="i-err" size={18} />
    <span>{err}</span>
    <button type="button" class="btn sm" onclick={() => void refresh()}>Retry</button>
  </div>
{/if}

{#if loading && !snap}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:40px"></div><div class="skel" style="height:140px"></div></div></div>
{:else if snap}
  {#each snap.warnings as w}
    <div class="top-banner banner-warn">
      <Icon name="i-warn" size={18} />
      <span>{w}</span>
    </div>
  {/each}

  {#if snap.hasStagedVlanMigration}
    <div class="top-banner banner-warn">
      <Icon name="i-warn" size={18} />
      <span>Unapplied VLAN mode changes are staged in UCI <code>network</code> alongside other edits.</span>
      <button
        type="button"
        class="btn sm"
        onclick={async () => { await discardSegmentStagedChanges(); await refresh(); }}
      >
        Revert Staged
      </button>
    </div>
  {/if}

  {#if snap.inventory.needsVlanMigration}
    <div class="top-banner banner-warn">
      <Icon name="i-warn" size={18} />
      <span>
        <b>Switch ports need VLAN mode enabled</b> ({snap.inventory.bridgeDevice} -> VLAN 1) before assigning wired ports. Wi-Fi segments work immediately.
      </span>
      <button type="button" class="btn sm primary" disabled={$session.readOnly} onclick={() => migrateOpen = true}>
        Enable VLAN Mode
      </button>
    </div>
  {/if}

  {#if !snap.segments.length}
    <div class="panel seg-gap">
      <div class="panel-h">
        <h2>Quick Templates</h2>
        <span class="sub">Pick a starting point</span>
      </div>
      <div class="panel-b">
        <div class="seg-presets">
          {#each QUICK_TEMPLATES as t}
            <button type="button" class="seg-preset-btn" disabled={$session.readOnly} onclick={() => openCreate(t.key)}>
              <div class="seg-preset-top">
                <div class="seg-preset-lbl">
                  <span class="hcard-ic {t.tone}" aria-hidden="true"><Icon name={t.icon} size={17} /></span>
                  <strong>{t.title}</strong>
                </div>
                <span class="seg-tag">{t.tag}</span>
              </div>
              <span>{t.blurb}</span>
            </button>
          {/each}
        </div>
      </div>
    </div>
  {:else}
    <div class="seg-cards seg-gap">
      {#each snap.segments as seg}
        {@const hosts = snap.devicesBySeg[seg.slug] ?? []}
        {@const ports = assignedPortTags(seg)}
        <div class="panel">
          <div class="panel-h seg-card-h">
            <div class="seg-title-wrap">
              <h2>{seg.name}</h2>
              <div class="seg-pills">
                {#if seg.vlanId !== null}
                  <span class="seg-pill vlan">VLAN {seg.vlanId}</span>
                {:else}
                  <span class="seg-pill">Wi-Fi Only</span>
                {/if}
                <span class="seg-pill" class:good={seg.internetAccess} class:warn={!seg.internetAccess}>
                  {seg.internetAccess ? 'Internet' : 'Local Only'}
                </span>
                <span class="seg-pill">{policySummary(seg)}</span>
              </div>
            </div>
            {#if !$session.readOnly}
              <div class="seg-card-actions">
                <button type="button" class="btn sm" onclick={() => openEdit(seg)}>Edit</button>
                <button type="button" class="btn sm danger" onclick={() => deleteTarget = seg}>Delete</button>
              </div>
            {/if}
          </div>

          {#if seg.needsRepair}
            <div class="top-banner banner-crit seg-repair" role="alert">
              <span><b>Not working:</b> {seg.needsRepair}</span>
              {#if !$session.readOnly}
                <button type="button" class="btn sm" disabled={repairingSlug !== ''} onclick={() => { void repairSegment(seg); }}>
                  {repairingSlug === seg.slug ? 'Repairing…' : 'Repair'}
                </button>
              {/if}
            </div>
          {/if}

          <div class="panel-b seg-card-b">
            <div class="seg-meta-grid">
              <div class="seg-meta-box">
                <span class="seg-k">Subnet</span>
                <span class="mono">{seg.gatewayIp}/{maskToPrefix(seg.netmask)}</span>
                <small class="muted">{seg.dhcpEnabled ? `DHCP .${seg.dhcpStart}–.${seg.dhcpStart + seg.dhcpLimit - 1}` : 'DHCP Off'}</small>
              </div>

              <div class="seg-meta-box">
                <span class="seg-k">Wi-Fi</span>
                {#if seg.ssids.length}
                  <div class="seg-chips">
                    {#each seg.ssids as w}
                      <span class="chip">{w.ssid}</span>
                    {/each}
                  </div>
                {:else}
                  <span class="muted">Wired only</span>
                {/if}
              </div>

              <div class="seg-meta-box">
                <span class="seg-k">Ports</span>
                {#if ports.length}
                  <div class="seg-chips">
                    {#each ports as pt}<span class="chip">{pt}</span>{/each}
                  </div>
                {:else}
                  <span class="muted">None</span>
                {/if}
              </div>

              <div class="seg-meta-box">
                <span class="seg-k">Devices</span>
                {#if hosts.length}
                  <button
                    type="button"
                    class="btn sm"
                    style="width:max-content"
                    onclick={() => expandedHosts[seg.slug] = !expandedHosts[seg.slug]}
                  >
                    {hosts.length} online {expandedHosts[seg.slug] ? '▲' : '▼'}
                  </button>
                {:else}
                  <span class="muted">0 online</span>
                {/if}
              </div>
            </div>

            {#if expandedHosts[seg.slug] && hosts.length}
              <div class="seg-hosts-list">
                {#each hosts as h}
                  <div class="seg-host-row">
                    <strong>{h.name}</strong>
                    <code>{h.ip}</code>
                    <span class="muted">{h.mac}</span>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}

  {#if snap.inventory.model !== 'none'}
    <div class="panel">
      <div class="panel-h">
        <h2>Physical Ports</h2>
        <div class="seg-port-head-r">
          <span class="seg-pill" class:good={!snap.inventory.needsVlanMigration} class:warn={snap.inventory.needsVlanMigration}>
            {snap.inventory.needsVlanMigration
              ? `${snap.inventory.model.toUpperCase()} · ${snap.inventory.mainLanDevice} · VLAN Mode Off`
              : `${snap.inventory.model.toUpperCase()} · ${snap.inventory.mainLanDevice} · VLAN Mode Active${snap.mgmtVlanId ? ` (VLAN ${snap.mgmtVlanId})` : ''}`}
          </span>
          {#if canDisableVlanMode}
            <button type="button" class="btn sm" disabled={$session.readOnly} onclick={() => disableVlanOpen = true}>
              {snap.inventory.needsVlanMigration ? `Reset to ${snap.inventory.bridgeDevice}` : 'Disable VLAN Mode'}
            </button>
          {/if}
        </div>
      </div>
      <div class="panel-b" style="padding:14px 20px">
        {#if orphanPorts.length}
          <div class="top-banner banner-warn" role="alert" style="margin:0 0 12px;flex-wrap:wrap;gap:10px">
            <span style="flex:1 1 240px"><b>{orphanPorts.map((p) => p.toUpperCase()).join(', ')} {orphanPorts.length === 1 ? 'is' : 'are'} not on any network.</b> Devices plugged in there get no connection.</span>
            {#if !$session.readOnly}
              <button type="button" class="btn sm primary" disabled={returningPorts} onclick={() => { void returnOrphanPorts(); }}>
                {returningPorts ? 'Applying…' : 'Return to Main LAN'}
              </button>
            {/if}
          </div>
        {/if}
        <SegmentPortMap
          mode="matrix"
          inventory={snap.inventory}
          segments={snap.segments}
          portStates={snap.portStates}
          mgmtVlanId={snap.mgmtVlanId}
          mgmtUntaggedPorts={snap.mgmtUntaggedPorts}
        />
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="none" rows={[
    { what: 'Segment bridge VLANs, subnet interfaces & DHCP pools', luci: 'Network → Interfaces & Interfaces → Devices → br-lan → Bridge VLAN filtering', config: '/etc/config/network · /etc/config/dhcp' },
    { what: 'Segment Wi-Fi SSIDs & firewall zones / isolation rules', luci: 'Network → Wireless & Network → Firewall → General Settings (Zones) / Traffic Rules', config: '/etc/config/wireless · /etc/config/firewall' }
  ]} />
{/if}

{#if snap && wizardOpen}
  <SegmentWizard
    open={wizardOpen}
    snapshot={snap}
    editing={editingSeg}
    {initialPreset}
    onSaved={() => {
      wizardOpen = false;
      void refresh();
    }}
    onClose={() => { wizardOpen = false; }}
  />
{/if}

{#if snap}
  <SegmentMigrationModal
    open={migrateOpen}
    inventory={snap.inventory}
    onDone={() => {
      migrateOpen = false;
      void refresh();
    }}
    onCancel={() => { migrateOpen = false; }}
  />
{/if}

<Modal
  open={disableVlanOpen}
  title="Disable VLAN Mode on {snap?.inventory.bridgeDevice ?? 'br-lan'}"
  confirmLabel="Disable with 60s Rollback"
  danger
  busy={disableVlanBusy}
  onConfirm={() => { void confirmDisableVlan(); }}
  onCancel={() => { disableVlanOpen = false; }}
>
  {#if snap}
    <div class="seg-del-body">
      <p style="margin:0">
        Your router currently has <code>{snap.inventory.mainLanIface}</code> set to
        <code>{snap.inventory.mainLanDevice}</code>
        {#if snap.inventory.vlanRows.length}
          and switch section <code>{snap.inventory.vlanRows.map((r) => `${r.sectionId} (VLAN ${r.vlan})`).join(', ')}</code>
        {/if}.
      </p>
      <p class="muted" style="margin:0">
        Disabling VLAN mode switches <code>{snap.inventory.mainLanIface}</code> back to flat
        <code>{snap.inventory.bridgeDevice}</code> with a 60-second auto-rollback guard.
      </p>
    </div>
  {/if}
</Modal>

<Modal
  open={deleteTarget !== null}
  title="Delete Network Segment?"
  confirmLabel="Delete & Apply (60s Rollback)"
  danger
  busy={deleteBusy}
  onConfirm={() => { void confirmDelete(); }}
  onCancel={() => { deleteTarget = null; }}
>
  {#if deleteTarget && snap}
    {@const owned = collectOwnedSections(deleteTarget.slug, snap.uci)}
    {@const hostCount = (snap.devicesBySeg[deleteTarget.slug] ?? []).length}
    <div class="seg-del-body">
      <p style="margin:0">
        Remove <strong>{deleteTarget.name}</strong>
        ({deleteTarget.vlanId !== null ? `VLAN ${deleteTarget.vlanId}, ` : ''}{deleteTarget.gatewayIp})?
      </p>
      {#if hostCount > 0}
        <div class="top-banner banner-warn" style="margin:0">
          <Icon name="i-warn" size={17} />
          <span><strong>{hostCount}</strong> connected device{hostCount === 1 ? '' : 's'} will disconnect.</span>
        </div>
      {/if}
      <div class="seg-del-secs">
        <div class="muted">Sections removed:</div>
        <ul>
          {#each Object.entries(owned) as [cfg, ids]}
            {#if ids.length}
              <li><code>{cfg}</code>: {ids.join(', ')}</li>
            {/if}
          {/each}
        </ul>
      </div>
    </div>
  {/if}
</Modal>

<style>
  .seg-repair { margin: 0 16px 12px; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
  .seg-gap { margin-bottom: 18px; }
  .seg-head-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .seg-port-head-r { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .seg-presets {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(210px, 100%), 1fr));
    gap: 10px;
  }
  .seg-preset-btn {
    text-align: left;
    padding: 13px 15px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--ink);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font: inherit;
    transition: .15s;
  }
  .seg-preset-btn:hover { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); background: var(--hover-bg); }
  .seg-preset-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .seg-preset-lbl { display: flex; align-items: center; gap: 10px; }
  .seg-preset-lbl .hcard-ic { width: 32px; height: 32px; border-radius: 9px; }
  .seg-preset-top strong { font-size: 15px; }
  .seg-tag {
    font-size: 11.5px;
    font-weight: 700;
    font-family: var(--font-body);
    color: var(--accent-deep);
    background: var(--accent-soft);
    padding: 2px 7px;
    border-radius: 999px;
  }
  :global(:root[data-theme="dark"]) .seg-tag { color: var(--accent-text); }
  .seg-preset-btn > span { font-size: 13px; color: var(--muted); }

  .seg-cards { display: flex; flex-direction: column; gap: 14px; }
  .seg-card-h { flex-wrap: wrap; gap: 10px; }
  .seg-title-wrap { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; flex: 1; }
  .seg-pills { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .seg-card-actions { display: flex; gap: 8px; }
  .seg-card-b { display: flex; flex-direction: column; gap: 12px; }
  .seg-pill {
    font-size: 12px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    color: var(--ink-dim);
  }
  .seg-pill.vlan { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); color: var(--accent-deep); }
  :global(:root[data-theme="dark"]) .seg-pill.vlan { color: var(--accent-text); }
  .seg-pill.good { border-color: color-mix(in srgb, var(--good) 45%, var(--line)); color: var(--good); }
  .seg-pill.warn { border-color: color-mix(in srgb, var(--warn) 45%, var(--line)); color: var(--warn); }

  .seg-meta-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 12px;
  }
  .seg-meta-box { display: flex; flex-direction: column; gap: 4px; font-size: 13.5px; }
  .seg-k { font-size: 11.5px; text-transform: uppercase; letter-spacing: .5px; color: var(--muted); font-weight: 700; }
  .seg-chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .seg-hosts-list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 6px;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    font-size: 12px;
  }
  .seg-host-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .seg-del-body { display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
  .seg-del-secs ul { margin: 4px 0 0; padding-left: 18px; font-size: 12px; color: var(--ink-dim); }
</style>
