<script lang="ts">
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
      toast(errorText(e, 'Could not add SSID'), 'error');
    } finally {
      savingWifi = false;
    }
  }

  // The radio panel only renders this when radios is non-empty and selectedRadio is clamped on load.
  let rr = $derived(radios[selectedRadio]!);
</script>

{#if isMonitored && showAddPerBand}
  <div class="mcard" style="margin-bottom:14px;display:grid;gap:8px">
    <div class="form-row" style="padding:4px 0">
      <label class="lbl" for="ap-pb-ssid">New {rr.bandLabel} SSID</label>
      <div class="ctl">
        <input
          id="ap-pb-ssid"
          type="text"
          bind:value={perBandNewSsid}
          placeholder="e.g. Home-{rr.bandLabel}"
          style="width:min(300px,100%)"
        />
      </div>
    </div>
    <div class="form-row" style="padding:4px 0">
      <label class="lbl" for="ap-pb-enc">Security</label>
      <div class="ctl">
        <select id="ap-pb-enc" bind:value={perBandNewEnc}>
          {#each bandEncOptions(rr.band, perBandNewEnc) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
        </select>
      </div>
    </div>
    {#if perBandNewEnc !== 'none' && perBandNewEnc !== 'owe'}
      <div class="form-row" style="padding:4px 0">
        <div class="lbl">Password</div>
        <div class="ctl">
          <PasswordInput id="ap-pb-key" bind:value={perBandNewKey} policy={true} style="width:min(300px,100%)" />
        </div>
      </div>
    {/if}
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <label class="followlbl"><input type="checkbox" bind:checked={perBandNewIso} /> Client isolation</label>
      <div style="display:flex;gap:8px">
        <button class="btn sm" type="button" onclick={() => (showAddPerBand = false)}>Cancel</button>
        <button
          class="btn sm primary"
          type="button"
          disabled={savingWifi || !perBandNewSsid.trim()}
          onclick={() => addPerBandBeaconSsid(rr)}
        >
          Create SSID
        </button>
      </div>
    </div>
  </div>
{/if}
{#if isMonitored && rr.ssids.length}
  {@const ss = rr.ssids[selectedSsid]}
  <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line-soft)">
    <!-- Same layout as Main Wi-Fi: network tabs + "Add SSID" here, Delete in the footer. -->
    <div class="ssid-subtabs-wrap" style="margin-bottom:6px">
      <div class="seg" role="tablist" aria-label="Wi-Fi networks (SSIDs)" style="margin:0">
        {#each rr.ssids as ssItem, sIdx (sIdx)}
          <button
            type="button"
            role="tab"
            aria-selected={selectedSsid === sIdx}
            class:active={selectedSsid === sIdx}
            onclick={() => (selectedSsid = sIdx)}
          >
            {ssItem.ssid || `Network ${sIdx + 1}`}
          </button>
        {/each}
      </div>
      {#if !$session.readOnly}
        <button class="btn sm" type="button" onclick={() => (showAddPerBand = !showAddPerBand)}>
          {showAddPerBand ? 'Close' : '+ Add SSID'}
        </button>
      {/if}
    </div>
    {#if ss}
      {@const st = pwStrength(ss.key)}
      <div class="form-row">
        <label class="lbl" for="ap-ssid">
          Network name (SSID)<Help text="The Wi-Fi name devices see when scanning (1–32 bytes)." />
        </label>
        <div class="ctl">
          <input
            id="ap-ssid"
            type="text"
            bind:value={ss.ssid}
            style="width:min(320px,100%);min-width:0"
            disabled={$session.readOnly}
          />
        </div>
      </div>
      <IpDhcpRow network={ss.network || 'lan'} info={netRanges[ss.network || 'lan']} />
      <div class="form-row">
        <div class="lbl">SSID status &amp; visibility</div>
        <div class="ctl ssid-toggles">
          <div class="ssid-toggle-item">
            <span>Enable this SSID</span>
            <label class="toggle">
              <input
                type="checkbox"
                aria-label="Enable this SSID"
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
            <span>
              Hide SSID <Help
                text="Stops the name being broadcast, so devices must type it to join. Minor privacy only — not real security."
              />
            </span>
            <label class="toggle">
              <input
                type="checkbox"
                aria-label="Hide SSID"
                bind:checked={ss.hidden}
                disabled={$session.readOnly}
              /><span class="track"></span><span class="knob"></span>
            </label>
          </div>
        </div>
      </div>
      <div class="form-row">
        <label class="lbl" for="ap-enc">
          Security<Help text="WPA3 is strongest; WPA2/WPA3 keeps older devices working." />
        </label>
        <div class="ctl">
          <select id="ap-enc" bind:value={ss.encryption} disabled={$session.readOnly}>
            {#each bandEncOptions(rr.band, ss.encryption) as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
          </select>
        </div>
      </div>
      {#if ss.encryption !== 'none' && ss.encryption !== 'owe'}
        <div class="form-row">
          <div class="lbl">
            Password<Help text="Use at least 12 characters for a strong network." />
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
    <div class="lbl">Synced Wi-Fi Networks<small>Managed by Gateway</small></div>
    <div class="ctl" style="width:100%">
      <div class="ro-box" style="width:100%">
        {#each rr.ssids as x, xi (xi)}
          <div class="ro-row">
            <span class="ro-tag">{x.ssid || 'SSID'}</span>
            <span class="ro-val mono">{x.encryption}{x.disabled ? ' · off' : ''}</span>
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}
