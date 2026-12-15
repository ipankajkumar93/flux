<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Modal from '../components/Modal.svelte';
  import TagInput from '../components/TagInput.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    loadFirewall, saveDefaults, saveZone, addForwarding, deleteForwarding,
    loadRules, addRule, saveRule, deleteRule, reorderRules, assessFirewallRuleRisk,
    type FwDefaults, type FwZone, type FwForward, type FwRule, type Policy
  } from '../lib/firewall';
  import { isCidr4, isCidr6, isIpv4, isIpv6, isMac, isPortOrRange } from '../lib/validate';
  import { failText, toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let defaults: FwDefaults | null = null;
  let defaultsOrig = '';
  let zones: FwZone[] = [];
  let originals: FwZone[] = [];
  let forwards: FwForward[] = [];
  let rules: FwRule[] = [];
  let loading = true;
  let error = '';
  let busy = false;
  let removeTarget: FwRule | null = null;
  const POLICIES: Policy[] = ['ACCEPT', 'REJECT', 'DROP'];
  const PROTOS = [
    { v: 'all', label: 'Any' },
    { v: 'tcp udp', label: 'TCP+UDP' },
    { v: 'tcp', label: 'TCP' },
    { v: 'udp', label: 'UDP' },
    { v: 'icmp', label: 'ICMP' }
  ];

  let fwdSrc = 'lan';
  let fwdDest = 'wan';

  let editId: string | null = null;
  let draft: Omit<FwRule, 'id'> | null = null;
  let draftOrig = '';
  let ruleConfirmOpen = false;
  let ruleConfirmWarnings: string[] = [];

  function newRule() {
    editId = null;
    const wanZone = zones.find((z) => z.networks.includes('wan') || z.name === 'wan')?.name ?? zones[1]?.name ?? 'wan';
    draft = { name: '', src: zones[0]?.name ?? 'lan', dest: wanZone, proto: 'all', destPort: '', target: 'ACCEPT', enabled: true, srcMac: '', srcIp: '', srcPort: '' };
    draftOrig = JSON.stringify(draft);
  }
  function editRule(r: FwRule) {
    editId = r.id;
    draft = { name: r.name, src: r.src, dest: r.dest, proto: r.proto, destPort: r.destPort, target: r.target, enabled: r.enabled, srcMac: r.srcMac, srcIp: r.srcIp, srcPort: r.srcPort };
    draftOrig = JSON.stringify(draft);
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
      originals = zones.map((z) => ({ ...z }));
      if (zones.length && !zones.some((z) => z.name === fwdSrc)) fwdSrc = zones[0]!.name;
      error = '';
    } catch { error = 'Could not read the firewall configuration.'; }
    finally { loading = false; }
  }
  onMount(load);

  // Indices i come from the {#each zones} rows (or zones[0] after a length check), so zones[i] exists.
  function dirty(i: number) {
    return originals[i] && JSON.stringify(zones[i]) !== JSON.stringify(originals[i]);
  }
  async function applyZone(i: number): Promise<boolean> {
    busy = true;
    try {
      await saveZone(zones[i]!);
      const snap = { ...zones[i]! };
      originals[i] = snap;
      originals = originals;
      startRollbackConfirm('Firewall zone "' + zones[i]!.name + '"', {
        onKeep: () => { originals[i] = snap; originals = originals; },
        onRevert: load
      });
      return true;
    } catch (e) { toast(failText('Could not apply changes', e), 'error'); return false; }
    finally { busy = false; }
  }
  async function applyDefaults(): Promise<boolean> {
    if (!defaults) return false;
    busy = true;
    try {
      await saveDefaults(defaults);
      defaultsOrig = JSON.stringify(defaults);
      toast('Firewall performance & hardening updated');
      return true;
    }
    catch (e) { toast(failText('Could not update firewall defaults', e), 'error'); return false; }
    finally { busy = false; }
  }
  async function addFwd() {
    if (fwdSrc === fwdDest) { toast('Source and destination zone must differ', 'error'); return; }
    busy = true;
    try {
      await addForwarding(fwdSrc, fwdDest);
      startRollbackConfirm(`Zone forwarding ${fwdSrc} → ${fwdDest}`, { onKeep: load, onRevert: load });
    } catch (e) { toast(failText('Could not add zone forwarding', e), 'error'); }
    finally { busy = false; }
  }
  async function delFwd(id: string) {
    busy = true;
    try {
      await deleteForwarding(id);
      startRollbackConfirm('Removed zone forwarding', { onKeep: load, onRevert: load });
    } catch (e) { toast(failText('Could not remove forwarding', e), 'error'); }
    finally { busy = false; }
  }

  async function executeSaveDraft(warnings: string[] = []): Promise<boolean> {
    if (!draft) return false;
    busy = true;
    const label = draft.name.trim() || 'Traffic rule';
    try {
      if (editId) await saveRule({ ...draft, id: editId });
      else await addRule(draft);
      ruleConfirmOpen = false;
      draft = null; editId = null; draftOrig = '';
      await load();
      startRollbackConfirm(`Firewall rule "${label}"`, { warnings, onKeep: load, onRevert: load });
      return true;
    } catch (e) { toast(failText('Could not save the rule', e), 'error'); return false; }
    finally { busy = false; }
  }
  async function saveDraft(skipPrompt = false): Promise<boolean> {
    if (!draft || !draft.name.trim()) { toast('Give the rule a name', 'error'); return false; }
    const ports = (v: string) => v.trim().split(/[\s,;]+/).filter(Boolean);
    if ([...ports(draft.destPort), ...ports(draft.srcPort)].some((p) => !isPortOrRange(p))) {
      toast('Ports are numbers 1–65535 or a range like 5000-5010', 'error'); return false;
    }
    const srcIpOk = (v: string) => isIpv4(v) || isCidr4(v) || isIpv6(v) || isCidr6(v);
    if (draft.srcIp && !draft.srcIp.split(/[\s,]+/).filter(Boolean).every(srcIpOk)) { toast('Source address must be an IP address or network such as 192.168.1.0/24', 'error'); return false; }
    if (draft.srcMac && !isMac(draft.srcMac)) { toast('MAC address looks like AA:BB:CC:DD:EE:FF', 'error'); return false; }
    const warns = assessFirewallRuleRisk(draft);
    if (!skipPrompt && warns.length) {
      ruleConfirmWarnings = warns;
      ruleConfirmOpen = true;
      return false;
    }
    return executeSaveDraft(warns);
  }
  onDestroy(registerUnsavedGuard({
    label: 'Firewall settings',
    isDirty: () => {
      if ($session.readOnly) return false;
      const zDirty = zones.some((_, i) => Boolean(dirty(i)));
      const dDirty = Boolean(defaults && defaultsOrig && JSON.stringify(defaults) !== defaultsOrig);
      const rDirty = Boolean(draft && draftOrig && JSON.stringify(draft) !== draftOrig);
      return zDirty || dDirty || rDirty;
    },
    save: async () => {
      for (let i = 0; i < zones.length; i++) {
        if (dirty(i) && !(await applyZone(i))) return false;
      }
      if (defaults && defaultsOrig && JSON.stringify(defaults) !== defaultsOrig && !(await applyDefaults())) return false;
      if (draft && draftOrig && JSON.stringify(draft) !== draftOrig && !(await saveDraft())) return false;
      return true;
    },
    discard: () => {
      zones = originals.map((o) => ({ ...o }));
      if (defaultsOrig) defaults = JSON.parse(defaultsOrig);
      draft = null; editId = null; draftOrig = '';
    }
  }));
  async function toggleRule(r: FwRule) {
    busy = true;
    try {
      const next = { ...r, enabled: !r.enabled };
      const warns = assessFirewallRuleRisk(next);
      await saveRule(next);
      await load();
      startRollbackConfirm(`Firewall rule "${r.name || 'Unnamed'}"`, { warnings: warns, onKeep: load, onRevert: load });
    }
    catch (e) { toast(failText('Could not update rule', e), 'error'); }
    finally { busy = false; }
  }
  async function removeRule(r: FwRule) {
    busy = true;
    try {
      await deleteRule(r.id);
      removeTarget = null;
      await load();
      startRollbackConfirm(`Removed rule "${r.name || 'Unnamed'}"`, { onKeep: load, onRevert: load });
    }
    catch (e) { toast(failText('Could not remove rule', e), 'error'); }
    finally { busy = false; }
  }
  async function moveRule(idx: number, dir: -1 | 1) {
    const j = idx + dir;
    if (j < 0 || j >= rules.length) return;
    const copy = [...rules];
    [copy[idx], copy[j]] = [copy[j]!, copy[idx]!]; // idx is a row index and j was range-checked above
    busy = true;
    try {
      await reorderRules(copy.map((r) => r.id));
      await load();
      startRollbackConfirm('Traffic rule order', { onKeep: load, onRevert: load });
    }
    catch (e) { toast(failText('Could not reorder rules', e), 'error'); }
    finally { busy = false; }
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Control traffic between your networks and the internet, plus hardware/software flow offloading.</p></div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:80px"></div><div class="skel" style="height:120px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <!-- Compact Zone Matrix -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h"><h2>Network Zones</h2><span class="statechip st-ok">{zones.length} {zones.length === 1 ? 'zone' : 'zones'}</span></div>
    <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
      <thead><tr><th>Zone (Networks)</th><th>Incoming</th><th>Outgoing</th><th>Forward</th><th>NAT (Masq)</th><th style="text-align:right"></th></tr></thead>
      <tbody>
        {#each zones as z, i}
          <tr style="cursor:default">
            <td><span class="chip">{z.name}</span><div class="hint mono">{z.networks.join(', ') || 'none'}</div></td>
            <td><select aria-label="{z.name} incoming" bind:value={zones[i]!.input} disabled={$session.readOnly}>{#each POLICIES as p}<option value={p}>{p}</option>{/each}</select></td>
            <td><select aria-label="{z.name} outgoing" bind:value={zones[i]!.output} disabled={$session.readOnly}>{#each POLICIES as p}<option value={p}>{p}</option>{/each}</select></td>
            <td><select aria-label="{z.name} forward" bind:value={zones[i]!.forward} disabled={$session.readOnly}>{#each POLICIES as p}<option value={p}>{p}</option>{/each}</select></td>
            <td><label class="toggle"><input type="checkbox" aria-label="{z.name} NAT (masquerade)" bind:checked={zones[i]!.masq} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></td>
            <td style="text-align:right">
              {#if !$session.readOnly}
                <button class="btn sm primary" on:click={() => applyZone(i)} disabled={!dirty(i) || busy}>Apply</button>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table></div>
    <div class="mcard-list">
      {#each zones as z, i}
        <div class="mcard">
          <div class="mcard-h">
            <div><span class="chip">{z.name}</span> <span class="hint mono">{z.networks.join(', ') || 'none'}</span></div>
            <label class="toggle" aria-label="NAT masquerading for {z.name}"><input type="checkbox" bind:checked={zones[i]!.masq} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label>
          </div>
          <div class="fw-zgrid">
            <label class="fw-zf"><span class="hint">Incoming</span><select bind:value={zones[i]!.input} disabled={$session.readOnly}>{#each POLICIES as p}<option value={p}>{p}</option>{/each}</select></label>
            <label class="fw-zf"><span class="hint">Outgoing</span><select bind:value={zones[i]!.output} disabled={$session.readOnly}>{#each POLICIES as p}<option value={p}>{p}</option>{/each}</select></label>
            <label class="fw-zf"><span class="hint">Forward</span><select bind:value={zones[i]!.forward} disabled={$session.readOnly}>{#each POLICIES as p}<option value={p}>{p}</option>{/each}</select></label>
          </div>
          {#if !$session.readOnly}
            <div class="mcard-actions" style="justify-content:flex-end">
              <button class="btn sm primary" on:click={() => applyZone(i)} disabled={!dirty(i) || busy}>Apply {z.name}</button>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </div>

  <!-- Editable Zone Forwarding -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h"><h2>Who can reach what (Zone Forwarding)</h2></div>
    <div class="panel-b">
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        {#each forwards as f}
          <span class="chip">{f.src} → {f.dest} {#if !$session.readOnly}<button class="chip-x" type="button" on:click={() => delFwd(f.id)}>✕</button>{/if}</span>
        {/each}
        {#if !forwards.length}<span class="hint">No zone forwardings configured.</span>{/if}
      </div>
      {#if !$session.readOnly && zones.length >= 2}
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <select aria-label="Forward from zone" bind:value={fwdSrc}>{#each zones as z}<option value={z.name}>{z.name}</option>{/each}</select>
          <span class="hint">→</span>
          <select aria-label="Forward to zone" bind:value={fwdDest}>{#each zones as z}<option value={z.name}>{z.name}</option>{/each}</select>
          <button class="btn sm" on:click={addFwd} disabled={busy}>+ Allow forwarding</button>
        </div>
      {/if}
    </div>
  </div>

  <!-- Traffic Rules -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h">
      <h2>Traffic rules</h2>
      <span class="statechip {rules.some((r) => r.enabled) ? 'st-ok' : 'st-sched'}">{rules.filter((r) => r.enabled).length} active</span>
      {#if !$session.readOnly}
        <button class="btn sm" style="margin-left:auto" on:click={newRule} disabled={busy || !!draft}>+ Add rule</button>
      {/if}
    </div>
    <div class="panel-b" style="padding-top:0">
      <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
        <thead><tr><th>Name</th><th>From → To</th><th>Match</th><th>Action</th><th style="text-align:right"></th></tr></thead>
        <tbody>
          {#if draft}
            <tr>
              <td><input type="text" aria-label="Rule name" bind:value={draft.name} placeholder="e.g. Allow SSH" style="min-width:130px" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveDraft(); } }} /></td>
              <td>
                <select aria-label="From zone" bind:value={draft.src}><option value="">any (all zones)</option>{#each zones as z}<option value={z.name}>{z.name}</option>{/each}</select>
                →
                <select aria-label="To zone" bind:value={draft.dest}><option value="">router (this device)</option>{#each zones as z}<option value={z.name}>{z.name}</option>{/each}</select>
              </td>
              <td>
                <select aria-label="Protocol" bind:value={draft.proto}>
                  {#each PROTOS as p}<option value={p.v}>{p.label}</option>{/each}
                  {#if draft.proto && !PROTOS.some((p) => p.v === draft?.proto)}<option value={draft.proto}>{draft.proto}</option>{/if}
                </select>
                <div style="margin-top:6px"><TagInput bind:value={draft.destPort} sep=" " placeholder="Ports (e.g. 80, 443)" validate={isPortOrRange} compact /></div>
              </td>
              <td><select aria-label="Action" bind:value={draft.target}>{#each POLICIES as p}<option value={p}>{p}</option>{/each}</select></td>
              <td style="text-align:right;white-space:nowrap">
                <button class="btn sm primary" on:click={() => void saveDraft()} disabled={busy}>Save</button>
                <button class="btn icon-only ghost" on:click={() => { draft = null; editId = null; }} disabled={busy}>✕</button>
              </td>
            </tr>
            <tr class="srcrow">
              <td class="hint">Limit source</td>
              <td colspan="4">
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-start">
                  <input type="text" class="mono" bind:value={draft.srcMac} aria-label="Source MAC" placeholder="MAC (AA:BB:CC:DD:EE:FF)" style="flex:1 1 160px;min-width:0" spellcheck="false" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveDraft(); } }} />
                  <input type="text" class="mono" bind:value={draft.srcIp} aria-label="Source IP or CIDR" placeholder="IP or CIDR" style="flex:1 1 130px;min-width:0" spellcheck="false" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveDraft(); } }} />
                  <TagInput bind:value={draft.srcPort} sep=" " placeholder="Source ports (e.g. 1024-65535)" validate={isPortOrRange} compact />
                </div>
              </td>
            </tr>
          {/if}
          {#each rules as r, idx (r.id)}
            <tr class:offline={!r.enabled}>
              <td><b>{r.name || '(unnamed)'}</b></td>
              <td>
                {r.src || 'any'} → {r.dest || 'any'}
                {#if r.srcMac || r.srcIp || r.srcPort}<div class="hint mono">from {[r.srcMac, r.srcIp, r.srcPort && ':' + r.srcPort].filter(Boolean).join(' ')}</div>{/if}
              </td>
              <td class="mono">{r.proto === 'all' ? 'any' : r.proto}{#if r.destPort} :{r.destPort}{/if}</td>
              <td><span class="chip">{r.target}</span></td>
              <td style="text-align:right;white-space:nowrap">
                {#if !$session.readOnly}
                  <button class="btn icon-only ghost" on:click={() => moveRule(idx, -1)} disabled={busy || idx === 0} title="Move up">↑</button>
                  <button class="btn icon-only ghost" on:click={() => moveRule(idx, 1)} disabled={busy || idx === rules.length - 1} title="Move down">↓</button>
                  <button class="btn sm" on:click={() => editRule(r)} disabled={busy}>Edit</button>
                  <button class="btn sm" on:click={() => toggleRule(r)} disabled={busy}>{r.enabled ? 'Disable' : 'Enable'}</button>
                  <button class="btn icon-only ghost" on:click={() => (removeTarget = r)} disabled={busy} title="Delete" aria-label="Delete rule {r.name || 'Unnamed'}">✕</button>
                {/if}
              </td>
            </tr>
          {/each}
          {#if !rules.length && !draft}
            <tr><td colspan="5" style="color:var(--muted);padding:18px">No custom rules yet. Device blocks and parental schedules are managed on their own screens.</td></tr>
          {/if}
        </tbody>
      </table></div>
      <div class="mcard-list" style="padding:12px 0 0">
        {#if draft}
          <div class="mcard sel">
            <div class="mcard-h"><b>{editId ? 'Edit Rule' : 'New Traffic Rule'}</b></div>
            <input type="text" aria-label="Rule name" bind:value={draft.name} placeholder="Rule name (e.g. Allow SSH)" />
            <div class="fw-zgrid">
              <label class="fw-zf"><span class="hint">From zone</span><select bind:value={draft.src}><option value="">any</option>{#each zones as z}<option value={z.name}>{z.name}</option>{/each}</select></label>
              <label class="fw-zf"><span class="hint">To zone</span><select bind:value={draft.dest}><option value="">router</option>{#each zones as z}<option value={z.name}>{z.name}</option>{/each}</select></label>
              <label class="fw-zf"><span class="hint">Action</span><select bind:value={draft.target}>{#each POLICIES as p}<option value={p}>{p}</option>{/each}</select></label>
            </div>
            <div class="fw-zgrid">
              <label class="fw-zf"><span class="hint">Protocol</span><select aria-label="Protocol" bind:value={draft.proto}>{#each PROTOS as p}<option value={p.v}>{p.label}</option>{/each}</select></label>
              <div class="fw-zf" style="grid-column:span 2"><span class="hint">Dest ports</span><TagInput bind:value={draft.destPort} sep=" " placeholder="80, 443" validate={isPortOrRange} compact /></div>
            </div>
            <div class="mcard-actions">
              <button class="btn sm primary" on:click={() => void saveDraft()} disabled={busy}>Save</button>
              <button class="btn sm ghost" on:click={() => { draft = null; editId = null; }} disabled={busy}>Cancel</button>
            </div>
          </div>
        {/if}
        {#each rules as r, idx (r.id)}
          <div class="mcard" style={!r.enabled ? 'opacity:.62' : ''}>
            <div class="mcard-h">
              <b>{r.name || '(unnamed)'}</b>
              <div style="display:flex;align-items:center;gap:6px">
                <span class="chip">{r.target}</span>
                <span class="statechip {r.enabled ? 'st-ok' : 'st-paused'}">{r.enabled ? 'On' : 'Off'}</span>
              </div>
            </div>
            <div class="mcard-meta mono">
              <span>{r.src || 'any'} → {r.dest || 'any'}</span>
              <span>{r.proto === 'all' ? 'any' : r.proto}{r.destPort ? `:${r.destPort}` : ''}</span>
              {#if r.srcMac || r.srcIp || r.srcPort}<span>from {[r.srcMac, r.srcIp, r.srcPort && ':' + r.srcPort].filter(Boolean).join(' ')}</span>{/if}
            </div>
            {#if !$session.readOnly}
              <div class="mcard-actions">
                <button class="btn sm" on:click={() => editRule(r)} disabled={busy}>Edit</button>
                <button class="btn sm" on:click={() => toggleRule(r)} disabled={busy}>{r.enabled ? 'Disable' : 'Enable'}</button>
                <button class="btn icon-only ghost" on:click={() => moveRule(idx, -1)} disabled={busy || idx === 0} title="Move up">↑</button>
                <button class="btn icon-only ghost" on:click={() => moveRule(idx, 1)} disabled={busy || idx === rules.length - 1} title="Move down">↓</button>
                <button class="btn icon-only ghost" on:click={() => (removeTarget = r)} disabled={busy} title="Delete" aria-label="Delete rule {r.name || 'Unnamed'}">✕</button>
              </div>
            {/if}
          </div>
        {/each}
        {#if !rules.length && !draft}
          <div class="mcard-empty">No custom rules yet. Device blocks and parental schedules are managed on their own screens.</div>
        {/if}
      </div>
    </div>
  </div>

  <!-- Performance & Hardening -->
  {#if defaults}
    <div class="panel">
      <div class="panel-h"><h2>Performance &amp; Hardening</h2></div>
      <div class="panel-b">
        <div class="form-row"><div class="lbl">Software Flow Offloading<Help text="Speeds up routing on gigabit connections by bypassing full netfilter inspection for established flows. Note: incompatible with SQM QoS on some builds." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={defaults.flowOffload} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        {#if defaults.flowOffload}
          <div class="form-row"><div class="lbl">Hardware Flow Offloading<Help text="Offloads NAT/routing to supported switch/SoC hardware (e.g. MediaTek PPE). Disable if you use SQM or per-IP accounting." /></div>
            <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={defaults.hwOffload} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        {/if}
        <div class="form-row"><div class="lbl">SYN-flood protection<Help text="Guards the router against TCP SYN flood denial-of-service attacks." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={defaults.synFlood} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        <div class="form-row" style="border:0"><div class="lbl">Drop invalid packets<Help text="Drops malformed or out-of-state packets early." /></div>
          <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={defaults.dropInvalid} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div></div>
        {#if !$session.readOnly}<div class="form-actions"><button class="btn primary" on:click={applyDefaults} disabled={busy}>Apply</button></div>{/if}
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="none" rows={[
    { what: 'Zone policies, masquerading & inter-zone forwarding', luci: 'Network → Firewall → General Settings (Zones)', config: '/etc/config/firewall' },
    { what: 'Custom traffic rules (allow/reject/drop, reorder, delete)', luci: 'Network → Firewall → Traffic Rules', config: '/etc/config/firewall' },
    { what: 'Flow offloading, SYN-flood protection & drop invalid packets', luci: 'Network → Firewall → General Settings', config: '/etc/config/firewall' }
  ]} />
{/if}

<Modal
  open={ruleConfirmOpen}
  title="Confirm high-risk firewall rule"
  confirmLabel="Apply with rollback timer"
  danger={true}
  {busy}
  onConfirm={async () => { await executeSaveDraft(ruleConfirmWarnings); }}
  onCancel={() => { ruleConfirmOpen = false; }}
>
  <ul style="margin:0 0 8px;padding-left:18px;display:grid;gap:6px;font-size:13px;line-height:1.45">
    {#each ruleConfirmWarnings as w}<li>{w}</li>{/each}
  </ul>
  <p class="hint" style="margin:0">If this rule blocks your connection to Flux, OpenWrt will roll back the change automatically.</p>
</Modal>

<style>
  .fw-zgrid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .fw-zf { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .fw-zf select { width: 100%; min-width: 0; }
  @media (max-width: 420px) { .fw-zgrid { grid-template-columns: 1fr 1fr; } }
  .chip-x { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0 2px; font-size: 11px; }
  tr.offline b { color: var(--muted); }
  tr.srcrow td { border-top: 0; padding-top: 0; }
  tr.srcrow input { margin-right: 6px; }
</style>

<Modal
  open={!!removeTarget}
  title="Delete firewall rule?"
  message={removeTarget ? `Delete "${removeTarget.name || 'Unnamed'}"? Traffic it ${removeTarget.target === 'ACCEPT' ? 'allowed will fall back to the zone defaults (often blocked)' : 'blocked will be allowed again by the zone defaults'}. You can undo it from the rollback timer.` : ''}
  confirmLabel="Delete rule"
  danger={true}
  {busy}
  onConfirm={async () => { if (removeTarget) await removeRule(removeTarget); }}
  onCancel={() => { removeTarget = null; }}
/>
