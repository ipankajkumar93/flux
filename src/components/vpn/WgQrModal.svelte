<script lang="ts">
  import { tr } from '../../lib/i18n';
  // The new device's WireGuard config, shown once: scan it or download it.
  import { downloadText } from '../../lib/download';
  import Modal from '../Modal.svelte';
  import QrCode from '../QrCode.svelte';

  /** Contains the device's private key; '' closes the dialog. */
  let { config, onClose }: { config: string; onClose: () => void } = $props();
</script>

<Modal
  open={!!config}
  title={tr('vpn.scanWireguardClientConfig', 'Scan WireGuard Client Config')}
  confirmLabel={tr('common.done', 'Done')}
  onConfirm={onClose}
  onCancel={onClose}
>
  <div class="u-grid u-justify-items-center u-gap-12 u-p-6-0">
    <QrCode value={config} size={200} label={tr('vpn.wireguardClientQrCode', 'WireGuard client QR code')} />
    <button class="btn sm" type="button" onclick={() => downloadText('wireguard-client.conf', config)}>
      {tr('vpn.downloadConfFile', 'Download .conf file')}
    </button>
    <div class="hint">
      {tr('vpn.scanInTheWireguardMobile', 'Scan in the WireGuard mobile app. The private key is shown only once.')}
    </div>
  </div>
</Modal>
