<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { getClients, type Client } from '../lib/net';
  import { loadParental, pauseDevice, scheduleDevice, clearDevice, WEEKDAYS, type ParentalRule } from '../lib/parental';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';

  let clients: Client[] = [];
  let rules: Record<string, ParentalRule> = {};
  let loading = true;
  let error = '';
  let busy = false;
  let selId = '';
  let days: string[] = [...WEEKDAYS];
  let from = '21:00';
  let to = '07:00';
  let schedOrig = '';

  async function loadAll() {
    loading = true;
    try {
      [clients, rules] = await Promise.all([getClients().catch(() => []), loadParental()]);
      if (!selId && clients[0]) applySelect(clients[0]);
      error = '';
    } catch { error = 'Could not read configuration.'; }
    finally { loading = false; }
  }
  async function refresh() { rules = await loadParental(); }
  onMount(loadAll);

  function applySelect(c: Client) {
    selId = c.id;
    const r = rules[c.mac];
    if (r && r.mode === 'scheduled') { days = r.days.length ? [...r.days] : [...WEEKDAYS]; from = r.from; to = r.to; }
    else { days = [...WEEKDAYS]; from = '21:00'; to = '07:00'; }
    schedOrig = JSON.stringify({ days, from, to });
  }
  function select(c: Client) {
    if (c.id === selId) return;
    guardNavigation(() => applySelect(c), [parentalGuard]);
  }
  $: sel = clients.find((c) => c.id === selId) || null;
  $: selRule = sel ? rules[sel.mac] : undefined;

  function ruleRank(c: Client): number {
    const r = rules[c.mac];
    if (!r || r.mode === 'off') return 2;
    if (r.mode === 'paused') return 0;
    return 1;
  }
  $: sortedClients = [...clients].sort((a, b) => ruleRank(a) - ruleRank(b) || a.name.localeCompare(b.name));

  function status(c: Client): [string, string] {
    const r = rules[c.mac];
    if (!r || r.mode === 'off') return ['Allowed', 'st-ok'];
    if (r.mode === 'paused') return ['Paused', 'st-paused'];
    return ['Scheduled', 'st-sched'];
  }
  function toggleDay(d: string) { days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d]; }

  async function pause() {
    if (!sel) return; busy = true;
    try { await pauseDevice(sel.mac, sel.name, selRule?.ids ?? []); toast('Paused ' + sel.name); await refresh(); }
    catch { toast('Could not pause', 'error'); } finally { busy = false; }
  }
  async function resume() {
    if (!selRule) return; busy = true;
    try { await clearDevice(selRule.ids); toast('Resumed'); await refresh(); }
    catch { toast('Failed', 'error'); } finally { busy = false; }
  }
  async function saveSchedule(): Promise<boolean> {
    if (!sel) return false;
    if (days.length === 0) { toast('Select at least one day.', 'error'); return false; }
    busy = true;
    try {
      await scheduleDevice(sel.mac, sel.name, days, from, to, selRule?.ids ?? []);
      toast('Schedule saved');
      await refresh();
      schedOrig = JSON.stringify({ days, from, to });
      return true;
    }
    catch { toast('Failed', 'error'); return false; } finally { busy = false; }
  }
  const parentalGuard: UnsavedGuard = {
    label: 'Parental Controls schedule',
    isDirty: () => !$session.readOnly && Boolean(sel && schedOrig && JSON.stringify({ days, from, to }) !== schedOrig),
    save: saveSchedule,
    discard: () => {
      if (schedOrig) {
        const s = JSON.parse(schedOrig);
        days = s.days; from = s.from; to = s.to;
      }
    }
  };
  onDestroy(registerUnsavedGuard(parentalGuard));
  async function removeLimits() {
    if (!selRule) return; busy = true;
    try { await clearDevice(selRule.ids); toast('Limits removed', 'info'); await refresh(); }
    catch { toast('Failed', 'error'); } finally { busy = false; }
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">Security &amp; Firewall</div><h1>Parental Controls</h1><p>Pause a device's internet immediately or set bedtime/study-hour blocks (supports overnight schedules).</p></div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:120px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={loadAll}>Retry</button></div></div>
{:else}
  <div class="pc-grid">
    <div class="panel">
      <div class="panel-h"><h2>Devices</h2><span class="sub">{clients.length}</span></div>
      <div class="panel-b devlist">
        {#each sortedClients as c}
          {@const st = status(c)}
          <button class="devrow2" class:sel={c.id === selId} on:click={() => select(c)}>
            <span class="ic"><Icon name={c.kind} size={18} /></span>
            <span class="dn"><b>{c.name}</b><small>{c.ip}</small></span>
            <span class="statechip {st[1]}">{st[0]}</span>
          </button>
        {/each}
        {#if !clients.length}<p class="hint">No devices seen yet.</p>{/if}
      </div>
    </div>

    <div class="panel">
      <div class="panel-b">
        {#if sel}
          <div class="detail big" style="display:flex;gap:13px;align-items:center;padding-bottom:16px;border-bottom:1px solid var(--line-soft);margin-bottom:6px">
            <div class="devicon"><Icon name={sel.kind} size={24} /></div>
            <div><b style="font-size:15px">{sel.name}</b><div class="hint mono">{sel.mac} · {sel.ip}</div></div>
            {#if !$session.readOnly}
              {#if selRule && selRule.mode === 'paused'}
                <button class="btn" style="margin-left:auto" on:click={resume} disabled={busy}>Resume internet</button>
              {:else}
                <button class="btn primary" style="margin-left:auto" on:click={pause} disabled={busy}>Pause internet now</button>
              {/if}
            {/if}
          </div>

          <div class="form-row"><div class="lbl">Blocked days<Help text="Days the block applies." /></div>
            <div class="ctl"><div class="days">{#each WEEKDAYS as d}<button class="day" class:on={days.includes(d)} on:click={() => toggleDay(d)} disabled={$session.readOnly}>{d}</button>{/each}</div></div>
          </div>
          <div class="form-row"><div class="lbl">Blocked hours<Help text="Supports same-day (e.g. 14:00 to 16:00) AND overnight bedtime windows (e.g. 21:00 to 07:00)." /></div>
            <div class="ctl"><input type="time" bind:value={from} disabled={$session.readOnly} /> <span class="hint">to</span> <input type="time" bind:value={to} disabled={$session.readOnly} />
              {#if from > to}<span class="statechip st-sched">Overnight</span>{/if}
            </div>
          </div>
          {#if days.length === 0}<p class="hint" style="color:var(--warn);margin:4px 0 0">Select at least one day.</p>{/if}
          {#if !$session.readOnly}
            <div class="form-actions">
              {#if selRule}<button class="btn" on:click={removeLimits} disabled={busy}>Remove all limits</button>{/if}
              <button class="btn primary" on:click={saveSchedule} disabled={busy || days.length === 0}>Save schedule</button>
            </div>
          {/if}
        {:else}
          <p class="hint">Select a device.</p>
        {/if}
      </div>
    </div>
  </div>

  <LuciMap maxWidth="960px" rows={[
    { what: 'Pause/resume internet & blocked days/hours schedules per device MAC', luci: 'Network → Firewall → Traffic Rules', config: '/etc/config/firewall' }
  ]} />
{/if}
