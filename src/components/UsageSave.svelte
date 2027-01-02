<script lang="ts">
  // Usage History: keep the vnStat / nlbwmon totals across restarts (lib/usageSave.ts). Same words and
  // look as Speed & Uptime > Monitoring & Storage Options.
  import { onMount } from 'svelte';
  import { errorText } from '../lib/errors';
  import { tr } from '../lib/i18n';
  import { session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { loadUsageSave, setUsageSave } from '../lib/usageSave';
  import Help from './Help.svelte';
  import Loading from './Loading.svelte';

  /** null = not read yet, or this user may not read it: nothing is shown. */
  let on: boolean | null = $state(null);
  let busy = $state(false);
  /** Until the first answer: the card may still come. */
  let reading = $state(true);

  onMount(async () => {
    on = await loadUsageSave();
    reading = false;
  });

  async function toggle(e: Event & { currentTarget: HTMLInputElement }) {
    const box = e.currentTarget;
    const want = box.checked;
    busy = true;
    try {
      await setUsageSave(want);
      toast(
        want
          ? tr('usageSave.turnedOn', 'Usage totals are saved to storage')
          : tr('usageSave.turnedOff', 'Usage totals stay in memory only. The saved copy was deleted.')
      );
    } catch (err) {
      toast(errorText(err, tr('usageSave.failed', 'Could not change how usage totals are saved.')), 'error');
    } finally {
      on = await loadUsageSave(); // show what the router has, not what was asked
      box.checked = Boolean(on);
      busy = false;
    }
  }
</script>

{#if reading}
  <Loading at="usage-save" />
{:else if on !== null}
  <div class="panel usage-save">
    <div class="panel-h">
      <h2>
        {tr('monitorSettings.saveAcrossReboots', 'Save across reboots')}<Help
          text={tr(
            'usageSave.help',
            'Off (default): totals stay in memory (RAM), with no storage wear, and start again from zero after a restart. On: they are copied to /etc/flux/usage/ every 6 hours, at each restart and before a firmware update, and put back at start-up. After a power cut you lose at most the last 6 hours.'
          )}
        />
      </h2>
      <div class="usage-save-ctl">
        <span class="statechip {on ? 'st-sched' : 'st-ok'}">
          {on ? tr('monitorSettings.savedToStorage', 'Saved to storage') : tr('monitorSettings.ramOnly', 'RAM-only')}
        </span>
        <label class="toggle">
          <input
            aria-label={tr('usageSave.toggle', 'Save usage totals across reboots')}
            type="checkbox"
            checked={on}
            disabled={busy || $session.readOnly}
            onchange={toggle}
          /><span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
  </div>
{/if}

<style>
  .usage-save {
    margin-bottom: 16px;
  }
  .usage-save .panel-h {
    border-bottom: 0;
  }
  .usage-save-ctl {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-left: auto;
  }
</style>
