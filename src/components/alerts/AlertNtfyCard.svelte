<script lang="ts">
  // Alerts tab, ntfy channel: write-only fields (saved values are never shown), test, remove (U-TD6a).
  import { tr } from '../../lib/i18n';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { saveAlerts, validateAlerts, type AlertChannels, type AlertSettings } from '../../lib/alerts';
  import PasswordInput from '../PasswordInput.svelte';
  import Modal from '../Modal.svelte';
  import Help from '../Help.svelte';
  import AlertChannelSwitch from './AlertChannelSwitch.svelte';
  import AlertTestButton from './AlertTestButton.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    /** "Send alerts" is on; off locks only the switch, the details stay editable. */
    sending: boolean;
    settings: AlertSettings;
    channels: AlertChannels;
    onSaved: (ch: AlertChannels) => void;
  }
  let { sending, settings, channels, onSaved }: Props = $props();

  let url = $state('');
  let topic = $state('');
  let token = $state('');
  let busy = $state(false);
  let removeOpen = $state(false);

  // Details saved for the first time switch the channel on.
  const on = $derived(!channels.ntfyConfigured || channels.ntfyOn);
  const edit = $derived({ ntfyUrl: url, ntfyTopic: topic, ntfyToken: token, ntfyOn: on });
  const errs = $derived(validateAlerts({ ...settings, enabled: false }, edit, channels));
  const dirty = $derived(!!(url.trim() || topic.trim() || token.trim()));
  const fieldErr = $derived(errs.ntfyUrl || errs.ntfyTopic || errs.ntfyToken);

  async function run(e: Parameters<typeof saveAlerts>[1], done: string) {
    busy = true;
    try {
      const ch = await saveAlerts(settings, e, channels);
      url = '';
      topic = '';
      token = '';
      removeOpen = false;
      toast(done, 'success');
      onSaved(ch);
    } catch (err) {
      toast(errorText(err, tr('alerts.saveFailed', 'Could not save alerts')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="panel narrow">
  <div class="panel-h">
    <h2>
      {tr('alerts.ntfyName', 'ntfy')}<Help
        text={tr(
          'alerts.ntfyHelp',
          'Push notifications through ntfy.sh or your own ntfy server. Install the ntfy app and subscribe to the same topic.'
        )}
      />
    </h2>
    <AlertChannelSwitch
      channel="ntfy"
      name={tr('alerts.ntfyName', 'ntfy')}
      {sending}
      {settings}
      {channels}
      bind:busy
      {onSaved}
    />
  </div>
  <div class="panel-b">
    <div class="form-row">
      <label class="lbl" for="al-nu">
        {tr('alerts.ntfyServer', 'Server')}<small>
          {channels.ntfyConfigured ? tr('alerts.keepHint', 'Leave empty to keep the saved value') : 'https://ntfy.sh'}
        </small>
      </label>
      <div class="ctl">
        <div class="al-field">
          <input
            id="al-nu"
            type="url"
            bind:value={url}
            placeholder={channels.ntfyUrl || 'https://ntfy.sh'}
            disabled={busy}
          />
        </div>
        {#if errs.ntfyUrl}<p class="al-err" role="alert">{errs.ntfyUrl}</p>{/if}
      </div>
    </div>
    <div class="form-row">
      <label class="lbl" for="al-nt">
        {tr('alerts.ntfyTopic', 'Topic')}<small>
          {tr('alerts.topicHint', 'Anyone who knows it can read the alerts: treat it like a password')}
        </small>
      </label>
      <div class="ctl">
        <div class="al-field">
          <PasswordInput
            id="al-nt"
            maxLen={64}
            bind:value={topic}
            autocomplete="off"
            placeholder={channels.ntfyConfigured
              ? tr('alertsCard.saved', '•••• (saved)')
              : tr('alerts.topicExample', 'my-router-alerts')}
            disabled={busy}
          />
        </div>
        {#if errs.ntfyTopic}<p class="al-err" role="alert">{errs.ntfyTopic}</p>{/if}
      </div>
    </div>
    <div class="form-row">
      <label class="lbl" for="al-nk">
        {tr('alerts.ntfyToken', 'Access token')}<small>
          {tr('alerts.ntfyTokenHint', 'Only for protected topics; sent over HTTPS only')}
        </small>
      </label>
      <div class="ctl">
        <div class="al-field">
          <PasswordInput
            id="al-nk"
            maxLen={256}
            bind:value={token}
            autocomplete="new-password"
            placeholder={channels.ntfyTokenSet
              ? tr('alertsCard.saved', '•••• (saved)')
              : tr('alertsCard.optional', 'Optional')}
            disabled={busy}
          />
        </div>
        {#if errs.ntfyToken}<p class="al-err" role="alert">{errs.ntfyToken}</p>{/if}
      </div>
    </div>
    <div class="form-actions">
      {#if channels.ntfyConfigured}
        <button class="btn danger al-left" type="button" onclick={() => (removeOpen = true)} disabled={busy}>
          <Icon name="i-trash" size={14} />
          {tr('alerts.remove', 'Remove')}
        </button>
        <AlertTestButton disabled={busy || dirty || !on} />
      {/if}
      <button
        class="btn primary"
        type="button"
        onclick={() => run(edit, tr('alerts.ntfySaved', 'ntfy saved'))}
        disabled={busy || !dirty || !!fieldErr}
      >
        {busy ? tr('common.saving', 'Saving…') : tr('common.save', 'Save')}
      </button>
    </div>
  </div>
</div>

<Modal
  open={removeOpen}
  danger={true}
  title={tr('alerts.removeNtfyTitle', 'Remove ntfy?')}
  message={tr(
    'alerts.removeNtfyMsg',
    'Deletes the saved server, topic and token from the router. Alerts then go only to Telegram, if it is set up and on.'
  )}
  confirmLabel={tr('alerts.remove', 'Remove')}
  cancelLabel={tr('common.cancel', 'Cancel')}
  {busy}
  onCancel={() => (removeOpen = false)}
  onConfirm={() => run({ clearNtfy: true }, tr('alerts.ntfyRemoved', 'ntfy removed'))}
/>

<style>
  .al-err {
    margin: 6px 0 0;
    color: var(--crit-text);
    font-size: 12.5px;
  }
  /* One width for every field in the card (PasswordInput otherwise sizes itself to its content). */
  .al-field {
    width: 100%;
    max-width: 320px;
  }
  .al-field > input,
  .al-field :global(.pw-outer) {
    width: 100%;
  }
  .al-left {
    margin-right: auto;
  }
</style>
