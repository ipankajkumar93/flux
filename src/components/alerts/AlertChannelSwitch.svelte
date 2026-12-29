<script lang="ts">
  // Right side of an alert channel's card header: its state and an on/off switch that saves at once.
  // Off keeps the saved details. A channel that is not set up yet has no switch.
  import { tr } from '../../lib/i18n';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { channelChip, loadAlerts, saveAlerts, type AlertChannels, type AlertSettings } from '../../lib/alerts';

  interface Props {
    channel: 'ntfy' | 'tg';
    name: string;
    /** "Send alerts" is on. Off: the switch is faded and locked in its last state. */
    sending: boolean;
    settings: AlertSettings;
    channels: AlertChannels;
    /** Shared with the card, so nothing else is saved meanwhile. */
    busy: boolean;
    onSaved: (ch: AlertChannels) => void;
  }
  let { channel, name, sending, settings, channels, busy = $bindable(), onSaved }: Props = $props();

  const configured = $derived(channel === 'ntfy' ? channels.ntfyConfigured : channels.tgConfigured);
  const on = $derived(channel === 'ntfy' ? channels.ntfyOn : channels.tgOn);
  const chip = $derived(channelChip(configured, on));

  async function toggle(e: Event & { currentTarget: HTMLInputElement }) {
    const box = e.currentTarget;
    const want = box.checked;
    busy = true;
    try {
      onSaved(await saveAlerts(settings, channel === 'ntfy' ? { ntfyOn: want } : { tgOn: want }, channels));
      toast(
        want
          ? tr('alerts.channelOn', '{name} is on', { name })
          : tr('alerts.channelOff', '{name} is off. Its details stay saved.', { name }),
        'success'
      );
    } catch (err) {
      toast(errorText(err, tr('alerts.saveFailed', 'Could not save alerts')), 'error');
      // Show what the router has, not what was asked; unreachable: the last known state.
      const now = await loadAlerts().catch(() => null);
      if (now) onSaved(now.channels);
      box.checked = now ? (channel === 'ntfy' ? now.channels.ntfyOn : now.channels.tgOn) : !want;
    } finally {
      busy = false;
    }
  }
</script>

<div class="al-switch">
  <span class="statechip {chip.cls}" class:al-faded={configured && !sending}>{chip.text}</span>
  {#if configured}
    <label
      class="toggle"
      title={sending ? undefined : tr('alerts.channelLocked', 'Turn on Send alerts to change this')}
    >
      <input
        type="checkbox"
        aria-label={tr('alerts.channelUse', 'Send to {name}', { name })}
        checked={on}
        disabled={busy || !sending}
        onchange={toggle}
      />
      <span class="track"></span><span class="knob"></span>
    </label>
  {/if}
</div>

<style>
  .al-switch {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-left: auto;
  }
  /* Same fade as a disabled .toggle. */
  .al-faded {
    opacity: 0.45;
  }
</style>
