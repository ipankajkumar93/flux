<script lang="ts">
  import { tr } from '../../lib/i18n';
  // HW-34: WireGuard is installed but netifd has not loaded it; one network-service restart fixes it.
  import { session } from '../../lib/stores';
  import Modal from '../Modal.svelte';

  interface Props {
    busy: boolean;
    onRestart: () => void;
  }
  let { busy, onRestart }: Props = $props();
  let asking = $state(false);
</script>

<div class="panel wg-restart" role="status" style="max-width:780px;margin-bottom:16px">
  <div class="panel-b">
    <p class="wg-restart-t"><b>{tr('wgRestart.title', 'WireGuard is installed but not loaded yet.')}</b></p>
    <p class="hint">
      {tr(
        'wgRestart.body',
        'The router\'s network service reads new connection types only when it starts, so WireGuard tunnels cannot come up until it restarts once.'
      )}
    </p>
    {#if !$session.readOnly}
      <button class="btn warn" type="button" disabled={busy} onclick={() => (asking = true)}>
        {busy ? tr('wgRestart.restarting', 'Restarting…') : tr('wgRestart.restart', 'Restart network service')}
      </button>
    {/if}
  </div>
</div>

<Modal
  open={asking}
  title={tr('wgRestart.confirmTitle', 'Restart the network service?')}
  message={tr(
    'wgRestart.confirmMsg',
    'Every connection drops for about 20 seconds: Wi-Fi, the internet uplink and this page. Nothing in your settings changes, and everything comes back by itself.'
  )}
  confirmLabel={tr('wgRestart.restart', 'Restart network service')}
  onCancel={() => (asking = false)}
  onConfirm={() => {
    asking = false;
    onRestart();
  }}
/>

<style>
  .wg-restart{border-left:3px solid var(--warn)}
  .wg-restart-t{margin:0 0 6px}
  .wg-restart .hint{margin:0 0 12px}
</style>
