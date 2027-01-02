<script lang="ts">
  import Facts from '../Facts.svelte';
  import { tabStrip } from '../../lib/tabStrip';
  import { tr } from '../../lib/i18n';
  // Beacon radio panel → this band's SSIDs: the add form (Monitored AP) and each SSID's name, security and network.
  import Help from '../Help.svelte';
  import IpDhcpRow from '../IpDhcpRow.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { type NetworkRangeSummary } from '../../lib/net';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { session } from '../../lib/stores';
  import { addSsidToRadio, bandEncOptions, pwStrength, type WifiRadio } from '../../lib/wireless';
  import type { UbusClient } from '../../lib/ubus';
  import { ssidProblem } from '../../lib/apWifi';
  import { mainPositions, wifiOwner, type WifiOwner } from '../../lib/wifiOwner';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    isMonitored: boolean;
    radios: WifiRadio[];
    selectedRadio: number;
    selectedSsid: number;
    netRanges: Record<string, NetworkRangeSummary>;
    savingWifi: boolean;
    showAddPerBand: boolean;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
  }

  let {
    client,
    beaconLabel,
    isMonitored,
    radios = $bindable(),
    selectedRadio,
    selectedSsid = $bindable(),
    netRanges,
    savingWifi = $bindable(),
    showAddPerBand = $bindable(),
    syncBackAfterMutation
  }: Props = $props();

  let perBandNewSsid = $state('');
  let perBandNewEnc = $state('sae-mixed');
  let perBandNewKey = $state('');
  let perBandNewIso = $state(false);

  async function addPerBandBeaconSsid(rr: WifiRadio) {
    if ($session.readOnly || savingWifi) return;
    const s = perBandNewSsid.trim();
    const bad = ssidProblem(s, perBandNewEnc, perBandNewKey, rr.band);
    if (bad) {
      toast(bad, 'error');
      return;
    }
    savingWifi = true;
    try {
      await addSsidToRadio(rr.id, s, perBandNewEnc, perBandNewKey, perBandNewIso, 'lan', rr.band, client());
      perBandNewSsid = '';
      perBandNewKey = '';
      showAddPerBand = false;
      startRollbackConfirm(`Add SSID "${s}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, tr('apBandSsids.couldNotAddSsid', 'Could not add SSID')), 'error');
    } finally {
      savingWifi = false;
    }
  }

  // The radio panel only renders this when radios is non-empty and selectedRadio is clamped on load.
  let rr = $derived(radios[selectedRadio]!);
  /** Guest and IoT networks have tabs of their own on a Monitored AP. */
  const mine = $derived(mainPositions(rr));
  const OWNER_LABEL: Partial<Record<WifiOwner, string>> = {
    guest: tr('common.guestWiFi', 'Guest Wi-Fi') + ' · ',
    iot: tr('common.iotWiFi', 'IoT Wi-Fi') + ' · '
  };
</script>

{#if isMonitored && showAddPerBand}
  <div class="mcard u-mb-14 u-grid u-gap-8">
    <div class="form-row u-p-4-0">
      <label class="lbl" for="ap-pb-ssid">{tr('apBandSsids.newSsid', 'New {bandLabel} SSID', { bandLabel: rr.bandLabel })}</label>
      <div class="ctl">
        <input
          id="ap-pb-ssid"
          type="text"
          bind:value={perBandNewSsid}
          placeholder={tr('apBandSsids.eGHome', 'e.g. Home-{bandLabel}', { bandLabel: rr.bandLabel })}
          class="u-w-min-300-100p"
        />
      </div>
    </div>
    <div class="form-row u-p-4-0">
      <label class="lbl" for="ap-pb-enc">{tr('common.security', 'Security')}</label>
      <div class="ctl">
        <select id="ap-pb-enc" bind:value={perBandNewEnc}>
          {#each bandEncOptions(rr.band, perBandNewEnc) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
        </select>
      </div>
    </div>
    {#if perBandNewEnc !== 'none' && perBandNewEnc !== 'owe'}
      <div class="form-row u-p-4-0">
        <div class="lbl">{tr('common.password', 'Password')}</div>
        <div class="ctl">
          <PasswordInput id="ap-pb-key" bind:value={perBandNewKey} policy={true} style="width:min(300px,100%)" />
        </div>
      </div>
    {/if}
    <div class="u-flex u-justify-space-between u-items-center u-gap-8 u-flex-wrap">
      <label class="followlbl"><input type="checkbox" bind:checked={perBandNewIso} /> {tr('common.clientIsolation', 'Client isolation')}</label>
      <div class="u-flex u-gap-8">
        <button class="btn sm" type="button" onclick={() => (showAddPerBand = false)}>{tr('common.cancel', 'Cancel')}</button>
        <button
          class="btn sm primary"
          type="button"
          disabled={savingWifi || !perBandNewSsid.trim()}
          onclick={() => addPerBandBeaconSsid(rr)}
        >
          {tr('apBandSsids.createSsid', 'Create SSID')}
        </button>
      </div>
    </div>
  </div>
{/if}
{#if isMonitored && (mine.length || !$session.readOnly)}
  {@const ss = rr.ssids[selectedSsid]}
  <div class="u-mt-14 u-pt-14 u-border-top-1-solid-line-soft">
    <!-- Same layout as Main Wi-Fi: network tabs + "Add SSID" here, Delete in the footer. -->
    <div class="ssid-subtabs-wrap u-mb-6">
      <div class="seg u-m-0" use:tabStrip role="tablist" aria-label={tr('apBandSsids.wiFiNetworksSsids', 'Wi-Fi networks (SSIDs)')}>
        {#each mine as sIdx, n (sIdx)}
          <button
            type="button"
            role="tab"
            aria-selected={selectedSsid === sIdx}
            class:active={selectedSsid === sIdx}
            onclick={() => (selectedSsid = sIdx)}
          >
            {rr.ssids[sIdx]?.ssid || `Network ${n + 1}`}
          </button>
        {/each}
      </div>
      {#if !$session.readOnly}
        <button class="btn sm" type="button" onclick={() => (showAddPerBand = !showAddPerBand)}>
          {showAddPerBand ? tr('common.close', 'Close') : tr('apBandSsids.addSsid', '+ Add SSID')}
        </button>
      {/if}
    </div>
    {#if ss}
      {@const st = pwStrength(ss.key)}
      <div class="form-row">
        <div class="lbl">
          <label for="ap-ssid">{tr('extend.hiddenNamePh', 'Network name (SSID)')}</label><Help text={tr('apBandSsids.theWiFiNameDevices', 'The Wi-Fi name devices see when scanning (1–32 bytes).')} />
        </div>
        <div class="ctl">
          <input
            id="ap-ssid"
            type="text"
            bind:value={ss.ssid}
            class="u-w-min-320-100p u-min-w-0"
            disabled={$session.readOnly}
          />
        </div>
      </div>
      <IpDhcpRow network={ss.network || 'lan'} info={netRanges[ss.network || 'lan']} />
      <div class="form-row">
        <div class="lbl">
          {tr('apBandSsids.ssidStatusVisibility', 'SSID status & visibility')}<Help
            text={tr(
              'apBandSsids.hideSsidHelp',
              'Hide SSID: stops the name being broadcast, so devices must type it to join. Minor privacy only — not real security.'
            )}
          />
        </div>
        <div class="ctl ssid-toggles">
          <div class="ssid-toggle-item">
            <span>{tr('apBandSsids.enableThisSsid', 'Enable this SSID')}</span>
            <label class="toggle">
              <input
                type="checkbox"
                aria-label={tr('apBandSsids.enableThisSsid', 'Enable this SSID')}
                checked={!ss.disabled}
                disabled={$session.readOnly}
                onchange={(e) => {
                  ss.disabled = !e.currentTarget.checked;
                  radios = radios;
                }}
              /><span class="track"></span><span class="knob"></span>
            </label>
          </div>
          <div class="ssid-toggle-item">
            <span>{tr('apBandSsids.hideSsid', 'Hide SSID')}</span>
            <label class="toggle">
              <input
                type="checkbox"
                aria-label={tr('apBandSsids.hideSsid', 'Hide SSID')}
                bind:checked={ss.hidden}
                disabled={$session.readOnly}
              /><span class="track"></span><span class="knob"></span>
            </label>
          </div>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">
          <label for="ap-enc">{tr('common.security', 'Security')}</label><Help text={tr('apBandSsids.wpa3IsStrongestWpa2Wpa3', 'WPA3 is strongest; WPA2/WPA3 keeps older devices working.')} />
        </div>
        <div class="ctl">
          <select id="ap-enc" bind:value={ss.encryption} disabled={$session.readOnly}>
            {#each bandEncOptions(rr.band, ss.encryption) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
          </select>
        </div>
      </div>
      {#if ss.encryption !== 'none' && ss.encryption !== 'owe'}
        <div class="form-row">
          <div class="lbl">
            {tr('common.password', 'Password')}<Help text={tr('apBandSsids.useAtLeast12Characters', 'Use at least 12 characters for a strong network.')} />
            {#if ss.key}<span class="strength" style="color:{st.color};margin-left:6px">{st.label}</span>{/if}
          </div>
          <div class="ctl">
            <PasswordInput
              id="ap-key"
              bind:value={ss.key}
              policy={true}
              style="width:min(320px,100%);min-width:0"
              disabled={!!$session.readOnly}
            />
          </div>
        </div>
      {/if}
    {/if}
  </div>
{:else if rr.ssids.length}
  <div class="form-row">
    <div class="lbl">{tr('apBandSsids.syncedWiFiNetworks', 'Synced Wi-Fi Networks')}<small>{tr('common.managedByGateway', 'Managed by Gateway')}</small></div>
    <div class="ctl u-w-100p">
      <Facts wide>
        {#each rr.ssids as x, xi (xi)}
          <dt>{x.ssid || 'SSID'}</dt>
          <dd>{OWNER_LABEL[wifiOwner(x)] ?? ''}{x.encryption}{x.disabled ? tr('apBandSsids.off', ' · off') : ''}</dd>
        {/each}
      </Facts>
    </div>
  </div>
{/if}
