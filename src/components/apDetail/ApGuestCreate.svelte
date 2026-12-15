<script lang="ts">
  // Beacon Guest Wi-Fi: set up an isolated guest network (name, security).
  import PasswordInput from '../PasswordInput.svelte';
  import { createGuest } from '../../lib/guest';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { isSsidValid } from '../../lib/validate';
  import { session } from '../../lib/stores';
  import { bandEncOptions, keyProblem } from '../../lib/wireless';
  import type { UbusClient } from '../../lib/ubus';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
  }

  let { client, beaconLabel, syncBackAfterMutation }: Props = $props();

  let creatingGuest = $state(false);
  let newGuestSsid = $state('OpenWrt-Guest');
  let newGuestEnc = $state('sae-mixed');
  let newGuestKey = $state('');

  async function createBeaconGuest() {
    if ($session.readOnly || creatingGuest) return;
    if (!isSsidValid(newGuestSsid)) {
      toast('Guest SSID must be 1–32 bytes', 'error');
      return;
    }
    if (newGuestEnc !== 'none' && newGuestEnc !== 'owe') {
      const bad = keyProblem(newGuestEnc, newGuestKey || 'GuestPass123!', '?', false);
      if (newGuestKey && bad) {
        toast(bad, 'error');
        return;
      }
    }
    creatingGuest = true;
    try {
      await createGuest(newGuestSsid.trim(), newGuestKey.trim() || undefined, newGuestEnc, client());
      startRollbackConfirm(`Create Guest Wi-Fi on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, 'Could not create Guest Wi-Fi'), 'error');
    } finally {
      creatingGuest = false;
    }
  }
</script>

<div class="panel" style="box-shadow:none">
  <div class="panel-h">
    <h2>Guest Wi-Fi</h2>
    <span class="statechip st-paused">Not set up</span>
  </div>
  <div class="panel-b">
    <p class="hint" style="margin:0 0 12px">
      Set up an isolated Guest Wi-Fi network on {beaconLabel} with its own subnet, DHCP pool, and firewall zone.
    </p>
    <div class="form-row">
      <label class="lbl" for="ap-g-new-ssid">Guest SSID</label>
      <div class="ctl">
        <input
          id="ap-g-new-ssid"
          type="text"
          bind:value={newGuestSsid}
          style="width:min(320px,100%)"
          disabled={$session.readOnly}
        />
      </div>
    </div>
    <div class="form-row">
      <label class="lbl" for="ap-g-new-enc">Security</label>
      <div class="ctl">
        <select id="ap-g-new-enc" bind:value={newGuestEnc} disabled={$session.readOnly}>
          {#each bandEncOptions('24', newGuestEnc) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
        </select>
      </div>
    </div>
    {#if newGuestEnc !== 'none' && newGuestEnc !== 'owe'}
      <div class="form-row">
        <div class="lbl">Password<small>Leave blank to auto-generate</small></div>
        <div class="ctl">
          <PasswordInput
            id="ap-g-new-key"
            bind:value={newGuestKey}
            placeholder="Auto-generated strong password"
            policy={true}
            style="width:min(320px,100%)"
            disabled={!!$session.readOnly}
          />
        </div>
      </div>
    {/if}
    <div class="form-actions">
      <button
        class="btn primary"
        type="button"
        disabled={creatingGuest || $session.readOnly}
        onclick={createBeaconGuest}
      >
        {creatingGuest ? 'Creating…' : 'Set up Guest Wi-Fi'}
      </button>
    </div>
  </div>
</div>
