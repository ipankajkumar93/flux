<script lang="ts">
  // Beacon IoT Wi-Fi: set up an IoT network (name, security, 5 GHz, LAN/WAN access).
  import { createIot } from '../../lib/iot';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { isSsidValid } from '../../lib/validate';
  import { session } from '../../lib/stores';
  import { keyProblem, bandEncOptions } from '../../lib/wireless';
  import type { UbusClient } from '../../lib/ubus';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    iotAllowWan: boolean;
    iotAllowLanToIot: boolean;
    iotShowCreate: boolean;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
  }

  let {
    client,
    beaconLabel,
    iotAllowWan = $bindable(),
    iotAllowLanToIot = $bindable(),
    iotShowCreate = $bindable(),
    syncBackAfterMutation
  }: Props = $props();

  let creatingIot = $state(false);
  let iotCreateSsid = $state('OpenWrt-IoT');
  let iotCreateEnc = $state('psk2');
  let iotCreateKey = $state('');
  let iotCreate5g = $state(false);

  async function createBeaconIot() {
    if ($session.readOnly || creatingIot) return;
    if (!isSsidValid(iotCreateSsid)) {
      toast('IoT SSID must be 1–32 bytes', 'error');
      return;
    }
    if (iotCreateKey && iotCreateEnc !== 'none' && iotCreateEnc !== 'owe') {
      const bad = keyProblem(iotCreateEnc, iotCreateKey, '24', false);
      if (bad) {
        toast(bad, 'error');
        return;
      }
    }
    creatingIot = true;
    try {
      await createIot(
        {
          ssid: iotCreateSsid.trim(),
          encryption: iotCreateEnc,
          ...(iotCreateKey.trim() ? { key: iotCreateKey.trim() } : {}),
          enable5g: iotCreate5g,
          allowWan: iotAllowWan,
          allowLanToIot: iotAllowLanToIot
        },
        client()
      );
      iotShowCreate = false;
      startRollbackConfirm(`Create IoT Wi-Fi on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, 'Could not create IoT Wi-Fi'), 'error');
    } finally {
      creatingIot = false;
    }
  }
</script>

<div class="panel" style="box-shadow:none">
  <div class="panel-h">
    <h2>IoT Wi-Fi</h2>
    <span class="statechip st-paused">Not set up</span>
  </div>
  <div class="panel-b">
    <p class="hint" style="margin:0 0 12px">
      Create a dedicated 2.4 GHz (plus optional 5 GHz) isolated IoT network for smart-home devices on {beaconLabel}.
    </p>
    <div class="form-row">
      <label class="lbl" for="ap-iot-new-ssid">IoT SSID</label>
      <div class="ctl">
        <input
          id="ap-iot-new-ssid"
          type="text"
          bind:value={iotCreateSsid}
          style="width:min(320px,100%)"
          disabled={$session.readOnly}
        />
      </div>
    </div>
    <div class="form-row">
      <label class="lbl" for="ap-iot-new-enc">Security</label>
      <div class="ctl">
        <select id="ap-iot-new-enc" bind:value={iotCreateEnc} disabled={$session.readOnly}>
          {#each bandEncOptions('24', iotCreateEnc) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
        </select>
      </div>
    </div>
    {#if iotCreateEnc !== 'none' && iotCreateEnc !== 'owe'}
      <div class="form-row">
        <div class="lbl">Password<small>Leave blank to auto-generate</small></div>
        <div class="ctl">
          <PasswordInput
            id="ap-iot-new-key"
            bind:value={iotCreateKey}
            placeholder="Auto-generated strong password"
            policy={true}
            style="width:min(320px,100%)"
            disabled={!!$session.readOnly}
          />
        </div>
      </div>
    {/if}
    <div class="form-row" style="border:0">
      <div class="lbl">Bands &amp; policy</div>
      <div class="ctl" style="display:grid;gap:6px">
        <label class="followlbl">
          <input type="checkbox" bind:checked={iotCreate5g} disabled={$session.readOnly} /> Also broadcast on 5 GHz
        </label>
        <label class="followlbl">
          <input type="checkbox" bind:checked={iotAllowWan} disabled={$session.readOnly} /> Allow IoT devices to reach the
          Internet (WAN)
        </label>
        <label class="followlbl">
          <input type="checkbox" bind:checked={iotAllowLanToIot} disabled={$session.readOnly} /> Allow LAN to reach IoT devices
          (blocked in reverse)
        </label>
      </div>
    </div>
    <div class="form-actions">
      <button class="btn primary" type="button" disabled={creatingIot || $session.readOnly} onclick={createBeaconIot}>
        {creatingIot ? 'Creating…' : 'Set up IoT Wi-Fi'}
      </button>
    </div>
  </div>
</div>
