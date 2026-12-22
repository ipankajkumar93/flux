<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon Wi-Fi tab, all-bands view (Monitored AP): add, edit and remove SSIDs shared across every radio.
  import Icon from '../Icon.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { isSsidValid } from '../../lib/validate';
  import { session } from '../../lib/stores';
  import {
    addSharedSsidAcrossRadios,
    updateSharedSsidAcrossRadios,
    deleteSharedSsidAcrossRadios,
    keyProblem,
    ENC_OPTIONS,
    type WifiRadio,
    type WifiSsid
  } from '../../lib/wireless';
  import type { UbusClient } from '../../lib/ubus';
  import { ssidsOnEveryRadio } from '../../lib/apWifi';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    isMonitored: boolean;
    radios: WifiRadio[];
    savingWifi: boolean;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
  }

  let { client, beaconLabel, isMonitored, radios, savingWifi = $bindable(), syncBackAfterMutation }: Props = $props();

  let allSsidNew = $state('');
  let allEncNew = $state('sae-mixed');
  let allKeyNew = $state('');
  let editSharedOrig = $state('');
  let editSharedSsid = $state('');
  let editSharedEnc = $state('sae-mixed');
  let editSharedKey = $state('');

  async function createSharedBeaconSsid() {
    if ($session.readOnly || savingWifi || !radios.length) return;
    const s = allSsidNew.trim();
    if (!isSsidValid(s)) {
      toast(tr('apSharedSsids.ssidMustBe132', 'SSID must be 1–32 bytes'), 'error');
      return;
    }
    const bad = keyProblem(allEncNew, allKeyNew);
    if (bad) {
      toast(bad, 'error');
      return;
    }
    savingWifi = true;
    try {
      await addSharedSsidAcrossRadios(radios, s, allEncNew, allKeyNew, client());
      allSsidNew = '';
      allKeyNew = '';
      startRollbackConfirm(`Add shared Wi-Fi "${s}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, tr('apSharedSsids.couldNotCreateWiFi', 'Could not create Wi-Fi across all bands')), 'error');
    } finally {
      savingWifi = false;
    }
  }

  function startEditSharedBeaconSsid(sh: WifiSsid) {
    editSharedOrig = sh.ssid;
    editSharedSsid = sh.ssid;
    editSharedEnc = sh.encryption;
    editSharedKey = sh.key;
  }

  async function saveEditSharedBeaconSsid() {
    if ($session.readOnly || savingWifi || !editSharedOrig) return;
    const next = editSharedSsid.trim();
    if (!isSsidValid(next)) {
      toast(tr('apSharedSsids.ssidMustBe132', 'SSID must be 1–32 bytes'), 'error');
      return;
    }
    const bad = keyProblem(editSharedEnc, editSharedKey);
    if (bad) {
      toast(bad, 'error');
      return;
    }
    savingWifi = true;
    try {
      await updateSharedSsidAcrossRadios(radios, editSharedOrig, next, editSharedEnc, editSharedKey, client());
      editSharedOrig = '';
      startRollbackConfirm(`Update shared Wi-Fi "${next}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, tr('apSharedSsids.couldNotUpdateSharedWi', 'Could not update shared Wi-Fi')), 'error');
    } finally {
      savingWifi = false;
    }
  }

  async function removeSharedBeaconSsid(targetSsid: string) {
    if ($session.readOnly || savingWifi || !targetSsid) return;
    savingWifi = true;
    try {
      await deleteSharedSsidAcrossRadios(radios, targetSsid, client());
      startRollbackConfirm(`Remove "${targetSsid}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, tr('apSharedSsids.couldNotRemoveSharedWi', 'Could not remove shared Wi-Fi')), 'error');
    } finally {
      savingWifi = false;
    }
  }

  let sharedSsids = $derived(isMonitored ? ssidsOnEveryRadio(radios) : []);
</script>

<div class="panel" style="box-shadow:none;margin-bottom:14px">
  <div class="panel-h">
    <h2>{tr('apSharedSsids.addUnifiedWiFiAll', 'Add Unified Wi-Fi (All Bands)')}</h2>
    <span class="sub">{radios.map((rr) => rr.bandLabel).join(' + ')}</span>
  </div>
  <div class="panel-b">
    <p class="hint" style="margin:0 0 12px">
      {tr('apSharedSsids.addANewWiFi', 'Add a new Wi-Fi network broadcast simultaneously across {v}. Existing per-band SSIDs stay untouched.', { v: radios.map((rr) => rr.bandLabel).join(', ') })}
    </p>
    <div class="form-row">
      <label class="lbl" for="ap-all-ssid">{tr('extend.hiddenNamePh', 'Network name (SSID)')}</label>
      <div class="ctl">
        <input
          id="ap-all-ssid"
          type="text"
          bind:value={allSsidNew}
          placeholder={tr('apSharedSsids.eGHomeWifi', 'e.g. Home-WiFi')}
          style="width:min(320px,100%)"
          disabled={$session.readOnly}
        />
      </div>
    </div>
    <div class="form-row">
      <label class="lbl" for="ap-all-enc">{tr('common.security', 'Security')}</label>
      <div class="ctl">
        <select id="ap-all-enc" bind:value={allEncNew} disabled={$session.readOnly}>
          {#each ENC_OPTIONS as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
        </select>
      </div>
    </div>
    {#if allEncNew !== 'none' && allEncNew !== 'owe'}
      <div class="form-row" style="border:0">
        <div class="lbl">{tr('common.password', 'Password')}</div>
        <div class="ctl">
          <PasswordInput
            id="ap-all-key"
            bind:value={allKeyNew}
            placeholder={tr('common.minimum12Characters', 'Minimum 12 characters')}
            policy={true}
            style="width:min(320px,100%)"
            disabled={!!$session.readOnly}
          />
        </div>
      </div>
    {/if}
    {#if !$session.readOnly}
      <div class="form-actions">
        <button
          class="btn primary"
          type="button"
          disabled={savingWifi || !allSsidNew.trim()}
          onclick={createSharedBeaconSsid}
        >
          {savingWifi ? tr('common.creating', 'Creating…') : tr('apSharedSsids.createOnAllBands', 'Create on all bands')}
        </button>
      </div>
    {/if}
  </div>
</div>

{#if sharedSsids.length}
  <div class="panel" style="box-shadow:none">
    <div class="panel-h"><h2>{tr('apSharedSsids.activeOnAllBands', 'Active on All Bands')} <span class="cnt-pill">{sharedSsids.length}</span></h2></div>
    <div class="panel-b" style="display:grid;gap:10px">
      {#each sharedSsids as sh (sh.ssid)}
        {#if editSharedOrig === sh.ssid}
          <div class="mcard" style="display:grid;gap:10px">
            <div class="form-row" style="padding:4px 0">
              <label class="lbl" for="ap-es-ssid">{tr('extend.hiddenNamePh', 'Network name (SSID)')}</label>
              <div class="ctl">
                <input
                  id="ap-es-ssid"
                  type="text"
                  bind:value={editSharedSsid}
                  style="width:min(300px,100%)"
                  disabled={$session.readOnly}
                />
              </div>
            </div>
            <div class="form-row" style="padding:4px 0">
              <label class="lbl" for="ap-es-enc">{tr('common.security', 'Security')}</label>
              <div class="ctl">
                <select id="ap-es-enc" bind:value={editSharedEnc} disabled={$session.readOnly}>
                  {#each ENC_OPTIONS as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
                </select>
              </div>
            </div>
            {#if editSharedEnc !== 'none' && editSharedEnc !== 'owe'}
              <div class="form-row" style="padding:4px 0;border:0">
                <div class="lbl">{tr('common.password', 'Password')}</div>
                <div class="ctl">
                  <PasswordInput
                    id="ap-es-key"
                    bind:value={editSharedKey}
                    policy={true}
                    style="width:min(300px,100%)"
                    disabled={!!$session.readOnly}
                  />
                </div>
              </div>
            {/if}
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button class="btn sm" type="button" onclick={() => (editSharedOrig = '')}>{tr('common.cancel', 'Cancel')}</button>
              <button class="btn sm primary" type="button" disabled={savingWifi} onclick={saveEditSharedBeaconSsid}>
                {tr('apSharedSsids.saveAcrossAllBands', 'Save across all bands')}
              </button>
            </div>
          </div>
        {:else}
          <div class="devrow2" style="cursor:default">
            <span class="ic"><Icon name="i-wifi" size={18} /></span>
            <span class="dn">
              <b>{sh.ssid}</b>
              <small class="mono">{sh.encryption} · {radios.map((r) => r.bandLabel).join(' + ')}</small>
            </span>
            {#if !$session.readOnly}
              <button class="btn sm" type="button" disabled={savingWifi} onclick={() => startEditSharedBeaconSsid(sh)}>
                {tr('common.edit', 'Edit')}
              </button>
              <button
                class="btn sm danger"
                type="button"
                disabled={savingWifi}
                onclick={() => removeSharedBeaconSsid(sh.ssid)}
              >
                {tr('common.remove', 'Remove')}
              </button>
            {/if}
          </div>
        {/if}
      {/each}
    </div>
  </div>
{:else}
  <p class="hint">{tr('apSharedSsids.noSsidsAreSharedAcross', 'No SSIDs are shared across every band yet. Create one above to broadcast seamlessly on all radios.')}</p>
{/if}
