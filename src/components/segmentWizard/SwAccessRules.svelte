<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Segment wizard step 2: internet access, reach to the Main LAN, client isolation, router admin.
  import type { Segment } from '../../lib/segmentsModel';
  import { interLabel } from '../../lib/segmentWizard';

  interface Props {
    form: Segment;
  }

  let { form = $bindable() }: Props = $props();
</script>

<details class="adv sw-adv">
  <summary>{tr('swAccessRules.accessRules', 'Access rules · {v}{v2}', { v: interLabel(form.interSegment), v2: form.internetAccess ? '' : ' · no internet' })}</summary>
  <div style="display:grid;gap:12px;margin-top:10px">
    <label class="sw-check">
      <input type="checkbox" bind:checked={form.internetAccess} />
      <div>
        <strong>{tr('swAccessRules.allowInternetAccess', 'Allow Internet access')}</strong>
        <div class="muted">{tr('swAccessRules.turnOffForIpCameras', 'Turn off for IP cameras or local lab gear that must never phone home.')}</div>
      </div>
    </label>

    <div class="sw-radio-group">
      <div class="sw-label">{tr('swAccessRules.communicationWithYourMainNetwork', 'Communication with your Main Network (LAN)')}</div>
      <label class="sw-radio">
        <input type="radio" name="inter" value="none" bind:group={form.interSegment} />
        <div>
          <strong>{tr('swAccessRules.completelyIsolatedRecommendedForGuest', 'Completely isolated (Recommended for Guest & Kids)')}</strong>
          <div class="muted">{tr('swAccessRules.devicesHereCannotSeeYour', 'Devices here cannot see your main computers, NAS, or printer, and vice versa.')}</div>
        </div>
      </label>
      <label class="sw-radio">
        <input type="radio" name="inter" value="lan_to_seg" bind:group={form.interSegment} />
        <div>
          <strong>{tr('swAccessRules.oneWayFromMainNetwork', 'One-way from Main Network (Recommended for IoT & Cameras)')}</strong>
          <div class="muted">
            {tr('swAccessRules.yourMainPhonePcCan', 'Your main phone/PC can reach smart devices here, but smart devices cannot reach your main LAN.')}
          </div>
        </div>
      </label>
      <label class="sw-radio">
        <input type="radio" name="inter" value="full" bind:group={form.interSegment} />
        <div>
          <strong>{tr('swAccessRules.twoWaySharing', 'Two-way sharing')}</strong>
          <div class="muted">{tr('swAccessRules.mainLanAndThisNetwork', 'Main LAN and this network can initiate connections in both directions.')}</div>
        </div>
      </label>
    </div>

    <label class="sw-check">
      <input type="checkbox" bind:checked={form.wifiIsolate} />
      <div>
        <strong>{tr('swAccessRules.preventDevicesOnTheSame', 'Prevent devices on the same Wi-Fi from seeing each other')}</strong>
        <div class="muted">{tr('swAccessRules.greatForGuestNetworksSo', 'Great for Guest networks so visitors cannot scan each other’s devices.')}</div>
      </div>
    </label>

    <label class="sw-check">
      <input type="checkbox" bind:checked={form.routerAdmin} />
      <div>
        <strong>{tr('swAccessRules.allowDevicesHereToOpen', 'Allow devices here to open Router Admin (SSH / Web UI)')}</strong>
        <div class="muted">{tr('swAccessRules.leaveOffUnlessYouSpecifically', 'Leave off unless you specifically manage the router from this network.')}</div>
      </div>
    </label>
  </div>
</details>
