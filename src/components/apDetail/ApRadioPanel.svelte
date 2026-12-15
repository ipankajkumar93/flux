<script lang="ts">
  import ApBandSsids from './ApBandSsids.svelte';
  import ApRadioAdvanced from './ApRadioAdvanced.svelte';
  // Beacon Wi-Fi tab: one radio — its SSIDs (per band), radio tuning and advanced settings.
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import { type NetworkRangeSummary } from '../../lib/net';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { session } from '../../lib/stores';
  import {
    saveWireless,
    deleteSsid,
    channelOptions,
    channelOptionLabel,
    supportedWifiModes,
    wifiModeFromHtmode,
    widthOptionsForMode,
    switchWifiMode,
    type WifiRadio,
    type WifiSsid,
    type WifiMode
  } from '../../lib/wireless';
  import type { UbusClient } from '../../lib/ubus';
  import { radioDirty, radioSsidsProblem } from '../../lib/apWifi';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    isMonitored: boolean;
    radios: WifiRadio[];
    radioOrigs: string[];
    selectedRadio: number;
    selectedSsid: number;
    countries: { code: string; name: string }[];
    netRanges: Record<string, NetworkRangeSummary>;
    savingWifi: boolean;
    qrSsid: WifiSsid | null;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
    /** The "Add SSID" form is toggled from the tab header as well. */
    showAddPerBand: boolean;
  }

  let {
    client,
    beaconLabel,
    isMonitored,
    radios = $bindable(),
    radioOrigs = $bindable(),
    selectedRadio,
    selectedSsid = $bindable(),
    countries,
    netRanges,
    savingWifi = $bindable(),
    qrSsid = $bindable(),
    syncBackAfterMutation,
    showAddPerBand = $bindable()
  }: Props = $props();

  async function deletePerBandBeaconSsid(ss: WifiSsid) {
    if ($session.readOnly || savingWifi || !ss.ifaceId) return;
    savingWifi = true;
    try {
      await deleteSsid(ss.ifaceId, client());
      selectedSsid = 0;
      startRollbackConfirm(`Delete SSID "${ss.ssid}" on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, 'Could not delete SSID'), 'error');
    } finally {
      savingWifi = false;
    }
  }

  /** Discards unsaved edits on one radio (Main Wi-Fi's Revert). */
  function revertRadio(idx: number) {
    if (!radioOrigs[idx]) return;
    radios[idx] = JSON.parse(radioOrigs[idx]) as WifiRadio;
    radios = radios;
  }

  async function saveRadioTuning(r: WifiRadio, idx: number) {
    if ($session.readOnly || savingWifi) return;
    savingWifi = true;
    try {
      const orig = radioOrigs[idx] ? (JSON.parse(radioOrigs[idx]) as WifiRadio) : undefined;
      if (!isMonitored) {
        // Save radio tuning & channel in a single rollback transaction (never stack two apply calls).
        await saveWireless(r, orig, client(), { radioOnly: true });
      } else {
        const bad = radioSsidsProblem(r);
        if (bad) {
          toast(bad, 'error');
          savingWifi = false;
          return;
        }
        await saveWireless(r, orig, client());
      }
      startRollbackConfirm(`Wi-Fi changes on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, 'Could not save beacon Wi-Fi settings'), 'error');
    } finally {
      savingWifi = false;
    }
  }
  // The parent shows this panel only when radios is non-empty and selectedRadio is clamped on load.
  let rr = $derived(radios[selectedRadio]!);
  let rMode = $derived(wifiModeFromHtmode(rr.htmode));
</script>

