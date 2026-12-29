<script lang="ts">
  // Alerts tab, card 1: on/off, which events, quiet hours. Saves only these settings (U-TD6a).
  import { untrack } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { saveAlerts, validateAlerts, type AlertChannels, type AlertSettings } from '../../lib/alerts';
  import Help from '../Help.svelte';
  import { go } from '../../lib/stores';

  interface Props {
    settings: AlertSettings;
    channels: AlertChannels;
    /** Access point with the connectivity probe off: the internet alert cannot fire (HW-51). */
    wanNeedsProbe?: boolean;
    /** The "Send alerts" switch as shown, saved or not: the channel switches follow it at once. */
    onSending: (on: boolean) => void;
    onSaved: (s: AlertSettings, ch: AlertChannels) => void;
  }
  let { settings, channels, wanNeedsProbe = false, onSending, onSaved }: Props = $props();

  // The parent re-creates this card after each save ({#key}), so the form starts from the saved values once.
  let s = $state<AlertSettings>(untrack(() => ({ ...settings })));
  let busy = $state(false);
  $effect(() => onSending(s.enabled));

  const errs = $derived(validateAlerts(s, {}, channels));
  const dirty = $derived(JSON.stringify(s) !== JSON.stringify(settings));
  const canSave = $derived(dirty && !busy && !errs.quiet && !errs.channel);

  async function save() {
    if (!canSave) return;
    busy = true;
    try {
      const snap = $state.snapshot(s);
      const ch = await saveAlerts(snap, {}, channels);
      toast(tr('alerts.saved', 'Alert settings saved'), 'success');
      onSaved(snap, ch);
    } catch (e) {
      toast(errorText(e, tr('alerts.saveFailed', 'Could not save alerts')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="panel narrow">
  <div class="panel-h">
    <h2>{tr('alerts.eventsTitle', 'Alert events')}</h2>
    <span class="statechip {settings.enabled ? 'st-ok' : 'st-sched'}">
      {settings.enabled ? tr('alerts.on', 'On') : tr('alerts.off', 'Off')}
    </span>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">
        {tr('alerts.enable', 'Send alerts')}<Help
          text={tr('alerts.enableHelp', 'Messages go to every channel below that is on (ntfy, Telegram).')}
        />
      </div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            aria-label={tr('alerts.enable', 'Send alerts')}
            bind:checked={s.enabled}
            disabled={busy}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
    <div class="form-row">
      <div class="lbl">
        {tr('alerts.wan', 'Internet goes down or comes back')}
        {#if wanNeedsProbe}
          <small>
            {tr('alerts.wanNeedsProbe', 'On an access point this needs the Active connectivity probe')}
            (<button class="link-btn al-inline" type="button" onclick={() => go('speed-uptime')}
              >{tr('alerts.wanNeedsProbeLink', 'Speed & Uptime ›')}</button
            >)
          </small>
        {/if}
      </div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            aria-label={tr('alerts.wan', 'Internet goes down or comes back')}
            bind:checked={s.evWan}
            disabled={busy}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
    <div class="form-row">
      <div class="lbl">
        {tr('alerts.newDevice', 'A new device joins')}<small>
          {tr('alerts.newDeviceHint', 'Once per device, the first time it gets an address')}
        </small>
      </div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            aria-label={tr('alerts.newDevice', 'A new device joins')}
            bind:checked={s.evNewDevice}
            disabled={busy}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
    <div class="form-row">
      <div class="lbl">
        {tr('alerts.meshOffline', 'An access point goes offline')}<small>
          {tr('alerts.meshOfflineHint', 'Checked every 5 minutes; again when it is back')}
        </small>
      </div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            aria-label={tr('alerts.meshOffline', 'An access point goes offline')}
            bind:checked={s.evMesh}
            disabled={busy}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
    <div class="form-row">
      <label class="lbl" for="al-qf">
        {tr('alerts.quiet', 'Quiet hours')}<small>
          {tr('alerts.quietHint', 'No alerts in this window (router time). Leave empty for none.')}
        </small>
      </label>
      <div class="ctl">
        <div class="al-times">
          <input
            id="al-qf"
            type="time"
            bind:value={s.quietFrom}
            aria-label={tr('alerts.quietFrom', 'Quiet from')}
            disabled={busy}
          />
          <span class="al-to">{tr('alerts.to', 'to')}</span>
          <input type="time" bind:value={s.quietTo} aria-label={tr('alerts.quietTo', 'Quiet until')} disabled={busy} />
        </div>
        {#if errs.quiet}<p class="al-err" role="alert">{errs.quiet}</p>{/if}
      </div>
    </div>
    {#if errs.channel}<p class="al-err al-err-row" role="alert">{errs.channel}</p>{/if}
    <div class="form-actions">
      <button class="btn primary" type="button" onclick={save} disabled={!canSave}>
        {busy ? tr('common.saving', 'Saving…') : tr('common.save', 'Save')}
      </button>
    </div>
  </div>
</div>

<style>
  .al-times {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  /* Both times share one line down to 320 px instead of wrapping and leaving "to" behind. */
  .al-times input {
    flex: 1 1 0;
    min-width: 0;
    max-width: 140px;
  }
  .al-to {
    flex: 0 0 auto;
    color: var(--muted);
    font-size: 13px;
  }
  .al-err {
    margin: 6px 0 0;
    color: var(--crit-text);
    font-size: 12.5px;
  }
  /* Inline in the sentence: no side padding, so "(Speed & Uptime ›)" reads as one phrase. */
  .al-inline {
    padding: 0;
  }
  .al-err-row {
    margin-top: 12px;
  }
</style>
