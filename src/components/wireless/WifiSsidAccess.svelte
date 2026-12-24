<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless band → one SSID, advanced: 802.11r, WMM, client isolation, MAC filter.
  import Help from '../Help.svelte';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import type { WifiRadio } from '../../lib/wireless';
  import { addMacs } from '../../lib/wirelessView';

  interface Props {
    radios: WifiRadio[];
    sel: number;
    ssidSel: number;
    managedByGateway: boolean;
    /** Changes when the band is reverted: clears the MAC being typed. */
    resetKey: number;
  }

  let { radios = $bindable(), sel, ssidSel, managedByGateway, resetKey }: Props = $props();

  // Rendered only while radios[sel].ssids[ssidSel] exists (inside {:else if s}).
  const s = $derived(radios[sel]!.ssids[ssidSel]!);
  const locked = $derived(Boolean($session.readOnly) || managedByGateway);
  let newMac = $state('');

  $effect(() => {
    void resetKey;
    newMac = '';
  });

  function addMacFilter() {
    if (!newMac.trim()) return;
    const res = addMacs(s.maclist, newMac);
    if (res.bad) {
      toast(
        tr('wifiSsidAccess.invalidMacUseAaBb', 'Invalid MAC "{bad}" — use AA:BB:CC:DD:EE:FF', { bad: res.bad }),
        'error'
      );
      return;
    }
    s.maclist = res.list;
    newMac = '';
  }

  function removeMacFilter(m: string) {
    s.maclist = s.maclist.filter((x) => x !== m);
  }
</script>

<div class="form-row">
  <div class="lbl">
    {tr('wifiSsidAccess.fastRoaming80211r', 'Fast roaming (802.11r)')}<Help
      text={tr(
        'wifiSsidAccess.smootherHandoffAcrossMultipleAps',
        'Smoother handoff across multiple APs with the same SSID.'
      )}
    />
    <small
      >{tr(
        'wifiSsidAccess.meshSeamlessRoamingRelation',
        'Mesh Wi-Fi → Seamless roaming turns this on for all main Wi-Fi networks, plus 802.11k/v and steering.'
      )}</small
    >
  </div>
  <div class="ctl">
    <label class="toggle">
      <input type="checkbox" bind:checked={s.roaming} disabled={locked} /><span class="track"></span><span class="knob"
      ></span>
    </label>
  </div>
</div>
<div class="form-row">
  <div class="lbl">
    {tr('wifiSsidAccess.wmmWiFiQos', 'WMM / Wi-Fi QoS')}<Help
      text={tr('wifiSsidAccess.wmmAlwaysOn', 'Always on: OpenWrt runs WMM on every access point, as 802.11n/ac/ax/be speeds require it.')}
    />
  </div>
  <!-- HW-27: read-only; OpenWrt 25.12 (wifi/ap.uc) always runs WMM and ignores the `wmm` option. -->
  <div class="ctl"><span class="statechip st-ok">{tr('common.on', 'On')}</span></div>
</div>
<div class="form-row">
  <div class="lbl">
    {tr('common.clientIsolation', 'Client isolation')}<Help
      text={tr(
        'wifiSsidAccess.blocksWirelessDevicesOnThis',
        'Blocks wireless devices on this SSID from reaching each other.'
      )}
    />
  </div>
  <div class="ctl">
    <label class="toggle">
      <input type="checkbox" bind:checked={s.isolate} disabled={locked} /><span class="track"></span><span class="knob"
      ></span>
    </label>
  </div>
</div>
<div class="form-row" style="border:0;align-items:flex-start">
  <div class="lbl">
    {tr('wifiSsidAccess.macFilter', 'MAC filter')}<Help
      text={tr(
        'wifiSsidAccess.allowOnlyListedMacsOr',
        'Allow only listed MACs, or block specific MACs from joining this SSID.'
      )}
    />
  </div>
  <div class="ctl" style="flex-direction:column;align-items:stretch;gap:8px;max-width:340px">
    <select bind:value={s.macfilter} disabled={locked}>
      <option value="">{tr('wifiSsidAccess.offAnyDeviceWithPassword', 'Off (any device with password)')}</option>
      <option value="deny">{tr('wifiSsidAccess.blockListedMacs', 'Block listed MACs')}</option>
      <option value="allow">{tr('wifiSsidAccess.allowOnlyListedMacs', 'Allow only listed MACs')}</option>
    </select>
    {#if s.macfilter}
      {#if !managedByGateway}
        <div style="display:flex;gap:6px">
          <input
            type="text"
            class="mono"
            bind:value={newMac}
            placeholder={tr('wifiSsidAccess.aaBbCcDdEe', 'AA:BB:CC:DD:EE:FF')}
            style="flex:1"
            onkeydown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addMacFilter();
              }
            }}
          />
          <button class="btn sm" type="button" onclick={addMacFilter}>{tr('common.add', 'Add')}</button>
        </div>
        <span class="hint" style="font-size:11px">
          {tr('wifiSsidAccess.addOneOrMultipleMacs', 'Add one or multiple MACs separated by comma or space')}
        </span>
      {/if}
      <div>
        {#each s.maclist as m, i (i)}
          <span class="chip">
            {m}
            {#if !managedByGateway}<button type="button" class="chip-x" onclick={() => removeMacFilter(m)}>
                ✕
              </button>{/if}
          </span>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .chip-x {
    background: none;
    border: 0;
    color: var(--muted);
    cursor: pointer;
    padding: 0 2px;
    font-size: 11px;
  }
</style>
