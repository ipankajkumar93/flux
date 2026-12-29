<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Restart the router, after a confirmation that says what drops.
  import Modal from '../Modal.svelte';
  import Icon from '../Icon.svelte';

  let { busy, onReboot }: { busy: boolean; onReboot: () => void } = $props();
  let confirmReboot = $state(false);
</script>

<div class="panel u-max-w-740">
  <div class="panel-h"><h2>{tr('administration.power', 'Power')}</h2></div>
  <div class="panel-b u-flex u-flex-column u-items-center u-gap-12 u-text-center">
    <p class="hint u-m-0">
      {tr(
        'administration.restartTheRouterManuallyWi',
        'Restart the router manually. Wi-Fi and internet connections will drop briefly.'
      )}
    </p>
    <button class="btn danger" onclick={() => (confirmReboot = true)} disabled={busy}>
      <Icon name="i-restart" size={14} />
      {tr('administration.rebootRouter', 'Reboot router')}
    </button>
  </div>
</div>

<Modal
  open={confirmReboot}
  title={tr('administration.rebootRouterNow', 'Reboot router now?')}
  message={tr(
    'administration.yourInternetAndWiFi',
    'Your internet and Wi-Fi will drop for about a minute. This page will automatically reconnect when the router comes back.'
  )}
  confirmLabel={tr('administration.rebootNow', 'Reboot now')}
  danger={true}
  {busy}
  onCancel={() => (confirmReboot = false)}
  onConfirm={() => {
    confirmReboot = false;
    onReboot();
  }}
/>
