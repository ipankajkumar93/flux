<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wi-Fi changes that can cut someone off are applied only after this, with the rollback timer.
  import Modal from '../Modal.svelte';

  interface Props {
    open: boolean;
    warnings: string[];
    busy: boolean;
    onConfirm: () => void;
    onCancel: () => void;
  }
  let { open, warnings, busy, onConfirm, onCancel }: Props = $props();
</script>

<Modal
  {open}
  title={tr('wireless.confirmWirelessChange', 'Confirm wireless change')}
  confirmLabel={tr('wireless.applyWithRollbackTimer', 'Apply with rollback timer')}
  danger={true}
  {busy}
  {onConfirm}
  {onCancel}
>
  <ul class="u-m-0-0-8 u-pl-18 u-grid u-gap-6 u-fs-13 u-lh-1-45">
    {#each warnings as w, i (i)}<li>{w}</li>{/each}
  </ul>
  <p class="hint u-m-0">
    {tr(
      'wireless.ifYourDeviceLosesWi',
      'If your device loses Wi-Fi reachability, the router will automatically roll back these changes.'
    )}
  </p>
</Modal>
