<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless → Unified Wi-Fi: create a Wi-Fi name on every band; WifiSharedList edits / shares / deletes those that are.
  // Each change is applied under the page's rollback confirm (`onApplied`).
  import Help from '../Help.svelte';
  import Notice from '../Notice.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { isSsidValid } from '../../lib/validate';
  import { ENC_OPTIONS, addSharedSsidAcrossRadios, apLimitProblem, keyProblem, pwStrength, type WifiRadio } from '../../lib/wireless';
  import { collidingBands } from '../../lib/wirelessView';
  import WifiBandNetworks from './WifiBandNetworks.svelte';
  import WifiRadioFields from './WifiRadioFields.svelte';
  import WifiSharedList from './WifiSharedList.svelte';
  import { newRadioEdit, radioEditDirty, radioEditProblem, stageRadioEdit, type RadioEdit } from '../../lib/wifiRadioEdit';

  interface Props {
    radios: WifiRadio[];
    /** ISO codes and names the driver knows. */
    countries: { code: string; name: string }[];
    managedByGateway: boolean;
    /** This router is the mesh Gateway (U-MESH-EMPTY delete warning). */
    meshGateway?: boolean;
    busy: boolean;
    /** Re-read, optionally check that every band broadcasts, and start the rollback confirm. */
    onApplied: (label: string, verify: boolean) => Promise<void>;
    /** Open one band's tab on one of its networks. */
    onOpenBand: (radio: number, ssid: number) => void;
  }

  let { radios, countries, managedByGateway, meshGateway = false, busy = $bindable(), onApplied, onOpenBand }: Props = $props();

  // Create new all-band SSID form (always dedicated to creating, never overwrites existing SSIDs)
  let syncSsid = $state('');
  let syncEnc = $state('sae-mixed');
  let syncKey = $state('');
  let radioEdit = $state<RadioEdit>(newRadioEdit());

  const has6Ghz = $derived(radios.some((rr) => rr.band === '6'));
  const syncStrength = $derived(pwStrength(syncKey));
  const syncTrim = $derived(syncSsid.trim());
  const colliding = $derived(collidingBands(radios, syncTrim));
  const full = $derived(radios.map((rr) => apLimitProblem(rr, 1)).find(Boolean) ?? '');
  const syncCanCreate = $derived(isSsidValid(syncTrim) && !keyProblem(syncEnc, syncKey) && colliding.length === 0 && !full && !radioEditProblem(radios, radioEdit));
  const formDirty = $derived(Boolean(syncSsid.trim() || syncKey) || radioEditDirty(radios, radioEdit));
  const bandList = $derived(radios.map((rr) => rr.bandLabel));
  const offBands = $derived(radios.filter((rr) => rr.disabled).map((rr) => rr.bandLabel));

  /** Unsaved-changes guard: a half-typed new all-band network. */
  export const isDirty = () => formDirty;

  export function resetCreateShared() {
    syncSsid = '';
    syncEnc = 'sae-mixed';
    syncKey = '';
    radioEdit = newRadioEdit();
  }

  export async function createShared(): Promise<boolean> {
    if (!isSsidValid(syncTrim)) {
      toast(tr('wifiAllBands.wiFiNameMustBe', 'Wi-Fi name must be 1–32 bytes'), 'error');
      return false;
    }
    const bad = keyProblem(syncEnc, syncKey);
    if (bad) {
      toast(bad, 'error');
      return false;
    }
    busy = true;
    try {
      await addSharedSsidAcrossRadios(radios, syncTrim, syncEnc, syncKey, undefined, (c) =>
        stageRadioEdit(radios, radioEdit, c)
      );
      const createdName = syncTrim;
      resetCreateShared();
      await onApplied(`Created "${createdName}" on all bands`, true);
      return true;
    } catch (e: unknown) {
      toast((e instanceof Error && e.message) || 'Could not create Wi-Fi across all bands', 'error');
      return false;
    } finally {
      busy = false;
    }
  }
</script>

<!-- Order (user, 2026-12-26): the unified networks, the form that adds one, then the names only some bands use. -->
<WifiSharedList {radios} {countries} {managedByGateway} {meshGateway} bind:busy {onApplied} />