<div class="panel" style="box-shadow:none">
  <div class="panel-h" style="flex-wrap:wrap">
    <div style="display:flex;align-items:center;gap:10px">
      <span class="hcard-ic tone-cyan" style="width:32px;height:32px;border-radius:9px" aria-hidden="true">
        <Icon name="i-wifi" size={17} />
      </span>
      <h2>{rr.bandLabel} — Wireless Settings <span class="cnt-pill">{rr.ssids.length}</span></h2>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
      <span class="statechip {rr.disabled ? 'st-paused' : 'st-ok'}">{rr.disabled ? 'Radio Off' : 'Radio On'}</span>
      <label class="toggle" aria-label="Enable {rr.bandLabel} radio">
        <input
          type="checkbox"
          checked={!rr.disabled}
          disabled={$session.readOnly}
          onchange={(e) => {
            radios[selectedRadio]!.disabled = !e.currentTarget.checked;
            radios = radios;
          }}
        />
        <span class="track"></span><span class="knob"></span>
      </label>
    </div>
  </div>
  <div class="panel-b">
    <ApBandSsids
      {client}
      {beaconLabel}
      {isMonitored}
      bind:radios
      {selectedRadio}
      bind:selectedSsid
      {netRanges}
      bind:savingWifi
      bind:showAddPerBand
      {syncBackAfterMutation}
    />

    <div class="form-row">
      <div class="lbl">
        Operating frequency<Help
          text="Mode, channel (frequency), and channel width. Auto picks the clearest legal channel."
        />
      </div>
      <div
        class="ctl"
        style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;width:100%"
      >
        <label style="display:grid;gap:4px">
          <span class="hint">Mode</span>
          <select
            id="ap-wifi-mode"
            value={rMode}
            disabled={$session.readOnly}
            onchange={(e) => {
              rr.htmode = switchWifiMode(rr.htmode, e.currentTarget.value as WifiMode, rr.band, rr.supportedHtmodes);
              radios = radios;
            }}
          >
            {#each supportedWifiModes(rr.supportedHwmodes, rr.supportedHtmodes, rr.band, rr.htmode) as m (m)}<option
                value={m}
              >
                {m}
              </option>{/each}
          </select>
        </label>
        <label style="display:grid;gap:4px">
          <span class="hint">Channel</span>
          <select id="ap-wifi-ch" bind:value={rr.channel} disabled={$session.readOnly}>
            {#each channelOptions(rr.band, rr.channel, rr.legalChannels) as ch (ch.channel)}<option value={ch.channel}>
                {channelOptionLabel(ch)}
              </option>{/each}
          </select>
        </label>
        <label style="display:grid;gap:4px">
          <span class="hint">Width</span>
          <select aria-label="Channel width" bind:value={rr.htmode} disabled={$session.readOnly}>
            {#each widthOptionsForMode(rMode, rr.band, rr.supportedHtmodes, rr.htmode) as w (w.value)}<option
                value={w.value}
              >
                {w.label}
              </option>{/each}
          </select>
        </label>
      </div>
    </div>

    <ApRadioAdvanced bind:radios {selectedRadio} {selectedSsid} {countries} {isMonitored} />

    <!-- Same footer as Main Wi-Fi: Share QR + Delete SSID left, Revert + Apply right. -->
    <div class="form-actions wifi-foot">
      {#if rr.ssids[selectedSsid]}
        <div class="wifi-foot-left">
          <button class="btn" type="button" onclick={() => (qrSsid = rr.ssids[selectedSsid] ?? null)}>
            <Icon name="i-qr" size={14} /> Share QR
          </button>
          {#if isMonitored && !$session.readOnly}
            <button
              class="btn danger"
              type="button"
              disabled={savingWifi}
              onclick={() => deletePerBandBeaconSsid(rr.ssids[selectedSsid]!)}
            >
              Delete SSID
            </button>
          {/if}
        </div>
      {/if}
      {#if !$session.readOnly}
        <div class="wifi-foot-right">
          <button
            class="btn"
            type="button"
            disabled={!radioDirty(rr, radioOrigs[selectedRadio]) || savingWifi}
            onclick={() => revertRadio(selectedRadio)}
          >
            Revert
          </button>
          <button
            class="btn primary"
            type="button"
            disabled={!radioDirty(rr, radioOrigs[selectedRadio]) || savingWifi}
            onclick={() => saveRadioTuning(rr, selectedRadio)}
          >
            {savingWifi ? 'Applying…' : 'Apply'}
          </button>
        </div>
      {/if}
    </div>
  </div>
</div>
