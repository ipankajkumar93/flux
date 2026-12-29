<script lang="ts">
  // Alerts tab, Telegram channel: write-only fields (saved values are never shown), test, remove (U-TD6a).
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

  let token = $state('');
  let chat = $state('');
  let busy = $state(false);
  let removeOpen = $state(false);

  // Details saved for the first time switch the channel on.
  const on = $derived(!channels.tgConfigured || channels.tgOn);
  const edit = $derived({ tgToken: token, tgChatId: chat, tgOn: on });
  const errs = $derived(validateAlerts({ ...settings, enabled: false }, edit, channels));
  const dirty = $derived(!!(token.trim() || chat.trim()));
  const fieldErr = $derived(errs.tgToken || errs.tgChatId);

  async function run(e: Parameters<typeof saveAlerts>[1], done: string) {
    busy = true;
    try {
      const ch = await saveAlerts(settings, e, channels);
      token = '';
      chat = '';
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
      {tr('alerts.tgName', 'Telegram')}<Help
        text={tr(
          'alerts.tgHelp',
          'Create a bot with @BotFather, send it a message, then enter its token and your chat ID.'
        )}
      />
    </h2>
    <AlertChannelSwitch
      channel="tg"
      name={tr('alerts.tgName', 'Telegram')}
      {sending}
      {settings}
      {channels}
      bind:busy
      {onSaved}
    />
  </div>
  <div class="panel-b">
    <div class="form-row">
      <label class="lbl" for="al-tt">
        {tr('alerts.tgToken', 'Bot token')}<small>
          {channels.tgConfigured
            ? tr('alerts.keepHint', 'Leave empty to keep the saved value')
            : tr('alerts.tgTokenHint', 'From @BotFather')}
        </small>
      </label>
      <div class="ctl">
        <div class="al-field">
          <PasswordInput
            id="al-tt"
            maxLen={128}
            bind:value={token}
            autocomplete="new-password"
            placeholder={channels.tgConfigured
              ? tr('alertsCard.saved', '•••• (saved)')
              : tr('alerts.tgTokenExample', '123456:ABC…')}
            disabled={busy}
          />
        </div>
        {#if errs.tgToken}<p class="al-err" role="alert">{errs.tgToken}</p>{/if}
      </div>
    </div>
    <div class="form-row">
      <label class="lbl" for="al-tc">
        {tr('alerts.tgChat', 'Chat ID')}<small>{tr('alerts.tgChatHint', 'Your user, group or channel ID')}</small>
      </label>
      <div class="ctl">
        <div class="al-field">
          <input
            id="al-tc"
            type="text"
            inputmode="numeric"
            bind:value={chat}
            placeholder={channels.tgConfigured ? tr('alertsCard.saved', '•••• (saved)') : '-1001234567890'}
            disabled={busy}
          />
        </div>
        {#if errs.tgChatId}<p class="al-err" role="alert">{errs.tgChatId}</p>{/if}
      </div>
    </div>
    <div class="form-actions">
      {#if channels.tgConfigured}
        <button class="btn danger al-left" type="button" onclick={() => (removeOpen = true)} disabled={busy}>
          <Icon name="i-trash" size={14} />
          {tr('alerts.remove', 'Remove')}
        </button>
        <AlertTestButton disabled={busy || dirty || !on} />
      {/if}
      <button
        class="btn primary"
        type="button"
        onclick={() => run(edit, tr('alerts.tgSaved', 'Telegram saved'))}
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
  title={tr('alerts.removeTgTitle', 'Remove Telegram?')}
  message={tr(
    'alerts.removeTgMsg',
    'Deletes the saved bot token and chat ID from the router. Alerts then go only to ntfy, if it is set up and on.'
  )}
  confirmLabel={tr('alerts.remove', 'Remove')}
  cancelLabel={tr('common.cancel', 'Cancel')}
  {busy}
  onCancel={() => (removeOpen = false)}
  onConfirm={() => run({ clearTg: true }, tr('alerts.tgRemoved', 'Telegram removed'))}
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
