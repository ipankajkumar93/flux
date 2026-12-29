<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { errorText } from '../lib/errors';
  // Services like firewall/network set things up and exit: nothing stays running, which is normal.
  const ONE_SHOT_HELP = 'Sets things up when started, then exits; no process keeps running. This is normal.';
  import { pageMeta, goSub, subPath } from '../lib/stores';
  import { pickTab } from '../lib/subTabs';
  import { onMount } from 'svelte';
  import {
    listServices, runServiceAction, serviceActionTookEffect, loadCronTasks, addCronTask, removeCronTask, serviceActionRisk,
    type RcService, type RcAction, type CronTask
  } from '../lib/services';
  import Modal from '../components/Modal.svelte';
  import { toast } from '../lib/toast';
  import { session } from '../lib/stores';
  import LuciMap from '../components/LuciMap.svelte';
  import LoadFailed from '../components/LoadFailed.svelte';
  import Icon from '../components/Icon.svelte';

  const tab = $derived(pickTab($subPath[0], ['startup-services', 'scheduled-tasks']));
  let available = $state(true);
  let services = $state<RcService[]>([]);
  let tasks = $state<CronTask[]>([]);
  let tasksError = $state('');
  let loading = $state(true);
  let loadError = $state('');
  let busy = $state('');
  let pending: { name: string; action: RcAction; message: string } | null = $state(null);
  let query = $state('');

  // Cron builder draft
  let cronPreset = $state('0 4 * * *');
  let cronCmd = $state('');

  async function load() {
    loading = true;
    try {
      const [s, c] = await Promise.all([
        listServices(),
        loadCronTasks().then((list) => ({ list, error: '' }), (e: unknown) => ({ list: [] as CronTask[], error: errorText(e, tr('services.noAnswer', 'no answer')) }))
      ]);
      available = s.available;
      services = s.services;
      tasks = c.list;
      tasksError = c.error;
      loadError = '';
    } catch (e) {
      loadError = tr('services.couldNotReadTheRouter', 'Could not read the router\'s services: {v}', { v: errorText(e, tr('services.noAnswer', 'no answer')) });
    } finally {
      loading = false;
    }
  }
  onMount(load);

  let filtered = $derived(services.filter((s) =>
    !query || s.name.toLowerCase().includes(query.toLowerCase()) || s.desc.toLowerCase().includes(query.toLowerCase())
  ));

  /** Ask first when the action has a real consequence; refuse lifeline stops/disables. */
  function request(name: string, action: RcAction) {
    const risk = serviceActionRisk(name, action);
    if (risk.blocked) { toast(risk.blocked, 'error'); return; }
    if (risk.confirm) { pending = { name, action, message: risk.confirm }; return; }
    void act(name, action);
  }
  const canStop = (name: string) => !serviceActionRisk(name, 'stop').blocked;
  const canDisable = (name: string) => !serviceActionRisk(name, 'disable').blocked;

  async function act(name: string, action: RcAction) {
    pending = null;
    busy = `${name}:${action}`;
    try {
      await runServiceAction(name, action);
      await load();
      if (serviceActionTookEffect(action, services.find((x) => x.name === name))) toast(tr('services.done', '{name}: {action} done', { name, action }));
      else toast(tr('services.wasSentButTheService', '{name}: {action} was sent, but the service does not show the expected state', { name, action }), 'error');
    } catch (e) {
      toast(/cannot be/.test(errorText(e, '')) ? errorText(e, '') : `Could not ${action} ${name}`, 'error');
    } finally {
      busy = '';
    }
  }

  async function addTask() {
    if (!cronCmd.trim()) { toast(tr('services.enterACommandToSchedule', 'Enter a command to schedule'), 'error'); return; }
    if (!/^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/.test(cronPreset.trim())) {
      toast(tr('services.cronScheduleMustHave5', 'Cron schedule must have 5 fields (e.g. 0 4 * * *)'), 'error'); return;
    }
    busy = 'cron';
    try {
      await addCronTask({ schedule: cronPreset.trim(), command: cronCmd.trim() });
      cronCmd = '';
      toast(tr('services.scheduledTaskSaved', 'Scheduled task saved'));
      await load();
    } catch {
      toast(tr('services.couldNotSaveScheduledTask', 'Could not save scheduled task'), 'error');
    } finally {
      busy = '';
    }
  }

  async function removeTask(idx: number) {
    busy = 'cron';
    try {
      const task = tasks[idx];
      if (!task) return;
      await removeCronTask(task);
      toast(tr('services.scheduledTaskRemoved', 'Scheduled task removed'), 'info');
      await load();
    } catch {
      toast(tr('services.couldNotRemoveTask', 'Could not remove task'), 'error');
    } finally {
      busy = '';
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('services.startStopOrAutoStart', 'Start, stop, or auto-start router services and manage scheduled tasks.')}</p>
  </div>
</div>

<div class="seg" use:tabStrip>
  <button class:active={tab === 'startup-services'} onclick={() => goSub([])}>{tr('services.startupServices', 'Startup Services')}</button>
  <button class:active={tab === 'scheduled-tasks'} onclick={() => goSub(['scheduled-tasks'])}>{tasksError ? tr('services.scheduledTasksUnread', 'Scheduled Tasks') : tr('services.scheduledTasks', 'Scheduled Tasks ({count})', { count: tasks.length })}</button>
</div>

{#if loading}
  <div class="panel"><div class="panel-b u-grid u-gap-10"><div class="skel u-h-44"></div><div class="skel u-h-44"></div></div></div>
{:else if loadError}
  <div class="panel"><div class="panel-b u-text-center u-p-40"><p class="u-c-crit-text u-m-0-0-14">{loadError}</p><button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else if tab === 'startup-services'}
  {#if !available}
    <div class="panel"><div class="panel-b"><p class="hint u-m-0">{tr('services.the', 'The')} <span class="mono">{tr('services.rc', 'rc')}</span> {tr('services.ubusServiceManagerIsNot', 'ubus service manager is not available or not granted in this router\'s ACL.')}</p></div></div>
  {:else}
    <div class="panel">
      <div class="panel-h">
        <h2>{tr('services.initServices', 'Init Services')}</h2>
        <div class="u-flex u-items-center u-gap-10 u-flex-wrap">
          <span class="statechip st-ok">{tr('services.running2', '{count} / {count2} running', { count: filtered.filter((s) => s.running).length, count2: filtered.length })}</span>
          <input class="tsearch" type="search" aria-label={tr('services.filterServices2', 'Filter services')} bind:value={query} placeholder={tr('services.filterServices', 'Filter services…')} />
        </div>
      </div>
      <div class="tbl-desktop u-ox-auto"><table class="clients">
        <thead><tr><th>{tr('services.service', 'Service')}</th><th>{tr('common.status', 'Status')}</th><th>{tr('services.boot2', 'Boot')}</th><th class="u-text-right">{tr('services.controls', 'Controls')}</th></tr></thead>
        <tbody>
          {#each filtered as s (s.name)}
            <tr class="u-cursor-default">
              <td><b>{s.name}</b>{#if s.desc}<div class="hint">{s.desc}</div>{/if}</td>
              <td><span class="statechip {s.running ? 'st-ok' : s.noBackgroundTask ? 'st-gw' : 'st-sched'}" title={s.noBackgroundTask ? ONE_SHOT_HELP : ''}>{s.running ? tr('services.running', 'Running') : s.noBackgroundTask ? tr('services.applied', 'Applied') : tr('services.stopped', 'Stopped')}</span></td>
              <td>
                <button class="btn sm" disabled={$session.readOnly || !!busy || (s.enabled && !canDisable(s.name))}
                  title={s.enabled && !canDisable(s.name) ? serviceActionRisk(s.name, 'disable').blocked : ''}
                  onclick={() => request(s.name, s.enabled ? 'disable' : 'enable')}>
                  {s.enabled ? tr('services.enabled', 'Enabled') : tr('common.disabled', 'Disabled')}
                </button>
              </td>
              <td class="u-text-right u-ws-nowrap">
                {#if !$session.readOnly}
                  <!-- Fixed slots so Restart/Start line up whether or not the row can be stopped. -->
                  <span class="svc-ctl">
                    <button class="btn sm" disabled={!!busy} onclick={() => request(s.name, s.running ? 'restart' : 'start')}>
                      <Icon name={s.running ? 'i-restart' : 'i-play'} size={14} />
                      {s.running ? tr('services.restart', 'Restart') : tr('services.start', 'Start')}
                    </button>
                    {#if s.running && canStop(s.name)}
                      <button class="btn sm danger" disabled={!!busy} onclick={() => request(s.name, 'stop')}><Icon name="i-stop" size={14} /> {tr('services.stop', 'Stop')}</button>
                    {/if}
                  </span>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table></div>
      <div class="mcard-list">
        {#each filtered as s (s.name)}
          <div class="mcard">
            <div class="mcard-h">
              <div><b>{s.name}</b>{#if s.desc}<div class="hint">{s.desc}</div>{/if}</div>
              <span class="statechip {s.running ? 'st-ok' : s.noBackgroundTask ? 'st-gw' : 'st-sched'}" title={s.noBackgroundTask ? ONE_SHOT_HELP : ''}>{s.running ? tr('services.running', 'Running') : s.noBackgroundTask ? tr('services.applied', 'Applied') : tr('services.stopped', 'Stopped')}</span>
            </div>
            <div class="mcard-actions">
              <button class="btn sm" disabled={$session.readOnly || !!busy || (s.enabled && !canDisable(s.name))}
                title={s.enabled && !canDisable(s.name) ? serviceActionRisk(s.name, 'disable').blocked : ''}
                onclick={() => request(s.name, s.enabled ? 'disable' : 'enable')}>
                {tr('services.boot', 'Boot: {v}', { v: s.enabled ? 'Enabled' : 'Disabled' })}
              </button>
              {#if !$session.readOnly}
                <button class="btn sm" disabled={!!busy} onclick={() => request(s.name, s.running ? 'restart' : 'start')}>
                  <Icon name={s.running ? 'i-restart' : 'i-play'} size={14} />
                  {s.running ? tr('services.restart', 'Restart') : tr('services.start', 'Start')}
                </button>
                {#if s.running && canStop(s.name)}
                  <button class="btn sm danger" disabled={!!busy} onclick={() => request(s.name, 'stop')}><Icon name="i-stop" size={14} /> {tr('services.stop', 'Stop')}</button>
                {/if}
              {/if}
            </div>
          </div>
        {/each}
        {#if !filtered.length}<div class="mcard-empty">{tr('services.noMatchingServicesFound', 'No matching services found.')}</div>{/if}
      </div>
    </div>
  {/if}
{:else}
  <div class="panel u-max-w-780">
    <div class="panel-h"><h2>{tr('services.cronJobs', 'Cron Jobs')}</h2>{#if !tasksError}<span class="statechip {tasks.length ? 'st-ok' : 'st-sched'}">{tr('services.tasksEtcCrontabsRoot', '{count} tasks · /etc/crontabs/root', { count: tasks.length })}</span>{/if}</div>
    {#if tasksError}
      <LoadFailed message={tr('services.couldNotReadTasks', 'Could not read the scheduled tasks: {v}', { v: tasksError })} busy={loading} onRetry={load} />
    {:else}
    <div class="panel-b">
      {#each tasks as t, i (i)}
        <div class="devrow2 u-cursor-default">
          <div><b class="mono">{t.schedule}</b><small class="mono u-break-break-all">{t.command}</small></div>
          {#if !$session.readOnly && !t.isSystemManaged}
            <button class="btn sm ghost" onclick={() => removeTask(i)} disabled={busy === 'cron'} aria-label={tr('services.removeTask', 'Remove task')}><Icon name="i-trash" size={14} /> {tr('common.remove', 'Remove')}</button>
          {/if}
        </div>
      {/each}
      {#if !tasks.length}<p class="hint u-m-0-0-12">{tr('services.noScheduledTasksConfigured', 'No scheduled tasks configured.')}</p>{/if}

      {#if !$session.readOnly}
        <div class="u-border-top-1-solid-line-soft u-mt-14 u-pt-14 u-grid u-gap-10">
          <div class="u-flex u-gap-8 u-flex-wrap">
            <select aria-label={tr('services.schedulePreset', 'Schedule preset')} bind:value={cronPreset}>
              <option value="0 * * * *">{tr('services.everyHour', 'Every hour')}</option>
              <option value="0 4 * * *">{tr('services.dailyAt0400', 'Daily at 04:00')}</option>
              <option value="0 4 * * 0">{tr('services.weeklySunday0400', 'Weekly (Sunday 04:00)')}</option>
              <option value="*/15 * * * *">{tr('services.every15Minutes', 'Every 15 minutes')}</option>
            </select>
            <input type="text" class="mono u-flex-0-1-140 u-min-w-100" bind:value={cronPreset} aria-label={tr('services.scheduleCronSyntax', 'Schedule (cron syntax)')} placeholder="* * * * *" />
            <input type="text" class="mono u-flex-1-1-180 u-min-w-0" bind:value={cronCmd} aria-label={tr('services.command', 'Command')} placeholder={tr('services.commandEGSbinWifi', 'Command (e.g. /sbin/wifi down)')} />
            <button class="btn primary" onclick={addTask} disabled={busy === 'cron'}>{tr('services.addTask', 'Add task')}</button>
          </div>
        </div>
      {/if}
    </div>
    {/if}
  </div>
{/if}

{#if !loading}
<LuciMap maxWidth="780px" rows={tab === 'startup-services'
  ? [
      { what: 'Enable, disable, start, stop, or restart init.d services', luci: 'System → Startup → Initscripts', config: '/etc/init.d/*' }
    ]
  : [
      { what: 'Add or delete scheduled cron jobs', luci: 'System → Scheduled Tasks', config: '/etc/crontabs/root' }
    ]} />
{/if}

<Modal
  open={!!pending}
  title={pending ? `${pending.action.charAt(0).toUpperCase()}${pending.action.slice(1)} ${pending.name}?` : ''}
  message={pending?.message || ''}
  confirmLabel={pending ? `${pending.action.charAt(0).toUpperCase()}${pending.action.slice(1)}` : tr('common.confirm', 'Confirm')}
  danger={pending?.action === 'stop' || pending?.action === 'disable'}
  busy={!!busy}
  onConfirm={async () => { if (pending) await act(pending.name, pending.action); }}
  onCancel={() => { pending = null; }}
/>

<style>
  .svc-ctl { display: inline-grid; grid-template-columns: 104px 84px; gap: 6px; justify-items: stretch; }
  .svc-ctl > .btn { min-width: 0; }
</style>
