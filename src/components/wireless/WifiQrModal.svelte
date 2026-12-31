<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Join a Wi-Fi network by scanning its QR code.
  import { wifiQrPayload } from '../../lib/qr';
  import type { WifiSsid } from '../../lib/wireless';
  import Modal from '../Modal.svelte';
  import QrCode from '../QrCode.svelte';

  let { open, ssid, onClose }: { open: boolean; ssid: Pick<WifiSsid, 'ssid' | 'key' | 'encryption' | 'hidden'> | undefined; onClose: () => void } = $props();
</script>

<Modal
  {open}
  title={tr('wireless.joinWiFiViaQr', 'Join Wi-Fi via QR Code')}
  confirmLabel={tr('common.done', 'Done')}
  onConfirm={onClose}
  onCancel={onClose}
>
  {#if ssid}
    <div class="u-grid u-justify-items-center u-gap-12 u-p-6-0-10">
      <QrCode
        value={wifiQrPayload(ssid.ssid, ssid.key, ssid.encryption, ssid.hidden)}
        label={`Wi-Fi QR code for ${ssid.ssid}`}
      />
      <div class="mono u-fs-13 u-fw-700">{ssid.ssid}</div>
      <div class="hint">
        {tr('wireless.pointAPhoneCameraAt', 'Point a phone camera at this code to connect automatically.')}
      </div>
    </div>
  {/if}
</Modal>
