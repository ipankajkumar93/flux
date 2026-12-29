<script lang="ts">
  import { tr } from '../../lib/i18n';
  // HW-34: WireGuard is installed but netifd has not loaded it; one network-service restart fixes it.
  import { session } from '../../lib/stores';
  import Modal from '../Modal.svelte';
  import Notice from '../Notice.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    busy: boolean;
    onRestart: () => void;
  }
  let { busy, onRestart }: Props = $props();
  let asking = $state(false);
</script>

<Notice class="u-max-w-780">
  <b>{tr('wgRestart.title', 'WireGuard is installed but not loaded yet.')}</b>
  {tr(
    'wgRestart.body',
    'The router\'s network service reads new connection types only when it starts, so WireGuard tunnels cannot come up until it restarts once.'
  )}
  {#snippet action()}
    {#if !$session.readOnly}
      <button class="btn sm" type="button" disabled={busy} onclick={() => (asking = true)}>
        <Icon name="i-restart" size={14} />
        {busy ? tr('wgRestart.restarting', 'Restarting…') : tr('wgRestart.restart', 'Restart network service')}
      </button>
    {/if}
  {/snippet}
</Notice>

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
