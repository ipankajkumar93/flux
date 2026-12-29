<script lang="ts">
  import { tr } from '../lib/i18n';
  import { qrSvgData } from '../lib/qr';

  interface Props {
    value?: string;
    size?: number;
    label?: string;
  }

  let { value = '', size = 180, label = 'QR code' }: Props = $props();

  let qr = $derived(value ? qrSvgData(value) : null);
</script>

{#if qr}
  <div class="qr-frame" data-private-content style="width:{size}px;height:{size}px">
    <!-- 4-module white margin ("quiet zone") as the QR spec requires; 2 made some cameras miss it. -->
    <svg viewBox="-4 -4 {qr.size + 8} {qr.size + 8}" width={size} height={size} role="img" aria-label={label}>
      <rect x="-4" y="-4" width={qr.size + 8} height={qr.size + 8} fill="var(--qr-bg)" />
      <path d={qr.path} fill="var(--qr-ink)" />
    </svg>
  </div>
{:else}
  <p class="hint">{tr('qrCode.qrCodeUnavailableForThis', 'QR code unavailable for this length.')}</p>
{/if}

<style>
  .qr-frame { background: var(--qr-bg); border: 1px solid var(--line); border-radius: 12px; padding: 6px; display: grid; place-items: center; }
  .qr-frame svg { display: block; width: 100%; height: 100%; shape-rendering: crispEdges; }
</style>
