<script lang="ts">
  import { onMount } from 'svelte';
  import {
    listServices, runServiceAction, loadCronTasks, saveCronTasks,
    type RcService, type RcAction, type CronTask
  } from '../lib/services';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import LuciMap from '../components/LuciMap.svelte';

  let tab: 'svc' | 'cron' = 'svc';
  let available = true;
  let services: RcService[] = [];
  let tasks: CronTask[] = [];
  let loading = true;
  let busy = '';
  let query = '';

  // Cron builder draft
  let cronPreset = '0 4 * * *';
  let cronCmd = '';

  async function load() {
    loading = true;
    try {
      const [s, c] = await Promise.all([
        listServices(),
        loadCronTasks().catch(() => [] as CronTask[])
      ]);
      available = s.available;
      services = s.services;
      tasks = c;
    } finally {
      loading = false;
    }
  }
  onMount(load);

  $: filtered = services.filter((s) =>
    !query || s.name.toLowerCase().includes(query.toLowerCase()) || s.desc.toLowerCase().includes(query.toLowerCase())
  );

  async function act(name: string, action: RcAction) {
    busy = `${name}:${action}`;
    try {
      await runServiceAction(name, action);
      toast(`${name}: ${action} done`);
      await load();
    } catch {
      toast(`Could not ${action} ${name}`, 'error');
    } finally {
      busy = '';
    }
  }

  async function addTask() {
    if (!cronCmd.trim()) { toast('Enter a command to schedule', 'error'); return; }
    if (!/^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/.test(cronPreset.trim())) {
      toast('Cron schedule must have 5 fields (e.g. 0 4 * * *)', 'error'); return;
    }
    busy = 'cron';
    try {
      const next = [...tasks, { raw: `${cronPreset.trim()} ${cronCmd.trim()}`, schedule: cronPreset.trim(), command: cronCmd.trim(), isSystemManaged: false }];
      await saveCronTasks(next);
      cronCmd = '';
      toast('Scheduled task saved');
      await load();
    } catch {
      toast('Could not save scheduled task', 'error');
    } finally {
      busy = '';
    }
  }

  async function removeTask(idx: number) {
    busy = 'cron';
    try {
      const next = tasks.filter((_, i) => i !== idx);
      await saveCronTasks(next);
      toast('Scheduled task removed', 'info');
      await load();
    } catch {
      toast('Could not remove task', 'error');
    } finally {
      busy = '';
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Storage &amp; Services</div>
    <h1>Services &amp; Tasks</h1>
    <p>Start, stop, or auto-start router services and manage scheduled tasks.</p>
  </div>
</div>

<div class="seg">
  <button class:active={tab === 'svc'} on:click={() => (tab = 'svc')}>Startup Services</button>
  <button class:active={tab === 'cron'} on:click={() => (tab = 'cron')}>Scheduled Tasks ({tasks.length})</button>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:10px"><div class="skel" style="height:44px"></div><div class="skel" style="height:44px"></div></div></div>
{:else if tab === 'svc'}
  {#if !available}
    <div class="panel"><div class="panel-b"><p class="hint" style="margin:0">The <span class="mono">rc</span> ubus service manager is not available or not granted in this router's ACL.</p></div></div>
  {:else}
    <div class="panel">
      <div class="panel-h">
        <h2>Init Services</h2>
        <input class="tsearch" type="search" bind:value={query} placeholder="Filter services…" />
        <span class="sub">{filtered.length}</span>
      </div>
      <div style="overflow-x:auto"><table class="clients">
        <thead><tr><th>Service</th><th>Status</th><th>Boot</th><th style="text-align:right">Controls</th></tr></thead>
        <tbody>
          {#each filtered as s (s.name)}
            <tr style="cursor:default">
              <td><b>{s.name}</b>{#if s.desc}<div class="hint">{s.desc}</div>{/if}</td>
              <td><span class="statechip {s.running ? 'st-ok' : 'st-sched'}">{s.running ? 'Running' : 'Stopped'}</span></td>
              <td>
                <button class="btn sm" disabled={$session.readOnly || !!busy} on:click={() => act(s.name, s.enabled ? 'disable' : 'enable')}>
                  {s.enabled ? 'Enabled' : 'Disabled'}
                </button>
              </td>
              <td style="text-align:right;white-space:nowrap">
                {#if !$session.readOnly}
                  <button class="btn sm" disabled={!!busy} on:click={() => act(s.name, s.running ? 'restart' : 'start')}>
                    {s.running ? 'Restart' : 'Start'}
                  </button>
                  {#if s.running}
                    <button class="btn sm ghost" disabled={!!busy} on:click={() => act(s.name, 'stop')}>Stop</button>
                  {/if}
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table></div>
    </div>
  {/if}
{:else}
  <div class="panel" style="max-width:780px">
    <div class="panel-h"><h2>Cron Jobs</h2><span class="sub">/etc/crontabs/root</span></div>
    <div class="panel-b">
      {#each tasks as t, i}
        <div class="kv">
          <span class="l mono"><b>{t.schedule}</b></span>
          <span class="r mono">{t.command}
            {#if !$session.readOnly && !t.isSystemManaged}
              <button class="btn icon-only ghost" on:click={() => removeTask(i)} disabled={busy === 'cron'}>✕</button>
            {/if}
          </span>
        </div>
      {/each}
      {#if !tasks.length}<p class="hint" style="margin:0 0 12px">No scheduled tasks configured.</p>{/if}

      {#if !$session.readOnly}
        <div style="border-top:1px solid var(--line-soft);margin-top:14px;padding-top:14px;display:grid;gap:10px">
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <select bind:value={cronPreset}>
              <option value="0 * * * *">Every hour</option>
              <option value="0 4 * * *">Daily at 04:00</option>
              <option value="0 4 * * 0">Weekly (Sunday 04:00)</option>
              <option value="*/15 * * * *">Every 15 minutes</option>
            </select>
            <input type="text" class="mono" bind:value={cronPreset} style="flex:0 1 140px;min-width:100px" placeholder="* * * * *" />
            <input type="text" class="mono" bind:value={cronCmd} placeholder="Command (e.g. /sbin/wifi down)" style="flex:1 1 180px;min-width:0" />
            <button class="btn primary" on:click={addTask} disabled={busy === 'cron'}>Add task</button>
          </div>
        </div>
      {/if}
    </div>
  </div>
{/if}

{#if !loading}
<LuciMap maxWidth="780px" rows={tab === 'svc'
  ? [
      { what: 'Enable, disable, start, stop, or restart init.d services', luci: 'System → Startup → Initscripts', config: '/etc/init.d/*' }
    ]
  : [
      { what: 'Add or delete scheduled cron jobs', luci: 'System → Scheduled Tasks', config: '/etc/crontabs/root' }
    ]} />
{/if}
