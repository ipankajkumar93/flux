<script lang="ts">
  import { qrSvgData } from '../lib/qr';

  export let value = '';
  export let size = 180;
  export let label = 'QR code';

  $: qr = value ? qrSvgData(value) : null;
</script>

{#if qr}
  <div class="qr-frame" style="width:{size}px;height:{size}px">
    <svg viewBox="-2 -2 {qr.size + 4} {qr.size + 4}" width={size} height={size} role="img" aria-label={label}>
      <rect x="-2" y="-2" width={qr.size + 4} height={qr.size + 4} fill="#ffffff" />
      <path d={qr.path} fill="#111827" />
    </svg>
  </div>
{:else}
  <p class="hint">QR code unavailable for this length.</p>
{/if}

<style>
  .qr-frame { background: #fff; border: 1px solid var(--line); border-radius: 12px; padding: 6px; display: grid; place-items: center; }
  .qr-frame svg { display: block; width: 100%; height: 100%; shape-rendering: crispEdges; }
</style>
