<script lang="ts">
  import { tr } from '../lib/i18n';
  // "Join Wi-Fi via QR Code" dialog for one Wi-Fi network; closing it clears `network`.
  import Modal from './Modal.svelte';
  import QrCode from './QrCode.svelte';
  import { wifiQrPayload } from '../lib/qr';
  import type { WifiSsid } from '../lib/wireless';

  interface Props {
    network: Pick<WifiSsid, 'ssid' | 'key' | 'encryption' | 'hidden'> | null;
  }

  let { network = $bindable() }: Props = $props();

  function close() {
    network = null;
  }
</script>

<Modal open={!!network} title={tr('wifiQrModal.joinWiFiViaQr', 'Join Wi-Fi via QR Code')} confirmLabel={tr('common.done', 'Done')} onConfirm={close} onCancel={close}>
  {#if network}
    <div style="display:grid;justify-items:center;gap:12px;padding:6px 0 10px">
      <QrCode
        value={wifiQrPayload(network.ssid, network.key, network.encryption, network.hidden)}
        label={`Wi-Fi QR code for ${network.ssid}`}
      />
      <div class="mono" style="font-size:13px;font-weight:700">{network.ssid}</div>
      <div class="hint">{tr('wifiQrModal.pointAPhoneCameraAt', 'Point a phone camera at this code to connect automatically.')}</div>
    </div>
  {/if}
</Modal>
