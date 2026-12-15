<script lang="ts">
  // Beacon IoT Wi-Fi: the IoT networks, their isolation policy, subnet and optional 5 GHz radio.
  import PasswordInput from '../PasswordInput.svelte';
  import {
    saveIotWifi,
    setAllIotEnabled,
    saveIotPolicy,
    renumberIotSubnet,
    addOptional5gIot,
    type IotNet,
    type IotSnapshot
  } from '../../lib/iot';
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
    iotSnap: IotSnapshot;
    iotAllowWan: boolean;
    iotAllowLanToIot: boolean;
    iotShowCreate: boolean;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
  }

  let {
    client,
    beaconLabel,
    iotSnap,
    iotAllowWan = $bindable(),
    iotAllowLanToIot = $bindable(),
    iotShowCreate = $bindable(),
    syncBackAfterMutation
  }: Props = $props();

  let savingIotId = $state('');
  let savingIotPolicy = $state(false);
  let iotBusyAll = $state(false);

  async function saveBeaconIotWifi(n: IotNet) {
    if ($session.readOnly || savingIotId) return;
    if (!isSsidValid(n.ssid)) {
      toast('IoT SSID must be 1–32 bytes', 'error');
      return;
    }
    const bad = keyProblem(n.encryption, n.key, n.band, false);
    if (bad) {
      toast(bad, 'error');
      return;
    }
    savingIotId = n.ifaceId;
    try {
      await saveIotWifi(n, client());
      startRollbackConfirm(`IoT Wi-Fi changes on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, 'Could not save IoT Wi-Fi'), 'error');
    } finally {
      savingIotId = '';
    }
  }

  async function toggleAllBeaconIot(enabled: boolean) {
    if (!iotSnap?.nets.length || $session.readOnly || iotBusyAll) return;
    iotBusyAll = true;
    try {
      await setAllIotEnabled(iotSnap.nets, enabled, client());
      startRollbackConfirm(`Toggle IoT Wi-Fi on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, 'Could not update IoT Wi-Fi'), 'error');
    } finally {
      iotBusyAll = false;
    }
  }

  async function saveBeaconIotPolicy() {
    if ($session.readOnly || savingIotPolicy) return;
    savingIotPolicy = true;
    try {
      await saveIotPolicy({ allowWan: iotAllowWan, allowLanToIot: iotAllowLanToIot }, client());
      startRollbackConfirm(`IoT isolation policy on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, 'Could not save IoT policy'), 'error');
    } finally {
      savingIotPolicy = false;
    }
  }

  async function renumberBeaconIot() {
    if ($session.readOnly) return;
    try {
      const nextIp = await renumberIotSubnet(undefined, client());
      startRollbackConfirm(`IoT subnet ${nextIp} on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, 'Could not renumber IoT subnet'), 'error');
    }
  }

  async function addBeaconIot5g(devId: string) {
    if (!iotSnap?.nets[0] || $session.readOnly) return;
    try {
      await addOptional5gIot(iotSnap.nets[0], devId, client());
      startRollbackConfirm(`Add 5 GHz IoT on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, 'Could not add 5 GHz IoT SSID'), 'error');
    }
  }
</script>

<div class="panel" style="box-shadow:none;margin-bottom:14px">
  <div class="panel-h" style="flex-wrap:wrap;gap:8px">
    <h2>IoT Subnet &amp; Isolation Policy</h2>
    <div style="display:flex;gap:8px;margin-left:auto;flex-wrap:wrap">
      <button
        class="btn sm"
        type="button"
        disabled={iotBusyAll || $session.readOnly}
        onclick={() => toggleAllBeaconIot(true)}
      >
        Enable all
      </button>
      <button
        class="btn sm"
        type="button"
        disabled={iotBusyAll || $session.readOnly}
        onclick={() => toggleAllBeaconIot(false)}
      >
        Disable all
      </button>
      {#if iotSnap.hasMissing5gRadio && iotSnap.missing5gDeviceId}
        <button
          class="btn sm"
          type="button"
          disabled={$session.readOnly}
          onclick={() => addBeaconIot5g(iotSnap?.missing5gDeviceId || '')}
        >
          + Enable 5 GHz IoT
        </button>
      {/if}
    </div>
  </div>
  <div class="panel-b">
    <div class="form-row">
      <div class="lbl">IoT IPv4 subnet</div>
      <div class="ctl" style="gap:8px;flex-wrap:wrap">
        <span class="mono">{iotSnap.policy.subnetIp}/{iotSnap.policy.netmask}</span>
        {#if iotSnap.policy.subnetClash}
          <span class="statechip st-crit">Overlaps {iotSnap.policy.subnetClash}</span>
          <button class="btn sm primary" type="button" disabled={$session.readOnly} onclick={renumberBeaconIot}>
            Auto-fix subnet ({iotSnap.policy.suggestedFreeIp})
          </button>
        {:else}
          <span class="statechip st-ok">No subnet conflict</span>
        {/if}
      </div>
    </div>
    <div class="form-row" style="border:0">
      <div class="lbl">Firewall rules</div>
      <div class="ctl" style="display:grid;gap:6px">
        <label class="followlbl">
          <input type="checkbox" bind:checked={iotAllowWan} disabled={$session.readOnly} /> Allow Internet (IoT → WAN)
        </label>
        <label class="followlbl">
          <input type="checkbox" bind:checked={iotAllowLanToIot} disabled={$session.readOnly} /> Allow LAN → IoT control
        </label>
      </div>
    </div>
    {#if !$session.readOnly}
      <div class="form-actions">
        <button class="btn sm primary" type="button" disabled={savingIotPolicy} onclick={saveBeaconIotPolicy}>
          {savingIotPolicy ? 'Saving…' : 'Save IoT Policy'}
        </button>
      </div>
    {/if}
  </div>
</div>
{#each iotSnap.nets as n (n.ifaceId)}
  <div class="panel" style="box-shadow:none;margin-bottom:14px">
    <div class="panel-h">
      <h2>{n.bandLabel} IoT <span class="sub mono">{n.ifaceId}</span></h2>
      <div style="display:flex;align-items:center;gap:8px;margin-left:auto">
        <span class="statechip {n.disabled ? 'st-paused' : 'st-ok'}">{n.disabled ? 'Off' : 'On'}</span>
        <label class="toggle" aria-label="Enable {n.bandLabel} IoT">
          <input
            type="checkbox"
            checked={!n.disabled}
            disabled={$session.readOnly}
            onchange={(e) => {
              n.disabled = !e.currentTarget.checked;
              iotSnap = iotSnap;
            }}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
    <div class="panel-b">
      <div class="form-row">
        <label class="lbl" for="ap-iot-ssid-{n.ifaceId}">Network name (SSID)</label>
        <div class="ctl">
          <input
            id="ap-iot-ssid-{n.ifaceId}"
            type="text"
            bind:value={n.ssid}
            style="width:min(320px,100%)"
            disabled={$session.readOnly}
          />
        </div>
      </div>
      <div class="form-row">
        <label class="lbl" for="ap-iot-enc-{n.ifaceId}">Security</label>
        <div class="ctl">
          <select id="ap-iot-enc-{n.ifaceId}" bind:value={n.encryption} disabled={$session.readOnly}>
            {#each bandEncOptions(n.band, n.encryption) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
          </select>
        </div>
      </div>
      {#if n.encryption !== 'none' && n.encryption !== 'owe'}
        <div class="form-row">
          <div class="lbl">Password</div>
          <div class="ctl">
            <PasswordInput
              id="ap-iot-key-{n.ifaceId}"
              bind:value={n.key}
              policy={true}
              style="width:min(320px,100%)"
              disabled={!!$session.readOnly}
            />
          </div>
        </div>
      {/if}
      <div class="form-row" style="border:0">
        <div class="lbl">Client isolation</div>
        <div class="ctl">
          <label class="followlbl">
            <input type="checkbox" bind:checked={n.isolate} disabled={$session.readOnly} /> Isolate IoT devices from one another
          </label>
        </div>
      </div>
      {#if !$session.readOnly}
        <div class="form-actions">
          <button
            class="btn primary"
            type="button"
            disabled={savingIotId === n.ifaceId}
            onclick={() => saveBeaconIotWifi(n)}
          >
            {savingIotId === n.ifaceId ? 'Applying…' : 'Apply IoT Wi-Fi'}
          </button>
        </div>
      {/if}
    </div>
  </div>
{/each}
