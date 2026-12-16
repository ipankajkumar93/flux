<script lang="ts">
  import NotInstalled from '../components/NotInstalled.svelte';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Modal from '../components/Modal.svelte';
  import { loadDualWan, saveDualWan, DualWanReplaceNeeded, type DualWanState } from '../lib/dualwan';
  import { t } from '../lib/i18n';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let state: DualWanState | null = null;
  let orig = '';
  let loading = true;
  let error = '';
  let busy = false;
  // Sections of an mwan3 setup Flux did not create; non-empty = waiting for the user to confirm (C-07).
  let replaceSections: string[] = [];

  async function load() {
    loading = true;
    try { state = await loadDualWan(); orig = JSON.stringify(state); error = ''; }
    catch { error = 'Could not read the network configuration.'; }
    finally { loading = false; }
  }
  onMount(load);

  async function apply(replaceForeign = false): Promise<boolean> {
    if (!state) return false;
    if (state.mode !== 'off') {
      if (!state.primary || !state.backup) { toast('Pick both a primary and a backup connection'); return false; }
      if (state.primary === state.backup) { toast('Primary and backup must be different'); return false; }
    }
    busy = true;
    try {
      const mode = state.mode;
      const warnings = await saveDualWan(state.mode, state.primary, state.backup, {
        replaceForeign,
        trackIps: state.trackIps.trim().split(/[\s,;]+/).filter(Boolean)
      });
      await load(); // show what the router now holds before saying it worked (C-13)
      if (error) return false;
      toast(mode === 'off' ? 'Dual WAN turned off' : 'Dual WAN applied');
      for (const w of warnings) toast(w, 'error');
      return true;
    } catch (e) {
      if (e instanceof DualWanReplaceNeeded) { replaceSections = e.sections; return false; }
      toast((e instanceof Error && e.message) || 'Could not apply Dual WAN settings', 'error');
      return false;
    }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Dual WAN settings',
    isDirty: () => Boolean(state?.installed && orig && JSON.stringify(state) !== orig),
    save: () => apply(),
    discard: () => { if (orig) state = JSON.parse(orig); }
  }));
</script>

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Use a second internet connection for automatic backup, or share the load across both.</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading configuration…</div></div>
{:else if error || !state}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else if !state.installed}
  <NotInstalled feature="Dual WAN" pkg="mwan3" />
{:else}
  <div class="panel" style="max-width:720px">
    <div class="panel-h">
      <h2>Failover &amp; Load Balancing</h2>
      <span class="statechip {state.mode === 'off' ? 'st-sched' : 'st-ok'}">
        {state.mode === 'off' ? 'Off' : state.mode === 'failover' ? 'Failover Active' : 'Load Balance Active'}
      </span>
    </div>
    <div class="panel-b">
      {#if state.mode !== 'off'}
        <div class="ro-box" style="margin-bottom:14px">
          <div class="ro-row"><span class="ro-tag">{state.mode === 'balance' ? 'Uplink A' : 'Primary'}</span><span class="ro-val mono">{state.primary || '—'}</span></div>
          <div class="ro-row"><span class="ro-tag">{state.mode === 'balance' ? 'Uplink B' : 'Backup'}</span><span class="ro-val mono">{state.backup || '—'}</span></div>
          <div class="ro-row"><span class="ro-tag">Health check</span><span class="ro-sub">Pings {state.trackIps.split(/\s+/).filter(Boolean).join(' & ')} via mwan3</span></div>
        </div>
      {/if}
      <div class="form-row"><div class="lbl">Mode<Help text="Failover: use the backup only when the primary goes down. Load balance: use both at once, spreading connections across them. Off: single connection as normal." /></div>
        <div class="ctl"><select bind:value={state.mode}>
          <option value="off">Off (single connection)</option>
          <option value="failover">Failover (backup kicks in)</option>
          <option value="balance">Load balance (use both)</option>
        </select></div></div>

      {#if state.mode !== 'off'}
        <div class="form-row"><div class="lbl">{state.mode === 'balance' ? 'First connection' : 'Primary'}<Help text="The connection used first. Health is checked by pinging the addresses below." /></div>
          <div class="ctl"><select bind:value={state.primary}>{#each state.candidates as c, ki (ki)}<option value={c.name}>{c.name} ({c.proto})</option>{/each}</select></div></div>
        <div class="form-row"><div class="lbl">{state.mode === 'balance' ? 'Second connection' : 'Backup'}<Help text="The other connection. In failover it's used only when the primary fails; in load balance it carries traffic too." /></div>
          <div class="ctl"><select bind:value={state.backup}>{#each state.candidates as c, ki (ki)}<option value={c.name}>{c.name} ({c.proto})</option>{/each}</select></div></div>
        <div class="form-row"><div class="lbl">Health-check addresses<Help text="Public addresses pinged through each connection to decide whether it is up. Separate several with spaces." /></div>
          <div class="ctl"><input type="text" class="mono" bind:value={state.trackIps} spellcheck="false" style="width:min(280px,100%);min-width:0" /></div></div>
      {/if}

      {#if state.candidates.length < 2}
        <p class="hint" style="margin:0 0 4px">Only one internet-type interface is configured. Add a second WAN (for example a USB modem or a second port) on the Internet screen first.</p>
      {/if}

      <div class="form-actions"><button class="btn primary" on:click={() => apply()} disabled={busy}>{busy ? 'Applying…' : 'Apply'}</button></div>
    </div>
  </div>
  <details class="adv" style="max-width:720px"><summary>Advanced details</summary><div class="advb">Writes a clean <span class="mono">mwan3</span> config in <span class="mono">/etc/config/mwan3</span>: two tracked <span class="mono">interface</span>s (ping health check), two <span class="mono">member</span>s (equal metric = balance, stepped = failover), one <span class="mono">policy</span> and a catch-all <span class="mono">rule</span>. Applying rewrites these sections.</div></details>
  <LuciMap maxWidth="720px" rows={[
    { what: 'Failover / load-balance mode & primary / backup WAN interfaces', luci: 'Network → MultiWAN Manager → Interface / Member / Policy / Rule (status: Status → MultiWAN Manager)', config: '/etc/config/mwan3' }
  ]} />
{/if}

<Modal
  open={replaceSections.length > 0}
  title={t('dualwan.replaceTitle')}
  message={t('dualwan.replaceMessage', { sections: replaceSections.join(', ') })}
  confirmLabel={t('dualwan.replaceConfirm')}
  danger={true}
  {busy}
  onConfirm={() => { replaceSections = []; void apply(true); }}
  onCancel={() => { replaceSections = []; }}
/>