{#if !managedByGateway}
  <div class="panel u-max-w-820 u-mb-16">
    <div class="panel-h">
      <h2>{tr('wireless.addUnifiedWiFi', 'Add Unified Wi-Fi')}</h2>
      <span class="sub">{bandList.join(' + ')}</span>
    </div>
    <div class="panel-b">
      <p class="hint u-m-0-0-12">
        {tr(
          'wifiAllBands.addANewWiFi',
          'Add a new Wi-Fi network broadcast simultaneously on {v}. Existing per-band SSIDs stay untouched.',
          { v: bandList.join(', ') }
        )}
      </p>
      {#if full}<Notice role="note">{full}</Notice>{/if}
      {#if offBands.length}
        <Notice role="note">
          {tr(
            'wifiAllBands.bandIsOff',
            '{bands} is off. The network is saved there too, and starts when you turn that band on.',
            { bands: offBands.join(', ') }
          )}
        </Notice>
      {/if}

      <div class="form-row">
        <div class="lbl">
          {tr('extend.hiddenNamePh', 'Network name (SSID)')}<Help
            text={tr('wifiAllBands.newSharedWiFiName', 'New shared Wi-Fi name broadcast on every band (1–32 bytes).')}
          />
        </div>
        <div class="ctl u-flex-column u-items-flex-start u-gap-6">
          <input
            type="text"
            bind:value={syncSsid}
            placeholder={tr('wifiAllBands.eGHomeWifi', 'e.g. Home-WiFi')}
            class="u-w-min-300-100p u-min-w-0"
            disabled={$session.readOnly}
          />
          {#if colliding.length}
            <span class="hint u-c-warn-text">
              {tr(
                'wifiAllBands.alreadyExistsOnChooseAnother',
                '"{syncTrim}" already exists on {v} — choose another name or edit it below.',
                { syncTrim, v: colliding.join(' &amp; ') }
              )}
            </span>
          {/if}
        </div>
      </div>

      <div class="form-row">
        <div class="lbl">
          {tr('common.security', 'Security')}<Help
            text={tr(
              'wifiAllBands.wpa3OrWpa2Wpa3Is',
              'WPA3 or WPA2/WPA3 is recommended. Modern devices on 6 GHz require WPA3.'
            )}
          />
        </div>
        <div class="ctl">
          <select bind:value={syncEnc} disabled={$session.readOnly}>
            {#each ENC_OPTIONS as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
          </select>
          {#if has6Ghz && syncEnc !== 'sae' && syncEnc !== 'owe' && syncEnc !== 'none'}
            <span class="hint">{tr('wifiAllBands.6GhzWillUseWpa3', '6 GHz will use WPA3-SAE automatically.')}</span>
          {/if}
          {#if has6Ghz && syncEnc === 'none'}
            <span class="hint">
              {tr('wifiAllBands.6GhzWillUseOwe', '6 GHz will use OWE (open network) automatically.')}
            </span>
          {/if}
        </div>
      </div>

      {#if syncEnc !== 'none' && syncEnc !== 'owe'}
        <div class="form-row">
          <div class="lbl">
            {tr('common.password', 'Password')}<Help
              text={tr(
                'wifiAllBands.useAtLeast12Characters',
                'Use at least 12 characters with uppercase, lowercase, number, and special character.'
              )}
            />
          </div>
          <div class="ctl u-items-flex-start">
            <PasswordInput
              bind:value={syncKey}
              policy={true}
              placeholder={tr('common.minimum12Characters', 'Minimum 12 characters')}
              style="width:min(300px,100%);min-width:0"
              disabled={Boolean($session.readOnly)}
            />
            {#if syncKey}<span class="strength" style="color:{syncStrength.color};margin-top:10px">
                {syncStrength.label}
              </span>{/if}
          </div>
        </div>
      {/if}

      <WifiRadioFields {radios} {countries} bind:edit={radioEdit} id="uw-new" />

      {#if !$session.readOnly}
        <div class="form-actions">
          <button class="btn" type="button" onclick={resetCreateShared} disabled={(!syncSsid && !syncKey && !formDirty) || busy}>
            {tr('common.clear', 'Clear')}
          </button>
          <button class="btn primary" type="button" onclick={createShared} disabled={!syncCanCreate || busy}>
            {busy ? tr('common.creating', 'Creating…') : tr('wifiAllBands.createOnAllBands', 'Create on all bands')}
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}

<WifiBandNetworks {radios} onOpen={onOpenBand} />
