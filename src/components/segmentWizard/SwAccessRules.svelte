<script lang="ts">
  // Segment wizard step 2: internet access, reach to the Main LAN, client isolation, router admin.
  import type { Segment } from '../../lib/segmentsModel';
  import { interLabel } from '../../lib/segmentWizard';

  interface Props {
    form: Segment;
  }

  let { form = $bindable() }: Props = $props();
</script>

<details class="adv sw-adv">
  <summary>Access rules · {interLabel(form.interSegment)}{form.internetAccess ? '' : ' · no internet'}</summary>
  <div style="display:grid;gap:12px;margin-top:10px">
    <label class="sw-check">
      <input type="checkbox" bind:checked={form.internetAccess} />
      <div>
        <strong>Allow Internet access</strong>
        <div class="muted">Turn off for IP cameras or local lab gear that must never phone home.</div>
      </div>
    </label>

    <div class="sw-radio-group">
      <div class="sw-label">Communication with your Main Network (LAN)</div>
      <label class="sw-radio">
        <input type="radio" name="inter" value="none" bind:group={form.interSegment} />
        <div>
          <strong>Completely isolated (Recommended for Guest &amp; Kids)</strong>
          <div class="muted">Devices here cannot see your main computers, NAS, or printer, and vice versa.</div>
        </div>
      </label>
      <label class="sw-radio">
        <input type="radio" name="inter" value="lan_to_seg" bind:group={form.interSegment} />
        <div>
          <strong>One-way from Main Network (Recommended for IoT &amp; Cameras)</strong>
          <div class="muted">
            Your main phone/PC can reach smart devices here, but smart devices cannot reach your main LAN.
          </div>
        </div>
      </label>
      <label class="sw-radio">
        <input type="radio" name="inter" value="full" bind:group={form.interSegment} />
        <div>
          <strong>Two-way sharing</strong>
          <div class="muted">Main LAN and this network can initiate connections in both directions.</div>
        </div>
      </label>
    </div>

    <label class="sw-check">
      <input type="checkbox" bind:checked={form.wifiIsolate} />
      <div>
        <strong>Prevent devices on the same Wi-Fi from seeing each other</strong>
        <div class="muted">Great for Guest networks so visitors cannot scan each other’s devices.</div>
      </div>
    </label>

    <label class="sw-check">
      <input type="checkbox" bind:checked={form.routerAdmin} />
      <div>
        <strong>Allow devices here to open Router Admin (SSH / Web UI)</strong>
        <div class="muted">Leave off unless you specifically manage the router from this network.</div>
      </div>
    </label>
  </div>
</details>
