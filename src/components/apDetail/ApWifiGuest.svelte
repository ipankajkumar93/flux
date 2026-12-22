<script lang="ts">
  import { tr } from '../../lib/i18n';
  import ApGuestCreate from './ApGuestCreate.svelte';
  // Beacon Wi-Fi tab → Guest Wi-Fi (Monitored AP): isolated guest networks and their subnet.
  import PasswordInput from '../PasswordInput.svelte';
  import { saveGuest, setAllGuestsEnabled, renumberGuestSubnet, type GuestNet, type GuestState } from '../../lib/guest';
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
    guestState: GuestState | null;
    loadingGuest: boolean;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
  }

  let { client, beaconLabel, guestState, loadingGuest, syncBackAfterMutation }: Props = $props();

  let savingGuestId = $state('');
  let guestBusyAll = $state(false);

  async function saveBeaconGuest(g: GuestNet) {
    if ($session.readOnly || savingGuestId) return;
    if (!isSsidValid(g.ssid)) {
      toast(tr('apWifiGuest.guestSsidMustBe1', 'Guest SSID must be 1–32 bytes'), 'error');
      return;
    }
    const bad = keyProblem(g.encryption, g.key, g.band, false);
    if (bad) {
      toast(bad, 'error');
      return;
    }
    savingGuestId = g.ifaceId;
    try {
      await saveGuest(g, client());
      startRollbackConfirm(`Guest Wi-Fi changes on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, tr('apWifiGuest.couldNotSaveGuestWi', 'Could not save Guest Wi-Fi')), 'error');
    } finally {
      savingGuestId = '';
    }
  }

  async function toggleAllBeaconGuests(enabled: boolean) {
    if (!guestState?.guests.length || $session.readOnly || guestBusyAll) return;
    guestBusyAll = true;
    try {
      await setAllGuestsEnabled(guestState.guests, enabled, client());
      startRollbackConfirm(`Toggle Guest Wi-Fi on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, tr('apWifiGuest.couldNotUpdateGuestWi', 'Could not update Guest Wi-Fi')), 'error');
    } finally {
      guestBusyAll = false;
    }
  }

  async function renumberBeaconGuest() {
    if ($session.readOnly) return;
    try {
      const nextIp = await renumberGuestSubnet(guestState?.suggestedFreeIp || undefined, client());
      startRollbackConfirm(`Guest subnet ${nextIp} on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, tr('apWifiGuest.couldNotRenumberGuestSubnet', 'Could not renumber Guest subnet')), 'error');
    }
  }
</script>

{#if loadingGuest}
  <div class="skel" style="height:140px"></div>
{:else if !guestState || !guestState.guests.length}
  <ApGuestCreate {client} {beaconLabel} {syncBackAfterMutation} />
{:else}
  <div class="panel" style="box-shadow:none;margin-bottom:14px">
    <div class="panel-h" style="flex-wrap:wrap;gap:8px">
      <h2>{tr('apWifiGuest.guestSubnetQuickSwitch', 'Guest Subnet & Quick Switch')}</h2>
      <div style="display:flex;gap:8px;margin-left:auto;flex-wrap:wrap">
        <button
          class="btn sm"
          type="button"
          disabled={guestBusyAll || $session.readOnly}
          onclick={() => toggleAllBeaconGuests(true)}
        >
          {tr('apWifiGuest.enableAll', 'Enable all')}
        </button>
        <button
          class="btn sm"
          type="button"
          disabled={guestBusyAll || $session.readOnly}
          onclick={() => toggleAllBeaconGuests(false)}
        >
          {tr('apWifiGuest.disableAll', 'Disable all')}
        </button>
      </div>
    </div>
    <div class="panel-b">
      <div class="form-row" style="border:0">
        <div class="lbl">
          {tr('apWifiGuest.guestIpv4Subnet', 'Guest IPv4 subnet')}<small>{tr('apWifiGuest.isolatedFromLan', 'Isolated from LAN ({subnetIp}/{netmask})', { subnetIp: guestState.subnetIp, netmask: guestState.netmask })}</small>
        </div>
        <div class="ctl" style="gap:8px;flex-wrap:wrap">
          <span class="mono">{guestState.subnetIp}</span>
          {#if guestState.subnetClash}
            <span class="statechip st-crit">{tr('apWifiGuest.overlaps', 'Overlaps {subnetClash}', { subnetClash: guestState.subnetClash })}</span>
            <button class="btn sm primary" type="button" disabled={$session.readOnly} onclick={renumberBeaconGuest}>
              {tr('apWifiGuest.autoFixSubnet', 'Auto-fix subnet ({suggestedFreeIp})', { suggestedFreeIp: guestState.suggestedFreeIp })}
            </button>
          {:else}
            <span class="statechip st-ok">{tr('apWifiGuest.noSubnetConflict', 'No subnet conflict')}</span>
          {/if}
        </div>
      </div>
    </div>
  </div>
  {#each guestState.guests as g (g.ifaceId)}
    <div class="panel" style="box-shadow:none;margin-bottom:14px">
      <div class="panel-h">
        <h2>{tr('apWifiGuest.guest', '{bandLabel} Guest', { bandLabel: g.bandLabel })} <span class="sub mono">{g.ifaceId}</span></h2>
        <div style="display:flex;align-items:center;gap:8px;margin-left:auto">
          <span class="statechip {g.disabled ? 'st-paused' : 'st-ok'}">{g.disabled ? tr('common.off', 'Off') : tr('common.on', 'On')}</span>
          <label class="toggle" aria-label={tr('apWifiGuest.enableGuest', 'Enable {bandLabel} Guest', { bandLabel: g.bandLabel })}>
            <input
              type="checkbox"
              checked={!g.disabled}
              disabled={$session.readOnly}
              onchange={(e) => {
                g.disabled = !e.currentTarget.checked;
                guestState = guestState;
              }}
            />
            <span class="track"></span><span class="knob"></span>
          </label>
        </div>
      </div>
      <div class="panel-b">
        <div class="form-row">
          <label class="lbl" for="ap-g-ssid-{g.ifaceId}">{tr('extend.hiddenNamePh', 'Network name (SSID)')}</label>
          <div class="ctl">
            <input
              id="ap-g-ssid-{g.ifaceId}"
              type="text"
              bind:value={g.ssid}
              style="width:min(320px,100%)"
              disabled={$session.readOnly}
            />
          </div>
        </div>
        <div class="form-row">
          <label class="lbl" for="ap-g-enc-{g.ifaceId}">{tr('common.security', 'Security')}</label>
          <div class="ctl">
            <select id="ap-g-enc-{g.ifaceId}" bind:value={g.encryption} disabled={$session.readOnly}>
              {#each bandEncOptions(g.band, g.encryption) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
            </select>
          </div>
        </div>
        {#if g.encryption !== 'none' && g.encryption !== 'owe'}
          <div class="form-row">
            <div class="lbl">{tr('common.password', 'Password')}</div>
            <div class="ctl">
              <PasswordInput
                id="ap-g-key-{g.ifaceId}"
                bind:value={g.key}
                policy={true}
                style="width:min(320px,100%)"
                disabled={!!$session.readOnly}
              />
            </div>
          </div>
        {/if}
        <div class="form-row" style="border:0">
          <div class="lbl">{tr('common.clientIsolation', 'Client isolation')}</div>
          <div class="ctl">
            <label class="followlbl">
              <input type="checkbox" bind:checked={g.isolate} disabled={$session.readOnly} /> {tr('apWifiGuest.preventGuestsFromSeeingEach', 'Prevent guests from seeing each other')}
            </label>
          </div>
        </div>
        {#if !$session.readOnly}
          <div class="form-actions">
            <button
              class="btn primary"
              type="button"
              disabled={savingGuestId === g.ifaceId}
              onclick={() => saveBeaconGuest(g)}
            >
              {savingGuestId === g.ifaceId ? tr('common.applying', 'Applying…') : tr('apWifiGuest.applyGuestWiFi', 'Apply Guest Wi-Fi')}
            </button>
          </div>
        {/if}
      </div>
    </div>
  {/each}
{/if}
