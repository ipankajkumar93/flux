<script lang="ts">
  import { DEFAULT_NETMASK, EXAMPLE } from '../lib/defaults';
  import Help from './Help.svelte';
  import Icon from './Icon.svelte';
  import PasswordInput from './PasswordInput.svelte';
  import SegmentPortMap from './SegmentPortMap.svelte';
  import TagInput from './TagInput.svelte';
  import {
    applyWithRollback, discardSegmentStagedChanges, ensureNoOtherStagedChanges, loadSegmentsSnapshot, previewStagedChanges, stageUciOps,
    type SegmentsSnapshot
  } from '../lib/segments';
  import {
    PRESET_DEFAULTS, SEGMENT_NAME_MAX, WIFI_ENC_LABELS, buildSegmentWriteOps, collectOwnedSections,
    segVlanSection, suggestFreeSubnet, suggestFreeVlan, toSlug, validateSegment,
    type InterSegmentPolicy, type PortMode, type Segment, type SegmentPreset, type SegmentSsid
  } from '../lib/segmentsModel';
  import { buildSegmentVlanAndPortOps } from '../lib/vlanAdapters';
  import { isIpv4, isIpv6, maskToPrefix, passwordProblem } from '../lib/validate';
  import type { DiffLine } from '../lib/uciTx';
  import { toast } from '../lib/toast';
  import { portal } from '../lib/uiMotion';

  interface Props {
    open: boolean;
    snapshot: SegmentsSnapshot;
    editing: Segment | null;
    initialPreset?: SegmentPreset;
    onSaved: () => void;
    onClose: () => void;
  }

  let { open, snapshot, editing, initialPreset = 'iot', onSaved, onClose }: Props = $props();

  // 3 steps: what it is for → how devices connect (advanced network/access settings collapsed,
  // auto-filled from the purpose) → review & apply with rollback.
  const STEPS = ['Purpose', 'Connect', 'Review'] as const;

  const PRESET_VISUAL: Record<SegmentPreset, { icon: string; tone: string }> = {
    guest: { icon: 'i-guest', tone: 'tone-good' },
    iot: { icon: 'i-cpu', tone: 'tone-warn' },
    kids: { icon: 'i-kids', tone: 'tone-violet' },
    cameras: { icon: 'i-eye', tone: 'tone-crit' },
    servers: { icon: 'i-services', tone: 'tone-cyan' },
    custom: { icon: 'i-lan', tone: '' }
  };

  let step = $state(0);
  let form = $state<Segment>(makeInitial(null, 'iot'));
  let slugEdited = $state(false);
  let busy = $state(false);
  let showTech = $state(false);
  let stagedPreview = $state(false);
  let diffLines = $state<DiffLine[]>([]);

  function makeInitial(ed: Segment | null, preset: SegmentPreset): Segment {
    if (ed) {
      return {
        ...ed,
        ssids: ed.ssids.map((s) => ({ ...s, radios: [...s.radios] })),
        ports: { ...ed.ports }
      };
    }
    const p = PRESET_DEFAULTS[preset];
    const usedVlans = snapshot.inventory.vlanRows.map((v) => v.vlan);
    const hasSwitch = snapshot.inventory.model !== 'none' && !snapshot.inventory.needsVlanMigration;
    const vlanId = hasSwitch ? suggestFreeVlan(usedVlans, p.suggestedVlan) : null;
    const oct = vlanId ? Math.min(250, vlanId) : 10;
    const gw = suggestFreeSubnet(snapshot.uci, oct, snapshot.ifaceDump);
    const defaultSsid = preset === 'cameras' || preset === 'servers' ? [] : [{
      ssid: `Home-${p.label}`,
      encryption: preset === 'iot' ? ('psk2' as const) : ('sae-mixed' as const),
      key: '',
      radios: snapshot.radios.map((r) => r.id).slice(0, 2),
      hidden: false,
      isolate: p.wifiIsolate,
      ieee80211w: '1' as const
    }];
    return {
      slug: toSlug(p.label),
      name: p.label,
      preset,
      vlanId,
      gatewayIp: gw,
      netmask: DEFAULT_NETMASK,
      dhcpEnabled: true,
      dhcpStart: 100,
      dhcpLimit: 150,
      dhcpLeasetime: '12h',
      dhcpDns: '',
      internetAccess: p.internetAccess,
      interSegment: p.interSegment,
      routerAdmin: p.routerAdmin,
      wifiIsolate: p.wifiIsolate,
      ssids: defaultSsid,
      ports: {}
    };
  }

  $effect(() => {
    if (open) {
      step = 0;
      form = makeInitial(editing, initialPreset);
      slugEdited = Boolean(editing);
      showTech = false;
      stagedPreview = false;
      diffLines = [];
    }
  });

  function pickPreset(preset: SegmentPreset) {
    if (editing) return;
    const p = PRESET_DEFAULTS[preset];
    const usedVlans = snapshot.inventory.vlanRows.map((v) => v.vlan);
    const hasSwitch = snapshot.inventory.model !== 'none' && !snapshot.inventory.needsVlanMigration;
    const vlanId = hasSwitch ? suggestFreeVlan(usedVlans, p.suggestedVlan) : null;
    form.preset = preset;
    form.name = p.label;
    if (!slugEdited) form.slug = toSlug(p.label);
    form.vlanId = vlanId;
    form.gatewayIp = suggestFreeSubnet(snapshot.uci, vlanId ?? p.suggestedVlan, snapshot.ifaceDump);
    form.internetAccess = p.internetAccess;
    form.interSegment = p.interSegment;
    form.routerAdmin = p.routerAdmin;
    form.wifiIsolate = p.wifiIsolate;
  }

  function onNameInput(val: string) {
    // maxlength already stops typing; slice also covers paste and programmatic input.
    form.name = val.slice(0, SEGMENT_NAME_MAX);
    if (!editing && !slugEdited) form.slug = toSlug(form.name);
  }

  function addSsid() {
    const newSsid: SegmentSsid = {
      ssid: `${form.name || 'Network'}-${form.ssids.length + 1}`,
      encryption: 'sae-mixed',
      key: '',
      radios: snapshot.radios.slice(0, 1).map((r) => r.id),
      hidden: false,
      isolate: form.wifiIsolate,
      ieee80211w: '1'
    };
    form.ssids = [...form.ssids, newSsid];
  }

  function removeSsid(idx: number) {
    form.ssids = form.ssids.filter((_, i) => i !== idx);
  }

  function toggleRadio(ssidIdx: number, radioId: string) {
    const target = form.ssids[ssidIdx];
    if (!target) return;
    const has = target.radios.includes(radioId);
    const next = has ? target.radios.filter((r) => r !== radioId) : [...target.radios, radioId];
    form.ssids = form.ssids.map((s, i) => (i === ssidIdx ? { ...s, radios: next } : s));
  }

  function setPort(port: string, mode: PortMode) {
    form.ports = { ...form.ports, [port]: mode };
  }

  const editRadioList = $derived(
    snapshot.radios.map((r) => {
      if (!editing) return r;
      // Exclude SSIDs currently belonging to the edited segment from existingOtherSsids
      const ownedCount = Object.values<any>(snapshot.uci.wireless ?? {}).filter(
        (ws, idx) => {
          const id = Object.keys(snapshot.uci.wireless ?? {})[idx];
          return ws?.['.type'] === 'wifi-iface' && String(ws.network ?? '').split(/\s+/).includes(`seg_${editing.slug}`) && String(ws.device) === r.id;
        }
      ).length;
      return { ...r, existingOtherSsids: Math.max(0, r.existingOtherSsids - ownedCount) };
    })
  );

  // Same rules on the open snapshot and on a fresh read before applying (C-48).
  const validateAgainst = (s: SegmentsSnapshot) =>
    validateSegment(form, {
      uci: s.uci,
      vlanRows: s.inventory.vlanRows,
      radios: editRadioList,
      hasSwitchVlan: s.inventory.model !== 'none' && !s.inventory.needsVlanMigration,
      mgmtVlanId: s.mgmtVlanId,
      mgmtIfaceName: s.mgmtIfaceName,
      mgmtUntaggedPorts: s.mgmtUntaggedPorts,
      isEdit: Boolean(editing),
      existingSegments: s.segments,
      bridgeDevice: s.inventory.vlanNetdev,
      ifaceDump: s.ifaceDump
    });
  const validation = $derived(validateAgainst(snapshot));

  // Errors that belong to the current step (Next stays disabled until they are fixed).
  const NAME_ERR = /network name|Internal network ID|already exists/i;
  const stepErrors = $derived(
    step === 0 ? validation.errors.filter((e) => NAME_ERR.test(e))
      : step === 1 ? validation.errors.filter((e) => !NAME_ERR.test(e))
      : validation.errors
  );

  const devLabel = (d: { ip: string; name: string; mac: string }) =>
    d.name && d.ip ? `${d.name} (${d.ip})` : d.ip || d.name || d.mac;
  // Wired devices seen behind each port (the browser's own address is not visible via ubus).
  const connectedSummary = $derived(
    Object.entries(snapshot.portDevices ?? {})
      .filter(([, list]) => list.length)
      .map(([p, list]) => `${p.toUpperCase()}: ${list.slice(0, 3).map(devLabel).join(', ')}${list.length > 3 ? ` +${list.length - 3}` : ''}`)
  );
  // Ports leaving the Main LAN with this change, and who is plugged into them right now.
  const movedDevices = $derived(
    Object.entries(form.ports)
      .filter(([p, m]) => m === 'untagged' && (snapshot.mgmtUntaggedPorts ?? []).includes(p))
      .flatMap(([p]) => (snapshot.portDevices?.[p] ?? []).map((d) => ({ port: p, label: devLabel(d) })))
  );

  function buildAllOps(snap: SegmentsSnapshot = snapshot) {
    const vlanOps = buildSegmentVlanAndPortOps(form.slug, form.vlanId, form.ports, snap.inventory, snap.mgmtVlanId ?? null);
    return buildSegmentWriteOps(form, snap.uci, vlanOps, snap.inventory.vlanNetdev);
  }

  async function toggleTechnicalPreview() {
    showTech = !showTech;
    if (showTech && !stagedPreview) {
      busy = true;
      try {
        await ensureNoOtherStagedChanges();
        await stageUciOps(buildAllOps());
        const res = await previewStagedChanges();
        diffLines = res.lines;
        stagedPreview = true;
      } catch (e: any) {
        toast.error(e?.message || 'Could not preview UCI diff.');
      } finally {
        busy = false;
      }
    }
  }

  async function handleApply() {
    if (validation.errors.length) {
      toast.error(validation.errors[0]!); // errors.length checked just before
      return;
    }
    busy = true;
    let staged = false;
    try {
      // Our own technical-preview stage is replaced; anything else staged is never dropped (C-44).
      if (stagedPreview) staged = true;
      else await ensureNoOtherStagedChanges();
      if (stagedPreview) await discardSegmentStagedChanges();
      // Build from the router's current state, not the snapshot from when the wizard opened (C-48).
      const fresh = await loadSegmentsSnapshot(editing?.slug);
      const freshErrors = validateAgainst(fresh).errors;
      if (freshErrors.length) throw new Error(freshErrors[0]);
      staged = true;
      await stageUciOps(buildAllOps(fresh));
      const verb = editing ? 'Update' : 'Create';
      await applyWithRollback(`${verb} ${form.name} segment`, 60, {
        onKeep: () => onSaved(),
        onRevert: () => {
          toast.warn(`${form.name} changes reverted automatically to protect connectivity.`);
          onSaved(); // re-read: the list must not keep showing the reverted segment (C-45)
        }
      });
      toast.info(`${form.name} applied — confirming router connectivity…`);
      onSaved();
    } catch (e: unknown) {
      // Never leave a partial batch staged: the next apply from any screen would commit it (C-43).
      if (staged) await discardSegmentStagedChanges().catch(() => {});
      toast.error((e instanceof Error && e.message) || 'Failed to apply network segment.');
    } finally {
      busy = false;
    }
  }

  async function handleCancel() {
    if (stagedPreview) {
      busy = true;
      await discardSegmentStagedChanges();
      busy = false;
    }
    onClose();
  }

  function interLabel(p: InterSegmentPolicy): string {
    if (p === 'full') return 'Full two-way access with Main LAN';
    if (p === 'lan_to_seg') return 'Main LAN can reach devices here (devices cannot reach Main LAN)';
    return 'Completely isolated from Main LAN & other segments';
  }
