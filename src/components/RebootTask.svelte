<script lang="ts">
  // The scheduled reboot in the list of tasks. It is one line of the crontab, shared with Administration:
  // a change here shows there and the other way round, with the same choice of day and time.
  import { tr } from '../lib/i18n';
  import { errorText } from '../lib/errors';
  import { DEFAULT_PICK, describePick } from '../lib/cronPick';
  import { rebootOf, rebootTimeProblem, saveRebootSchedule, type RebootSchedule } from '../lib/system';
  import { go, session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import Icon from './Icon.svelte';
  import RebootWhen from './RebootWhen.svelte';

  interface Props {
    schedule: string;
    disabled?: boolean;
    /** Reads the list again. */
    onChanged: () => Promise<void>;
  }
  let { schedule, disabled = false, onChanged }: Props = $props();

  const now = $derived(rebootOf(schedule));
  const words = $derived(
    now
      ? describePick({
          ...DEFAULT_PICK,
          repeat: now.day === '*' ? 'day' : 'week',
          weekday: now.day,
          hour: now.hour,
          minute: now.minute
        })
      : tr('rebootTask.byHand', 'A schedule set by hand')
  );
  let edit = $state<RebootSchedule | null>(null);
  let busy = $state(false);

  async function save(next: RebootSchedule, done: string, failed: string) {
    busy = true;
    try {
      await saveRebootSchedule(next);
      edit = null;
      toast(done);
      await onChanged();
    } catch (e) {
      toast(errorText(e, failed), 'error');
    } finally {
      busy = false;
    }
  }
  const change = () =>
    edit &&
    save(
      $state.snapshot(edit),
      tr('rebootTask.saved', 'Scheduled reboot saved'),
      tr('rebootTask.notSaved', 'Could not save the scheduled reboot')
    );
  const remove = () =>
    save(
      { enabled: false, hour: 4, minute: 0, day: '*' },
      tr('rebootTask.removed', 'Scheduled reboot removed'),
      tr('rebootTask.notRemoved', 'Could not remove the scheduled reboot')
    );
</script>

<div class="devrow2 u-cursor-default u-flex-wrap" data-reboot-task>
  <div class="what">
    <b>{tr('adminLedsSchedule.scheduledReboot', 'Scheduled reboot')}</b>
    <small>{words} <code>{schedule}</code></small>
    <button class="link-btn" type="button" onclick={() => go('system-admin', 'administration')}>
      {tr('rebootTask.also', 'Also under Administration ›')}
    </button>
  </div>
  {#if !$session.readOnly}
    {#if edit}
      <div class="form">
        <RebootWhen bind:sched={edit} disabled={busy} />
        <span class="acts">
          <button class="btn sm" type="button" onclick={() => (edit = null)} disabled={busy}>
            {tr('common.cancel', 'Cancel')}
          </button>
          <button
            class="btn sm primary"
            type="button"
            onclick={change}
            disabled={busy || rebootTimeProblem(edit) !== ''}
          >
            {busy ? tr('common.saving', 'Saving…') : tr('common.save', 'Save')}
          </button>
        </span>
      </div>
    {:else}
      <span class="acts">
        <button
          class="btn sm"
          type="button"
          onclick={() => (edit = now ?? { enabled: true, hour: 4, minute: 0, day: '*' })}
          disabled={busy || disabled}
          aria-label={tr('rebootTask.edit', 'Change the scheduled reboot')}
        >
          <Icon name="i-edit" size={14} />
          {tr('common.edit', 'Edit')}
        </button>
        <button
          class="btn sm danger"
          type="button"
          onclick={remove}
          disabled={busy || disabled}
          aria-label={tr('rebootTask.remove', 'Remove the scheduled reboot')}
        >
          <Icon name="i-trash" size={14} />
          {tr('common.remove', 'Remove')}
        </button>
      </span>
    {/if}
  {/if}
</div>

<style>
  .what {
    flex: 1 1 200px;
    min-width: 0;
  }
  .what small {
    display: block;
    color: var(--muted);
  }
  .form {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    width: 100%;
  }
  .form :global(select) {
    width: auto;
  }
  .what code {
    margin-left: 6px;
    padding: 2px 7px;
    border-radius: 7px;
    background: var(--accent-soft);
    color: var(--accent-text);
    font-family: ui-monospace, monospace;
    white-space: nowrap;
  }
  .what .link-btn {
    margin-top: 4px;
    padding: 0;
    font-size: 12.5px;
  }
  .acts {
    display: flex;
    flex: 0 1 232px;
    gap: 8px;
    margin-left: auto;
  }
  /* Two buttons of the usual width; at 320 px both a little narrower. */
  .acts .btn {
    flex: 1 1 112px;
    min-width: 0;
  }
</style>
