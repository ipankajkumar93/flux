<script lang="ts">
  // Wireless band → one SSID: name, network, on/off and hidden, security, password.
  import Help from '../Help.svelte';
  import IpDhcpRow from '../IpDhcpRow.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { session } from '../../lib/stores';
  import type { NetworkRangeSummary } from '../../lib/net';
  import { bandEncOptions, pwStrength, type WifiRadio } from '../../lib/wireless';

  interface Props {
    radios: WifiRadio[];
    sel: number;
    ssidSel: number;
    netInfo: NetworkRangeSummary | undefined;
    managedByGateway: boolean;
  }

  let { radios = $bindable(), sel, ssidSel, netInfo, managedByGateway }: Props = $props();

  // Rendered only while radios[sel].ssids[ssidSel] exists (inside {:else if s}).
  const r = $derived(radios[sel]!);
  const s = $derived(r.ssids[ssidSel]!);
  const locked = $derived(Boolean($session.readOnly) || managedByGateway);
  const strength = $derived(pwStrength(s.key));
  const bandEncs = $derived(bandEncOptions(r.band, s.encryption));
</script>

<div class="form-row">
  <div class="lbl">
    Network name (SSID)<Help text="The Wi-Fi name devices see when they scan. 1–32 bytes." />
    {#if managedByGateway}<span class="statechip st-ok" style="margin-left:6px">Managed by Gateway</span>{/if}
  </div>
  <div class="ctl">
    <input type="text" bind:value={s.ssid} style="width:min(300px,100%);min-width:0" disabled={locked} />
  </div>
</div>

<IpDhcpRow network={s.network || 'lan'} info={netInfo} />

<div class="form-row">
  <div class="lbl">SSID status &amp; visibility</div>
  <div class="ctl ssid-toggles">
    <div class="ssid-toggle-item">
      <span>Enable this SSID</span>
      <label class="toggle">
        <input
          type="checkbox"
          aria-label="Enable this SSID"
          checked={!s.disabled}
          disabled={locked}
          onchange={(e) => (s.disabled = !e.currentTarget.checked)}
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
        <input type="checkbox" aria-label="Hide SSID" bind:checked={s.hidden} disabled={locked} /><span class="track"
        ></span><span class="knob"></span>
      </label>
    </div>
  </div>
</div>

<div class="form-row">
  <div class="lbl">Security<Help text="WPA3 is strongest; WPA2/WPA3 keeps older devices working." /></div>
  <div class="ctl">
    <select bind:value={s.encryption} style="width:min(320px,100%);min-width:0" disabled={locked}>
      {#each bandEncs as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
    </select>
  </div>
</div>

{#if s.encryption !== 'none' && s.encryption !== 'owe'}
  <div class="form-row">
    <div class="lbl">Password<Help text="Use at least 12 characters for a strong network." /></div>
    <div class="ctl" style="align-items:flex-start">
      <PasswordInput bind:value={s.key} policy={true} style="width:min(300px,100%);min-width:0" disabled={locked} />
      <span class="strength" style="color:{strength.color};margin-top:10px">{strength.label}</span>
    </div>
  </div>
{/if}