</script>

{#if open}
  <!-- Tapping outside does NOT close: on phones that discarded everything typed so far. -->
  <div class="sw-backdrop" role="presentation" use:portal>
    <div
      class="sw-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={editing ? `Edit ${editing.name}` : 'New Network Segment'}
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => { if (e.key === 'Escape') void handleCancel(); }}
    >
      <div class="sw-head">
        <div class="sw-head-l">
          <div class="hcard-ic tone-violet" aria-hidden="true"><Icon name="i-lan" size={19} /></div>
          <div>
            <h2>{editing ? `Edit ${editing.name}` : 'Create Network Segment'}</h2>
            <div class="muted">Step {step + 1} of {STEPS.length} — {STEPS[step]}</div>
          </div>
        </div>
        <button type="button" class="btn icon-only ghost" aria-label="Close" onclick={() => { void handleCancel(); }}>✕</button>
      </div>

      <div class="sw-steps" role="tablist" aria-label="Wizard steps">
        {#each STEPS as s, idx}
          <button
            type="button"
            class="sw-step"
            class:active={step === idx}
            class:done={idx < step}
            disabled={idx > step && stepErrors.length > 0}
            onclick={() => step = idx}
          >
            <span class="sw-num">{idx + 1}</span>
            <span>{s}</span>
          </button>
        {/each}
      </div>

      <div class="sw-body">
        {#if step === 0}
          {#if !editing}
            <div class="sw-label">What will this network be used for?</div>
            <div class="sw-presets">
              {#each (['guest', 'iot', 'kids', 'cameras', 'servers', 'custom'] as SegmentPreset[]) as key}
                {@const p = PRESET_DEFAULTS[key]}
                {@const vis = PRESET_VISUAL[key]}
                <button
                  type="button"
                  class="sw-preset"
                  class:selected={form.preset === key}
                  onclick={() => pickPreset(key)}
                >
                  <div class="sw-preset-top">
                    <span class="hcard-ic {vis.tone}" aria-hidden="true"><Icon name={vis.icon} size={17} /></span>
                    <strong>{p.label}</strong>
                  </div>
                  <span>{p.desc}</span>
                </button>
              {/each}
            </div>
          {/if}

          <div class="sw-field-row">
            <label class="sw-field">
              <span>Network Name</span>
              <input
                type="text"
                value={form.name}
                maxlength={SEGMENT_NAME_MAX}
                aria-describedby="sw-name-count"
                oninput={(e) => onNameInput((e.target as HTMLInputElement).value)}
                placeholder="e.g. IoT, Guest, Cameras"
              />
              <small id="sw-name-count" class="sw-count" class:max={form.name.length >= SEGMENT_NAME_MAX} aria-live="polite">
                {#if form.name.length >= SEGMENT_NAME_MAX}
                  Maximum {SEGMENT_NAME_MAX} characters reached
                {:else}
                  {form.name.length}/{SEGMENT_NAME_MAX}
                {/if}
              </small>
            </label>
          </div>

        {:else if step === 1}
          <section class="sw-section" aria-labelledby="sw-wifi-h">
          <div class="sw-wifi-head">
            <div>
              <strong id="sw-wifi-h">Wi-Fi</strong>
              <div class="muted">Optional — skip or remove all SSIDs for a wired-only network.</div>
            </div>
            <button type="button" class="btn sm" disabled={!snapshot.radios.length} onclick={addSsid}>
              + Add Wi-Fi Name
            </button>
          </div>

          {#if !snapshot.radios.length}
            <div class="top-banner banner-warn" style="margin:0"><span>No Wi-Fi radios found. Continue to ports or review.</span></div>
          {:else if !form.ssids.length}
            <div class="pm-empty">No Wi-Fi networks added — this segment will apply to wired ports only.</div>
          {:else}
            <div class="sw-ssid-list">
              {#each form.ssids as s, idx}
                <div class="sw-ssid-card">
                  <div class="sw-ssid-top">
                    <strong>Wi-Fi Network #{idx + 1}</strong>
                    <button type="button" class="btn sm danger" onclick={() => removeSsid(idx)}>Remove</button>
                  </div>

                  <div class="sw-field-row">
                    <label class="sw-field">
                      <span>Wi-Fi Name (SSID)</span>
                      <input type="text" bind:value={s.ssid} maxlength={32} placeholder="MyNetwork-IoT" />
                    </label>
                    <label class="sw-field">
                      <span>Security</span>
                      <select bind:value={s.encryption}>
                        {#each WIFI_ENC_LABELS as opt}
                          <option value={opt.value}>{opt.label}</option>
                        {/each}
                      </select>
                    </label>
                    {#if s.encryption !== 'none' && s.encryption !== 'owe'}
                      <label class="sw-field">
                        <span>Password</span>
                        <PasswordInput bind:value={s.key} policy={true} placeholder="Minimum 12 characters" style="width:100%" />
                      </label>
                    {/if}
                  </div>

                  <div class="sw-bands">
                    <span class="sw-k">Broadcast on bands:</span>
                    {#each editRadioList as r}
                      {@const checked = s.radios.includes(r.id)}
                      {@const projected = r.existingOtherSsids + form.ssids.filter((x) => x.radios.includes(r.id)).length}
                      <label class="sw-band-chip" class:on={checked}>
                        <input type="checkbox" {checked} onchange={() => toggleRadio(idx, r.id)} />
                        <span>{r.bandLabel} ({r.id})</span>
                        <small class:over={projected > r.maxSsids}>{projected}/{r.maxSsids}</small>
                      </label>
                    {/each}
                  </div>

                  <div class="sw-flags">
                    <label><input type="checkbox" bind:checked={s.hidden} /> Hide Wi-Fi name</label>
                    <label><input type="checkbox" bind:checked={s.isolate} /> Isolate wireless clients</label>
                  </div>
                </div>
              {/each}
            </div>
          {/if}

          </section>

          {#if snapshot.inventory.model !== 'none'}
            <section class="sw-section" aria-labelledby="sw-ports-h">
              <div class="sw-wifi-head">
                <div>
                  <strong id="sw-ports-h">Wired ports</strong>
                  <div class="muted">Optional: plug devices for this network into these ports. Moving a port takes the devices on it off the Main LAN; if your computer is one of them you lose access until the change rolls back automatically (60 s).</div>
                </div>
              </div>
          {#if snapshot.inventory.needsVlanMigration}
            <div class="top-banner banner-warn" style="margin:0">
              <span>Enable VLAN Mode on the Segments page first to assign wired ports, or continue for Wi-Fi only.</span>
            </div>
          {:else}
            <SegmentPortMap
              mode="picker"
              inventory={snapshot.inventory}
              segments={snapshot.segments}
              portStates={snapshot.portStates}
              selectedPorts={form.ports}
              editingSlug={form.slug}
              mgmtVlanId={snapshot.mgmtVlanId}
              mgmtUntaggedPorts={snapshot.mgmtUntaggedPorts}
              onChangePort={setPort}
            />
            {#if connectedSummary.length}
              <p class="muted" style="margin:8px 0 0;font-size:12px">
                Connected now: {connectedSummary.join(' · ')}
              </p>
            {/if}
          {/if}

            </section>
          {/if}

          <details class="adv sw-adv" open={stepErrors.some((e) => /VLAN|Gateway|Subnet|DHCP|Device name/i.test(e))}>
            <summary>Network settings (VLAN, IP range, DHCP) · filled in automatically</summary>
            <div style="display:grid;gap:12px;margin-top:10px">
          <div class="sw-field-row">
            {#if snapshot.inventory.model !== 'none' && !snapshot.inventory.needsVlanMigration}
              <label class="sw-field">
                <span>
                  VLAN Number
                  <Help text="Tags wired traffic on ports and AP trunks so networks stay strictly separated (1–4094)." />
                </span>
                <input type="number" min="2" max="4094" bind:value={form.vlanId} />
              </label>
            {:else}
              <div class="top-banner banner-warn" style="margin:0">
                <span>{snapshot.inventory.model === 'none'
                  ? 'No switch VLAN hardware detected — creates an isolated Wi-Fi segment.'
                  : 'VLAN mode is off — creating a Wi-Fi-only segment.'}</span>
              </div>
            {/if}

            <label class="sw-field">
              <span>Router address for this network</span>
              <input type="text" bind:value={form.gatewayIp} placeholder={EXAMPLE.segmentGw} />
            </label>

            <label class="sw-field">
              <span>Subnet mask</span>
              <input type="text" bind:value={form.netmask} placeholder={DEFAULT_NETMASK} />
            </label>
          </div>

          <label class="sw-check">
            <input type="checkbox" bind:checked={form.dhcpEnabled} />
            <div>
              <strong>Automatically assign IP addresses (DHCP server)</strong>
              <div class="muted">Recommended for phones, laptops, smart home gear, and cameras.</div>
            </div>
          </label>

          {#if form.dhcpEnabled}
            <div class="sw-field-row">
              <label class="sw-field">
                <span>Start IP offset</span>
                <input type="number" min="2" max="250" bind:value={form.dhcpStart} />
              </label>
              <label class="sw-field">
                <span>Max devices in pool</span>
                <input type="number" min="1" max="250" bind:value={form.dhcpLimit} />
              </label>
              <label class="sw-field">
                <span>Lease duration</span>
                <input type="text" bind:value={form.dhcpLeasetime} placeholder="12h" />
              </label>
              <div class="sw-field">
                <span>Custom DNS (optional)</span>
                <TagInput bind:value={form.dhcpDns} sep="," placeholder={EXAMPLE.segmentDns} validate={(d) => isIpv4(d) || isIpv6(d)} compact />
              </div>
            </div>
          {/if}

            </div>
          </details>

          <details class="adv sw-adv">
            <summary>Access rules · {interLabel(form.interSegment)}{form.internetAccess ? '' : ' · no internet'}</summary>
            <div style="display:grid;gap:12px;margin-top:10px">
          <label class="sw-check">
            <input type="checkbox" bind:checked={form.internetAccess} />
            <div>
              <strong>Allow Internet access</strong>
              <div class="muted">Turn off for IP cameras or local lab gear that must never phone home.</div>
            </div>
          </label>

          <div class="sw-radio-group">
            <div class="sw-label">Communication with your Main Network (LAN)</div>
            <label class="sw-radio">
              <input type="radio" name="inter" value="none" bind:group={form.interSegment} />
              <div>
                <strong>Completely isolated (Recommended for Guest &amp; Kids)</strong>
                <div class="muted">Devices here cannot see your main computers, NAS, or printer, and vice versa.</div>
              </div>
            </label>
            <label class="sw-radio">
              <input type="radio" name="inter" value="lan_to_seg" bind:group={form.interSegment} />
              <div>
                <strong>One-way from Main Network (Recommended for IoT &amp; Cameras)</strong>
                <div class="muted">Your main phone/PC can reach smart devices here, but smart devices cannot reach your main LAN.</div>
              </div>
            </label>
            <label class="sw-radio">
              <input type="radio" name="inter" value="full" bind:group={form.interSegment} />
              <div>
                <strong>Two-way sharing</strong>
                <div class="muted">Main LAN and this network can initiate connections in both directions.</div>
              </div>
            </label>
          </div>

          <label class="sw-check">
            <input type="checkbox" bind:checked={form.wifiIsolate} />
            <div>
              <strong>Prevent devices on the same Wi-Fi from seeing each other</strong>
              <div class="muted">Great for Guest networks so visitors cannot scan each other’s devices.</div>
            </div>
          </label>

          <label class="sw-check">
            <input type="checkbox" bind:checked={form.routerAdmin} />
            <div>
              <strong>Allow devices here to open Router Admin (SSH / Web UI)</strong>
              <div class="muted">Leave off unless you specifically manage the router from this network.</div>
            </div>
          </label>

            </div>
          </details>

          {#if stepErrors.length}
            <div class="top-banner banner-warn sw-errors" style="margin:0;align-items:flex-start" role="status">
              <div>
                <strong>To continue:</strong>
                <ul style="margin:4px 0 0;padding-left:18px">{#each stepErrors as e}<li>{e}</li>{/each}</ul>
              </div>
            </div>
          {/if}

        {:else}
          <div class="sw-review">
            {#if movedDevices.length}
              <div class="top-banner banner-warn" role="alert" style="margin:0;align-items:flex-start">
                <div>
                  <strong>These devices will lose the Main LAN:</strong>
                  <ul style="margin:4px 0 0;padding-left:18px">
                    {#each movedDevices as d}<li>{d.port.toUpperCase()}: {d.label}</li>{/each}
                  </ul>
                  <span class="muted" style="font-size:12px">If one of them is the computer you are using, you will not be able to confirm and the router restores the previous ports after 60 seconds.</span>
                </div>
              </div>
            {/if}
            <div class="sw-summary-card">
              <div class="sw-sum-head">
                <div class="sw-sum-title">
                  <span class="hcard-ic {PRESET_VISUAL[form.preset].tone}" aria-hidden="true"><Icon name={PRESET_VISUAL[form.preset].icon} size={18} /></span>
                  <div>
                    <h3>{form.name || 'Unnamed Network'}</h3>
                    <span class="muted">UCI prefix <code>seg_{form.slug}</code></span>
                  </div>
                </div>
                <span class="statechip {form.internetAccess ? 'st-ok' : 'st-sched'}">{form.internetAccess ? 'Internet Allowed' : 'Local Only'}</span>
              </div>
              <div class="ro-box">
                <div class="ro-row">
                  <span class="ro-tag">Subnet</span>
                  <span class="ro-val mono">{form.vlanId !== null ? `VLAN ${form.vlanId} · ` : 'Wi-Fi only · '}{form.gatewayIp}/{maskToPrefix(form.netmask)}</span>
                </div>
                <div class="ro-row">
                  <span class="ro-tag">DHCP Pool</span>
                  <span class="ro-val">{form.dhcpEnabled ? `.${form.dhcpStart}–.${form.dhcpStart + form.dhcpLimit - 1} (${form.dhcpLeasetime})` : 'Disabled'}</span>
                </div>
                <div class="ro-row">
                  <span class="ro-tag">Isolation</span>
                  <span class="ro-val">{interLabel(form.interSegment)}</span>
                </div>
                <div class="ro-row">
                  <span class="ro-tag">Router Admin</span>
                  <span class="ro-val">{form.routerAdmin ? 'Allowed from this network' : 'Blocked (recommended)'}</span>
                </div>
                <div class="ro-row">
                  <span class="ro-tag">Wi-Fi</span>
                  <span class="ro-val">{form.ssids.length ? form.ssids.map((s) => `${s.ssid} (${s.radios.join(', ')})`).join('; ') : 'None (wired only)'}</span>
                </div>
                <div class="ro-row">
                  <span class="ro-tag">Switch Ports</span>
                  <span class="ro-val">{Object.entries(form.ports).filter(([, m]) => m !== 'off').map(([p, m]) => `${p} (${m})`).join(', ') || 'None'}</span>
                </div>
              </div>
            </div>

            {#if validation.errors.length}
              <div class="top-banner banner-crit" style="margin:0;align-items:flex-start">
                <div>
                  <strong>Fix before applying:</strong>
                  <ul style="margin:4px 0 0;padding-left:18px">{#each validation.errors as e}<li>{e}</li>{/each}</ul>
                </div>
              </div>
            {/if}

            {#if validation.warnings.length}
              <div class="top-banner banner-warn" style="margin:0;align-items:flex-start">
                <ul style="margin:0;padding-left:18px">{#each validation.warnings as w}<li>{w}</li>{/each}</ul>
              </div>
            {/if}

            {#if editing}
              {@const owned = collectOwnedSections(editing.slug, snapshot.uci)}
              <div class="muted" style="font-size:12px;">
                Updates managed sections: {[...owned.network, ...owned.dhcp, ...owned.wireless, ...owned.firewall].join(', ')}.
              </div>
            {/if}

            <button type="button" class="link-btn" disabled={busy} onclick={() => { void toggleTechnicalPreview(); }}>
              {showTech ? 'Hide' : 'Show'} Technical Details (stage &amp; inspect UCI diff)
            </button>

            {#if showTech}
              <div class="sw-diff">
                {#if !diffLines.length}
                  <div class="muted">No staged changes generated yet.</div>
                {:else}
                  {#each diffLines as d}
                    <div><code>{d.summary}</code></div>
                  {/each}
                {/if}
              </div>
            {/if}
          </div>
                {/if}
      </div>

      <div class="sw-foot">
        <button type="button" class="btn" disabled={busy} onclick={() => { void handleCancel(); }}>Cancel</button>
        <div class="sw-foot-right">
          {#if step > 0}
            <button type="button" class="btn" disabled={busy} onclick={() => step--}>Back</button>
          {/if}
          {#if step < STEPS.length - 1}
            {#if stepErrors.length}
              <!-- The list sits at the end of the scrolling body; say why Next is disabled right here. -->
              <button type="button" class="btn ghost sw-why" title={stepErrors[0]}
                onclick={(e) => (e.currentTarget as HTMLElement).closest('[role=dialog]')?.querySelector('.sw-errors')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
              >{stepErrors.length === 1 ? '1 thing to fix' : `${stepErrors.length} things to fix`} ↓</button>
            {/if}
            <button
              type="button"
              class="btn primary"
              disabled={stepErrors.length > 0}
              title={stepErrors[0] || ''}
              onclick={() => step++}
            >Next</button>
          {:else}
            <button
              type="button"
              class="btn primary"
              disabled={busy || validation.errors.length > 0}
              onclick={() => { void handleApply(); }}
            >
              {busy ? 'Applying…' : editing ? 'Save & apply' : 'Create & apply'}
            </button>
          {/if}
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .sw-backdrop {
    position: fixed;
    inset: 0;
    z-index: 120;
    background: rgba(10, 14, 24, 0.56);
    backdrop-filter: blur(3px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .sw-dialog {
    width: min(760px, 100%);
    max-height: 92vh;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .sw-head {
    padding: 16px 20px;
    border-bottom: 1px solid var(--line-soft);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .sw-head-l { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .sw-head h2 { margin: 0 0 2px; font-size: 17px; }
  .sw-count { color: var(--muted); font-size: 12px; text-align: right; }
  .sw-count.max { color: var(--warn); font-weight: 600; }
  .sw-section { display: grid; gap: 10px; }
  .sw-section + .sw-section { padding-top: 14px; border-top: 1px solid var(--line-soft); }
  .sw-adv { margin-top: 4px; }
  .sw-adv > summary { cursor: pointer; font-weight: 600; color: var(--ink-dim); }
  .sw-steps {
    display: flex;
    gap: 6px;
    padding: 8px 16px;
    background: var(--panel-2);
    border-bottom: 1px solid var(--line-soft);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .sw-steps::-webkit-scrollbar { display: none; }
  .sw-step {
    flex: 1 0 auto;
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    border-radius: 9px;
    padding: 7px 10px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    cursor: pointer;
    white-space: nowrap;
  }
  .sw-step.done { color: var(--ink); }
  .sw-step.done .sw-num { background: var(--good-soft); color: var(--good); }
  .sw-step.active {
    background: var(--panel);
    color: var(--ink);
    border-color: var(--accent);
    box-shadow: 0 1px 4px rgba(0, 0, 0, .06);
  }
  .sw-num {
    width: 19px;
    height: 19px;
    border-radius: 50%;
    background: var(--line);
    color: var(--ink);
    display: inline-grid;
    place-items: center;
    font-size: 11px;
    font-weight: 700;
  }
  .sw-step.active .sw-num { background: var(--accent); color: var(--on-accent); }
  .sw-body {
    padding: 16px 18px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    flex: 1;
  }
  /* A flex column shrinks children to fit; collapsed <details class="adv"> (overflow:hidden) were
     squeezed to thin lines with their titles clipped. Children keep their natural height. */
  .sw-body > * { flex-shrink: 0; }
  .sw-label { font-size: 13px; font-weight: 600; }
  .sw-presets {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(185px, 100%), 1fr));
    gap: 10px;
  }
  .sw-preset {
    text-align: left;
    padding: 12px 14px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--ink);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font: inherit;
    transition: border-color .15s, background .15s;
  }
  .sw-preset:hover { border-color: var(--accent); background: var(--hover-bg); }
  .sw-preset.selected { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); background: color-mix(in srgb, var(--accent-soft) 50%, var(--panel-2)); }
  .sw-preset-top { display: flex; align-items: center; gap: 10px; }
  .sw-preset-top .hcard-ic { width: 32px; height: 32px; border-radius: 9px; }
  .sw-preset strong { font-size: 14px; }
  .sw-preset span { font-size: 12px; color: var(--ink-dim); line-height: 1.35; }
  .sw-field-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(175px, 100%), 1fr));
    gap: 10px;
  }
  .sw-field { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; min-width: 0; }
  .sw-field span { font-weight: 600; display: flex; align-items: center; gap: 4px; }
  .sw-field input, .sw-field select {
    background: var(--panel-2);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 7px 10px;
    font: inherit;
    font-size: 13px;
    width: 100%;
    max-width: 100%;
    min-width: 0;
  }
  .sw-check, .sw-radio {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    cursor: pointer;
    font-size: 13px;
  }
  .sw-check input, .sw-radio input { margin-top: 3px; accent-color: var(--accent); }
  .sw-radio-group { display: flex; flex-direction: column; gap: 8px; }
  .sw-wifi-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
  .sw-ssid-list { display: flex; flex-direction: column; gap: 10px; }
  .sw-ssid-card {
    padding: 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sw-ssid-top { display: flex; justify-content: space-between; align-items: center; }
  .sw-bands { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; }
  .sw-k { font-weight: 600; color: var(--ink-dim); margin-right: 4px; }
  .sw-band-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 8px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--line);
    cursor: pointer;
  }
  .sw-band-chip.on { border-color: var(--accent); }
  .sw-band-chip small { color: var(--muted); }
  .sw-band-chip small.over { color: var(--crit); font-weight: 700; }
  .sw-flags { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12.5px; color: var(--ink-dim); }
  .sw-flags label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
  .sw-review { display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
  .sw-summary-card {
    padding: 14px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sw-sum-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .sw-sum-title { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .sw-sum-title h3 { margin: 0 0 2px; font-size: 15.5px; }
  .sw-sum-title .hcard-ic { width: 34px; height: 34px; border-radius: 9px; }
  .link-btn {
    align-self: flex-start;
    background: none;
    border: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: underline;
  }
  .sw-diff {
    max-height: 170px;
    overflow: auto;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    font-size: 11.5px;
  }
  .sw-foot {
    padding: 12px 18px;
    border-top: 1px solid var(--line-soft);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .sw-foot-right { display: flex; gap: 8px; flex-wrap: wrap; }
  .sw-why { color: var(--warn); font-weight: 600; }
  @media (max-width: 560px) {
    .sw-backdrop { padding: 8px; align-items: flex-end; }
    .sw-dialog { max-height: 94vh; border-radius: 16px; }
    .sw-head, .sw-body, .sw-foot { padding-left: 14px; padding-right: 14px; }
    .sw-foot { flex-direction: column-reverse; align-items: stretch; }
    .sw-foot-right { display: grid; grid-template-columns: 1fr 1fr; }
    .sw-why { grid-column: 1 / -1; }
    .sw-foot-right > :only-child { grid-column: 1 / -1; }
    .sw-foot > .btn { width: 100%; }
  }
</style>
